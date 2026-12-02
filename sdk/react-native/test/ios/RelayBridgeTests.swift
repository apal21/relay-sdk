import XCTest
import UIKit
@testable import RelaySDK

@MainActor
final class RelayBridgeTests: XCTestCase {
    private var bridge: RelaySDKBridge!
    private var window: UIWindow!
    private weak var previousWindow: UIWindow?

    override func setUp() async throws {
        bridge = RelaySDKBridge()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive })
        previousWindow = scene.windows.first { $0.isKeyWindow }
        window = UIWindow(windowScene: scene)
        window.frame = scene.coordinateSpace.bounds
        let host = UIViewController(); host.view.backgroundColor = .systemGreen
        window.rootViewController = host; window.makeKeyAndVisible(); window.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 100_000_000)
    }
    override func tearDown() async throws {
        bridge.invalidate(); window.isHidden = true; previousWindow?.makeKeyAndVisible()
        bridge = nil; window = nil
    }

    func testAppIdUsesHostBundleWithoutAnOperation() {
        XCTAssertEqual(bridge.getAppId(), Bundle.main.bundleIdentifier ?? "unknown")
        bridge.invalidate()
        XCTAssertEqual(bridge.getAppId(), Bundle.main.bundleIdentifier ?? "unknown")
    }
    func testSnapshotHasConfiguredAppAndCheapDiagnosticsWithoutUI() async throws {
        let id = UUID().uuidString.lowercased()
        let value = try await collect(id)
        XCTAssertEqual((value["app"] as? [String: Any])?["id"] as? String, "app.example")
        let device = try XCTUnwrap(value["device"] as? [String: Any])
        XCTAssertGreaterThan(try XCTUnwrap(device["memoryTotalBytes"] as? NSNumber).int64Value, 0)
        XCTAssertNil(value["screenshot"]); XCTAssertNil(window.rootViewController?.presentedViewController)
        release(id); release(id)
    }
    func testPngStaysPrivateAndExistsUntilExplicitRelease() async throws {
        let id = UUID().uuidString.lowercased(); _ = try await collect(id)
        let captured = try await capture(id)
        let image = try XCTUnwrap(captured)
        let url = try XCTUnwrap(URL(string: try XCTUnwrap(image["uri"] as? String)))
        XCTAssertTrue(url.isFileURL); XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
        let bytes = try Data(contentsOf: url)
        XCTAssertEqual(image["byteSize"] as? Int, bytes.count)
        XCTAssertEqual(Array(bytes.prefix(8)), [137, 80, 78, 71, 13, 10, 26, 10])
        XCTAssertEqual(image["mimeType"] as? String, "image/png")
        XCTAssertNil(window.rootViewController?.presentedViewController)
        release(id); XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }
    func testCancelBeforeSnapshotTaskRunsRejectsExactlyOnce() async throws {
        let id = UUID().uuidString.lowercased(); var resolved = 0; var rejected = 0
        bridge.collect(options(id), resolve: { _ in resolved += 1 }, reject: { _, _, _ in rejected += 1 })
        bridge.release(id, resolve: { _ in }, reject: { _, message, _ in XCTFail(message) })
        try await Task.sleep(nanoseconds: 600_000_000)
        XCTAssertEqual(resolved, 0); XCTAssertEqual(rejected, 1)
    }
    func testCancellingOneOperationKeepsAnotherImageValid() async throws {
        let first = UUID().uuidString.lowercased(); let second = UUID().uuidString.lowercased()
        _ = try await collect(first); _ = try await collect(second)
        let captured = try await capture(second)
        let image = try XCTUnwrap(captured)
        let url = try XCTUnwrap(URL(string: try XCTUnwrap(image["uri"] as? String)))
        bridge.release(first, resolve: { _ in }, reject: { _, message, _ in XCTFail(message) })
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
        bridge.invalidate(); XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }
    func testExpiredCaptureDeadlineReturnsNoImage() async throws {
        let id = UUID().uuidString.lowercased(); _ = try await collect(id)
        let image = try await capture(id, deadline: Date().addingTimeInterval(-1))
        XCTAssertNil(image); release(id)
    }
    func testCaptureDoesNotSwitchToAnotherHostWindowAfterConfigurationWait() async throws {
        let id = UUID().uuidString.lowercased(); _ = try await collect(id)
        let replacement = UIWindow(windowScene: try XCTUnwrap(window.windowScene))
        replacement.rootViewController = UIViewController(); replacement.makeKeyAndVisible()
        window.isHidden = true
        let image = try await capture(id)
        XCTAssertNil(image)
        replacement.isHidden = true; window.makeKeyAndVisible(); release(id)
    }
    func testInvalidationRejectsNewCollections() async {
        bridge.invalidate()
        do { _ = try await collect(UUID().uuidString.lowercased()); XCTFail("Invalidated bridge must reject") }
        catch { }
    }
    func testCallerFilesReturnKnownSizesAndAreNeverDeleted() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("relay-host-test-\(UUID())", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("host.txt"); try Data("host-owned".utf8).write(to: file)
        let id = UUID().uuidString.lowercased()
        _ = try await collect(id)
        let value = try await inspectFiles(id, uris: [file.absoluteString, file.absoluteString])
        XCTAssertEqual((value["attachments"] as? [NSNumber])?.map(\.intValue), [10, 10])
        XCTAssertNil((value["device"] as? [String: Any])?["attachments"])
        release(id); bridge.invalidate()
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "host-owned")
    }
    func testUnreadableAndNonFileCallerUrisRejectInsteadOfDroppingAttachments() async throws {
        for uri in ["file:///does-not-exist/host.txt", "content://provider/file", "https://example.test/file", FileManager.default.temporaryDirectory.absoluteString] {
            let id = UUID().uuidString.lowercased()
            _ = try await collect(id)
            do { _ = try await inspectFiles(id, uris: [uri]); XCTFail("Explicit invalid file must reject") }
            catch { }
            release(id)
        }
    }
    func testFileInspectionUsesBackendLimitsAndReleaseRejectsPendingInspection() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("relay-host-limit-\(UUID()).bin")
        FileManager.default.createFile(atPath: file.path, contents: Data())
        defer { try? FileManager.default.removeItem(at: file) }
        let handle = try FileHandle(forWritingTo: file); try handle.truncate(atOffset: 4 * 1024 * 1024); try handle.close()
        let id = UUID().uuidString.lowercased(); _ = try await collect(id)
        let accepted = try await inspectFiles(id, uris: [file.absoluteString], bytes: 4 * 1024 * 1024)
        XCTAssertEqual((accepted["attachments"] as? [NSNumber])?.map(\.intValue), [4 * 1024 * 1024])
        do { _ = try await inspectFiles(id, uris: [file.absoluteString], bytes: 3 * 1024 * 1024); XCTFail("Backend limit must reject") }
        catch { }
        var resolved = 0; var rejected = 0
        bridge.inspectFiles(fileOptions(id, uris: [file.absoluteString]), resolve: { _ in resolved += 1 }, reject: { _, _, _ in rejected += 1 })
        release(id)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(resolved, 0); XCTAssertEqual(rejected, 1); XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
    }
    func testFileInspectionLeaseSurvivesReleaseUntilItsWorkerSettles() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("relay-host-busy-\(UUID()).txt")
        try Data("host".utf8).write(to: file); defer { try? FileManager.default.removeItem(at: file) }
        let ids = (0..<5).map { _ in UUID().uuidString.lowercased() }
        for id in ids { _ = try await collect(id) }
        for id in ids.prefix(4) {
            bridge.inspectFiles(fileOptions(id, uris: [file.absoluteString]), resolve: { _ in XCTFail("Released operation must not resolve") }, reject: { _, _, _ in })
            release(id)
        }
        let second = ids[4]
        var code: String?
        bridge.inspectFiles(fileOptions(second, uris: [file.absoluteString]), resolve: { _ in XCTFail("Lease must remain busy") }, reject: { value, _, _ in code = value })
        XCTAssertEqual(code, "E_BUSY")
        try await Task.sleep(nanoseconds: 100_000_000)
        let result = try await inspectFiles(second, uris: [file.absoluteString])
        XCTAssertEqual((result["attachments"] as? [NSNumber])?.map(\.intValue), [4])
        release(second)
    }
    private func options(_ id: String) -> String {
        String(decoding: try! JSONSerialization.data(withJSONObject: ["operationId": id, "appId": "app.example"]), as: UTF8.self)
    }
    private func collect(_ id: String) async throws -> [String: Any] {
        let json: String = try await withCheckedThrowingContinuation { continuation in
            bridge.collect(options(id), resolve: { continuation.resume(returning: $0 as! String) },
                reject: { _, message, _ in continuation.resume(throwing: NSError(domain: "Relay bridge", code: 1, userInfo: [NSLocalizedDescriptionKey: message])) })
        }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }
    private func fileOptions(_ id: String, uris: [String], bytes: Int = 3 * 1024 * 1024) -> String {
        String(decoding: try! JSONSerialization.data(withJSONObject: ["operationId": id, "attachmentURIs": uris, "uploadLimits": ["maxFiles": 10, "maxFileBytes": bytes, "maxTotalFileBytes": bytes]]), as: UTF8.self)
    }
    private func inspectFiles(_ id: String, uris: [String], bytes: Int = 3 * 1024 * 1024) async throws -> [String: Any] {
        let json: String = try await withCheckedThrowingContinuation { continuation in
            bridge.inspectFiles(fileOptions(id, uris: uris, bytes: bytes), resolve: { continuation.resume(returning: $0 as! String) },
                reject: { _, message, _ in continuation.resume(throwing: NSError(domain: "Relay bridge", code: 1, userInfo: [NSLocalizedDescriptionKey: message])) })
        }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
    }
    private func capture(_ id: String, deadline: Date = Date().addingTimeInterval(5)) async throws -> [String: Any]? {
        let options = String(decoding: try JSONSerialization.data(withJSONObject: ["operationId": id, "captureDeadline": deadline.timeIntervalSince1970 * 1000]), as: UTF8.self)
        let json: String = try await withCheckedThrowingContinuation { continuation in
            bridge.capture(options, resolve: { continuation.resume(returning: $0 as! String) },
                reject: { _, message, _ in continuation.resume(throwing: NSError(domain: "Relay bridge", code: 1, userInfo: [NSLocalizedDescriptionKey: message])) })
        }
        return try JSONSerialization.jsonObject(with: Data(json.utf8), options: [.fragmentsAllowed]) as? [String: Any]
    }
    private func release(_ id: String) {
        bridge.release(id, resolve: { _ in }, reject: { _, message, _ in XCTFail(message) })
    }
}
