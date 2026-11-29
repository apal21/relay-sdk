import XCTest
import Network
import UIKit
import SwiftUI
@testable import FeedbackSDK

final class FeedbackPayloadTests: XCTestCase {
    func testScalarsAndNumberPrecision() throws {
        XCTAssertEqual(FeedbackPayload.snapshot("hello").value, .string("hello"))
        XCTAssertEqual(FeedbackPayload.snapshot(nil).value, .null)
        XCTAssertEqual(FeedbackPayload.snapshot(NSNumber(value: true)).value, .bool(true))
        XCTAssertEqual(FeedbackPayload.snapshot(NSNumber(value: 1)).value, .number(1))
        let large = try object(FeedbackPayload.snapshot(UInt64.max))
        XCTAssertEqual((large["value"] as? [String: Any])?["value"] as? String, String(UInt64.max))
        _ = try JSONEncoder().encode(FeedbackPayload.snapshot(Double.nan))
    }

    func testStoredFieldsCyclesAndRedaction() throws {
        let node = PayloadNode(); node.next = node
        defer { node.next = nil }
        let value = try XCTUnwrap(try object(FeedbackPayload.snapshot(node))["value"] as? [String: Any])
        XCTAssertEqual((value["next"] as? [String: Any])?["$ref"] as? String, "#")
        XCTAssertEqual((value["password"] as? [String: Any])?["$type"] as? String, "redacted")
        XCTAssertEqual(value["tokenCount"] as? Int, 42)
        let set = try XCTUnwrap(try object(FeedbackPayload.snapshot(Set([node])))["value"] as? [String: Any])
        let member = try XCTUnwrap((set["values"] as? [[String: Any]])?.first)
        XCTAssertEqual((member["next"] as? [String: Any])?["$ref"] as? String, "#/values/0")
    }

    func testErrorDomainCodeUserInfoAndUnderlyingCause() throws {
        let cause = NSError(domain: "Cause", code: 1, userInfo: [NSLocalizedDescriptionKey: "inner"])
        let error = NSError(domain: "Example", code: 42, userInfo: [NSLocalizedDescriptionKey: "outer", NSUnderlyingErrorKey: cause, "accessToken": "private"])
        let payload = FeedbackPayload.snapshot(error)
        XCTAssertEqual(payload.type, "error")
        let value = try XCTUnwrap(try object(payload)["value"] as? [String: Any])
        XCTAssertEqual(value["message"] as? String, "outer")
        XCTAssertEqual(value["domain"] as? String, "Example")
        XCTAssertEqual(value["code"] as? Int, 42)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(payload), as: UTF8.self).contains("private"))
    }

    func testCustomReflectionAndCyclicObjCCollectionsAreNotExecuted() throws {
        var called = false
        let custom = UnsafeReflection { called = true }
        _ = FeedbackPayload.snapshot(custom)
        XCTAssertFalse(called)
        let array = NSMutableArray(); array.add(array)
        defer { array.removeAllObjects() }
        _ = try JSONEncoder().encode(FeedbackPayload.snapshot(array))
    }

    func testTraversalWireBoundsAndMixedKeyMaps() throws {
        var deep: Any = 1
        for _ in 0..<100 { deep = ["child": deep] }
        for input: Any in [deep, Array(0..<10000), String(repeating: "🙂", count: 100000)] {
            let payload = FeedbackPayload.snapshot(input)
            XCTAssertTrue(payload.truncated)
            XCTAssertLessThanOrEqual(try JSONEncoder().encode(payload).count, 32 * 1024)
        }
        let map: [AnyHashable: Any] = [1: "one", "password": "private"]
        let encoded = try JSONEncoder().encode(FeedbackPayload.snapshot(map))
        XCTAssertFalse(String(decoding: encoded, as: UTF8.self).contains("private"))
        let value = try XCTUnwrap(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual((value["value"] as? [String: Any])?["$type"] as? String, "map")
        if case .string(let text) = FeedbackPayload.snapshot(String(repeating: "a", count: 8191) + "🙂").value {
            XCTAssertLessThanOrEqual(text.utf8.count, 8192)
            XCTAssertFalse(text.contains("�"))
        } else { XCTFail("Expected a truncated string") }
    }

    private func object(_ payload: FeedbackPayload) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(payload)) as? [String: Any])
    }
}

private final class PayloadNode: Hashable {
    var next: PayloadNode?; var password = "private"; var tokenCount = 42
    static func == (lhs: PayloadNode, rhs: PayloadNode) -> Bool { lhs === rhs }
    func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}
private struct UnsafeReflection: CustomReflectable {
    let called: () -> Void
    var customMirror: Mirror { called(); return Mirror(reflecting: 1) }
}

@MainActor
final class FeedbackInvocationTests: XCTestCase {
    func testClosingDuringErrorNormalizationCannotPresentOrSubmit() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene); let host = UIViewController()
        window.rootViewController = host; window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let client = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in XCTFail("Cancelled input must not submit") }
        defer { client.destroy() }
        let error = InspectableError { client.close() }
        do { _ = try await client.invoke(error, from: host); XCTFail("Expected cancellation") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertFalse(client.isOpen)
        XCTAssertNil(host.presentedViewController)
    }

    func testCaptureDisablingWhileLoadingIsPermanentForThatForm() async throws {
        for enabled in [true, false] { try await captureDisablingWhileLoading(type: "form", initiallyEnabled: enabled) }
    }

    func testCaptureDisablingWhileLoadingIsPermanentForThatEvent() async throws {
        for enabled in [true, false] { try await captureDisablingWhileLoading(type: "event", initiallyEnabled: enabled) }
    }

    private func captureDisablingWhileLoading(type: String, initiallyEnabled: Bool) async throws {
        let server = try TriggerSettingsServer(type: type, screenshot: true, held: true)
        try await server.start(); defer { server.stop() }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene); let host = UIViewController()
        window.rootViewController = host; window.makeKeyAndVisible(); host.view.backgroundColor = .systemGreen
        defer { window.isHidden = true }
        window.layoutIfNeeded(); try await Task.sleep(nanoseconds: 100_000_000)
        var reports: [FeedbackReport] = []
        let submitted = expectation(description: "Report submitted")
        let client = FeedbackClient(configuration: .init(screenshotEnabled: initiallyEnabled), remoteConfiguration: try server.source()) { reports.append($0); submitted.fulfill() }
        defer { client.destroy() }
        let invocation = Task { try await client.invoke("attached", from: host) }
        await fulfillment(of: [server.requested], timeout: 3)
        if initiallyEnabled { client.setScreenshotEnabled(false) }
        client.setScreenshotEnabled(true)
        server.release()
        _ = try await invocation.value
        if type == "form" { (host.presentedViewController as? FeedbackViewController)?.onSubmit?("Text only") }
        await fulfillment(of: [submitted], timeout: 3)
        XCTAssertEqual(reports.count, 1)
        XCTAssertNil(reports.first?.screenshot, "Re-enabling must affect future invocations only")
    }

    func testEventsWithoutAWindowAwaitDeliveryAndRetainRetryID() async throws {
        let server = try TriggerSettingsServer(type: "event", screenshot: false)
        try await server.start(); defer { server.stop() }
        var reports: [FeedbackReport] = []
        let client = FeedbackClient(remoteConfiguration: try server.source()) { report in
            reports.append(report)
            if reports.count == 1 { throw NSError(domain: "private-token", code: 1) }
        }
        defer { client.destroy() }
        let id = UUID().uuidString
        do { _ = try await client.invoke(NSError(domain: "Example", code: 42), options: .init(reportID: id)); XCTFail("Expected delivery failure") }
        catch let error as FeedbackInvocationError { XCTAssertEqual(error.reportID, id); XCTAssertFalse(error.localizedDescription.contains("private-token")) }
        let result = try await client.invoke(NSError(domain: "Example", code: 42), options: .init(reportID: id))
        XCTAssertEqual(result.status, .submitted); XCTAssertEqual(result.reportID, id)
        XCTAssertFalse(client.isOpen); XCTAssertEqual(reports.count, 2)
        XCTAssertEqual(reports[0].type, .event); XCTAssertEqual(reports[0].data?.type, "error")
        XCTAssertNil(reports[0].screenshot); XCTAssertNil(reports[0].device["viewport"])
        XCTAssertNotNil(reports[0].device["osName"])
    }

    func testEventCaptureFollowsBackendAndHostPermissionsWithoutOpeningAForm() async throws {
        let server = try TriggerSettingsServer(type: "event", screenshot: true)
        try await server.start(); defer { server.stop() }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene); let host = UIViewController()
        window.rootViewController = host; window.makeKeyAndVisible(); host.view.backgroundColor = .systemGreen
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 100_000_000) // Let the host render its first frame before capture.
        var screenshots: [Bool] = []
        let client = FeedbackClient(configuration: .init(screenshotEnabled: false), remoteConfiguration: try server.source()) { report in screenshots.append(report.screenshot != nil) }
        defer { client.destroy() }
        _ = try await client.invoke("first", from: host)
        client.setScreenshotEnabled(true)
        _ = try await client.invoke("second", from: host)
        _ = try await client.invoke("third", from: host, options: .init(screenshotEnabled: false))
        XCTAssertEqual(screenshots, [false, true, false])
        XCTAssertNil(host.presentedViewController)
        client.handleShake(in: window)
        XCTAssertFalse(client.isOpen, "Event triggers never auto-submit through a shake")
    }

    func testCloseCancelsPendingEventAndTheClientCanBeUsedAgain() async throws {
        let server = try TriggerSettingsServer(type: "event", screenshot: false)
        try await server.start(); defer { server.stop() }
        let entered = expectation(description: "Event handler entered")
        var wait = true
        let client = FeedbackClient(remoteConfiguration: try server.source()) { _ in
            if wait { entered.fulfill(); try await Task.sleep(nanoseconds: 60_000_000_000) }
        }
        defer { client.destroy() }
        let task = Task { try await client.invoke("pending") }
        await fulfillment(of: [entered], timeout: 3)
        client.close()
        do { _ = try await task.value; XCTFail("Canceled events must not succeed") } catch { XCTAssertTrue(error is CancellationError) }
        wait = false
        let result = try await client.invoke("next")
        XCTAssertEqual(result.status, .submitted)
    }

    func testFormTriggerIncludesSuppliedData() async throws {
        let server = try TriggerSettingsServer(type: "form", screenshot: false)
        try await server.start(); defer { server.stop() }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene); let host = UIViewController()
        window.rootViewController = host; window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let submitted = expectation(description: "Form submitted")
        var report: FeedbackReport?
        let client = FeedbackClient(remoteConfiguration: try server.source()) { value in report = value; submitted.fulfill() }
        defer { client.destroy() }
        let result = try await client.invoke(["count": 42], from: host)
        XCTAssertEqual(result.status, .presented)
        var inspected = false
        let repeated = try await client.invoke(InspectableError { inspected = true }, from: host)
        XCTAssertEqual(repeated.status, .alreadyOpen)
        XCTAssertFalse(inspected, "An existing draft must ignore new input without inspecting it")
        let form = try XCTUnwrap(host.presentedViewController as? FeedbackViewController)
        form.onSubmit?("User feedback")
        await fulfillment(of: [submitted], timeout: 3)
        XCTAssertEqual(report?.type, .form); XCTAssertEqual(report?.message, "User feedback")
        XCTAssertEqual(report?.data?.value, .object(["count": .number(42)]))
    }
}

private struct InspectableError: LocalizedError {
    let onRead: @MainActor @Sendable () -> Void
    var errorDescription: String? {
        MainActor.assumeIsolated { onRead() }
        return "Test error"
    }
}

private final class TriggerSettingsServer {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "feedback.test.trigger")
    private let settings: Data
    let requested = XCTestExpectation(description: "Trigger settings requested")
    private let gate: DispatchSemaphore?
    init(type: String, screenshot: Bool, held: Bool = false) throws {
        listener = try NWListener(using: .tcp, on: .any)
        gate = held ? DispatchSemaphore(value: 0) : nil
        settings = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "type": type, "enabled": true, "screenshotEnabled": screenshot, "shakeEnabled": true])
    }
    func start() async throws {
        let ready = XCTestExpectation(description: "Trigger HTTP fixture ready")
        let body = settings
        listener.stateUpdateHandler = { state in if case .ready = state { ready.fulfill() } }
        listener.newConnectionHandler = { [queue, gate, requested] connection in
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { _, _, _, _ in
                requested.fulfill()
                _ = gate?.wait(timeout: .now() + 4)
                var response = Data("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n".utf8)
                response.append(body)
                connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        listener.start(queue: queue)
        await XCTWaiter.fulfillment(of: [ready], timeout: 3)
        guard listener.port != nil else { throw NSError(domain: "Trigger fixture", code: 1) }
    }
    func source() throws -> FeedbackDeliveryConfiguration {
        try FeedbackDeliveryConfiguration(baseURL: URL(string: "http://127.0.0.1:\(listener.port!.rawValue)")!, projectID: "project", triggerID: "trigger", publishableKey: "pk_test", requestTimeout: 2)
    }
    func release() { gate?.signal() }
    func stop() { release(); listener.cancel() }
}

final class FeedbackModelTests: XCTestCase {
    func testMetadataSeparatesImageBytesAndPreservesNestedContext() throws {
        let report = FeedbackReport(id: UUID().uuidString, invokedAt: "2026-01-01T00:00:00Z", trigger: .code,
                                    message: "A report", app: .init(id: "com.example.app"),
                                    sdk: .init(platform: .reactNative), device: [:],
                                    context: ["nested": .object(["values": .array([.null, .bool(true), .number(3)])])],
                                    screenshot: .init(data: Data([1, 2, 3]), width: 20, height: 10))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: report.metadataJSONData()) as? [String: Any])
        let image = try XCTUnwrap(json["screenshot"] as? [String: Any])
        XCTAssertEqual(image["mimeType"] as? String, "image/png")
        XCTAssertEqual(image["width"] as? Int, 20)
        XCTAssertEqual(image["byteSize"] as? Int, 3)
        XCTAssertNil(image["data"])
        XCTAssertEqual((json["sdk"] as? [String: Any])?["platform"] as? String, "react-native")
        XCTAssertNotNil(json["context"])
    }

    func testJSONValueRoundTripAndNonfiniteRejection() throws {
        let context: [String: JSONValue] = ["enabled": .bool(true), "name": .string("demo"), "list": .array([.number(2), .null])]
        XCTAssertEqual(try JSONDecoder().decode([String: JSONValue].self, from: JSONEncoder().encode(context)), context)
        XCTAssertThrowsError(try JSONEncoder().encode(["bad": JSONValue.number(.infinity)]))
    }

    func testPrivacyManifestIsPackaged() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let plist = try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
        XCTAssertEqual(plist["NSPrivacyTracking"] as? Bool, false)
    }
}

@MainActor
final class FeedbackDiagnosticsTests: XCTestCase {
    func testSnapshotContainsOnlyFiniteAllowlistedDiagnosticsAndRestoresBatteryMonitoring() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
        let wasMonitoring = UIDevice.current.isBatteryMonitoringEnabled
        let values = Diagnostics.snapshot(window: window)
        XCTAssertEqual(UIDevice.current.isBatteryMonitoringEnabled, wasMonitoring)
        let allowed: Set<String> = ["osName", "osVersion", "model", "manufacturer", "language", "viewport", "batteryLevel", "batteryState",
                                    "memoryTotalBytes", "memoryAvailableAppBytes", "processorCount", "lowPowerMode", "thermalState", "appearance",
                                    "layoutDirection", "contentSizeCategory", "displayWidthPixels", "displayHeightPixels", "displayMaxFramesPerSecond",
                                    "safeAreaInsets", "locale"]
        XCTAssertTrue(Set(values.keys).isSubset(of: allowed))
        for key in ["memoryTotalBytes", "processorCount", "displayWidthPixels", "displayHeightPixels", "displayMaxFramesPerSecond"] {
            guard case .number(let value) = values[key] else { return XCTFail("Missing numeric diagnostic: \(key)") }
            XCTAssertTrue(value.isFinite && value > 0, key)
        }
        guard case .number(let available) = values["memoryAvailableAppBytes"] else { return XCTFail("Missing app memory headroom") }
        XCTAssertTrue(available.isFinite && available >= 0)
        XCTAssertEqual(values["memoryTotalBytes"], .number(Double(ProcessInfo.processInfo.physicalMemory)))
        XCTAssertEqual(values["lowPowerMode"], .bool(ProcessInfo.processInfo.isLowPowerModeEnabled))
        XCTAssertEqual(values["locale"], .string(Locale.current.identifier))
        XCTAssertNoThrow(try JSONEncoder().encode(values))
    }

    func testEffectiveHostTraitsAndInsetsAreCopiedWithoutFollowingLaterUIChanges() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
        let view = DiagnosticHostView()
        view.semanticContentAttribute = .forceRightToLeft
        let values = Diagnostics.snapshot(window: window, hostView: view)
        XCTAssertEqual(values["appearance"], .string("dark"))
        XCTAssertEqual(values["layoutDirection"], .string("rtl"))
        XCTAssertEqual(values["contentSizeCategory"], .string(UIContentSizeCategory.accessibilityExtraExtraLarge.rawValue))
        XCTAssertEqual(values["safeAreaInsets"], .object(["top": .number(11), "right": .number(22), "bottom": .number(33), "left": .number(44)]))
        view.snapshotTraits = UITraitCollection(userInterfaceStyle: .light)
        view.snapshotInsets = .zero
        view.semanticContentAttribute = .forceLeftToRight
        XCTAssertEqual(values["appearance"], .string("dark"))
        XCTAssertEqual(values["layoutDirection"], .string("rtl"))
    }

    func testInvalidInsetsAndUnspecifiedTraitsAreOmitted() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
        let view = DiagnosticHostView()
        view.snapshotTraits = UITraitCollection()
        view.snapshotInsets = UIEdgeInsets(top: .nan, left: 0, bottom: 0, right: 0)
        let values = Diagnostics.snapshot(window: window, hostView: view)
        XCTAssertNil(values["safeAreaInsets"])
        XCTAssertNil(values["appearance"])
        XCTAssertNil(values["contentSizeCategory"])
    }

    func testCanceledNetworkProbeCannotReturnLateMetadata() async {
        let probe = NetworkProbe()
        probe.cancel()
        probe.cancel()
        let first = await probe.run()
        let repeated = await probe.run()
        XCTAssertNil(first)
        XCTAssertNil(repeated)
        let task = Task { await Diagnostics.networkSnapshot() }
        task.cancel()
        let canceled = await task.value
        XCTAssertNil(canceled)
    }

    func testNetworkSnapshotIsBoundedAndUsesOnlyPathFlags() async throws {
        let start = Date()
        let values = await Diagnostics.networkSnapshot()
        XCTAssertLessThan(Date().timeIntervalSince(start), 2)
        guard let values else { return } // A timeout is an allowed best-effort result.
        guard case .string(let type) = values["networkType"] else { return XCTFail("Missing network type") }
        XCTAssertTrue(["none", "wifi", "cellular", "ethernet", "other"].contains(type))
        if type == "none" { XCTAssertEqual(values.count, 1) }
        else {
            let flags = ["networkExpensive", "networkConstrained", "networkSupportsIPv4", "networkSupportsIPv6", "networkSupportsDNS"]
            XCTAssertEqual(values.count, flags.count + 1)
            for key in flags {
                guard case .bool = values[key] else { return XCTFail("Missing path Boolean: \(key)") }
            }
        }
        XCTAssertNoThrow(try JSONEncoder().encode(values))
    }
}

@MainActor
private final class DiagnosticHostView: UIView {
    var snapshotTraits = UITraitCollection(traitsFrom: [UITraitCollection(userInterfaceStyle: .dark),
        UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraLarge)])
    var snapshotInsets = UIEdgeInsets(top: 11, left: 44, bottom: 33, right: 22)
    override var traitCollection: UITraitCollection { snapshotTraits }
    override var safeAreaInsets: UIEdgeInsets { snapshotInsets }
}

@MainActor
final class FeedbackLifecycleTests: XCTestCase {
    private var window: UIWindow!
    private var host: UIViewController!
    private var client: FeedbackClient?

    override func setUp() async throws {
        try await super.setUp()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = FeedbackShakeWindow(windowScene: scene)
        host = UIViewController(); host.view.backgroundColor = .systemPurple
        window.rootViewController = host; window.makeKeyAndVisible()
        try await waitUntil { scene.activationState == .foregroundActive && self.host.view.window != nil }
        try await Task.sleep(nanoseconds: 150_000_000)
    }

    override func tearDown() async throws {
        client?.destroy(); client = nil
        window?.isHidden = true; window = nil; host = nil
        try await super.tearDown()
    }

    func testMissingHostAndDestroyedClientFailPredictably() {
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        guard case .unavailable = feedback.open(from: UIViewController()) else { return XCTFail("Expected unavailable host") }
        window.isHidden = true
        guard case .unavailable = feedback.open(from: host) else { return XCTFail("Hidden windows must be unavailable") }
        window.makeKeyAndVisible()
        window.alpha = 0
        guard case .unavailable = feedback.open(from: host) else { return XCTFail("Transparent windows must be unavailable") }
        window.alpha = 1
        feedback.destroy()
        XCTAssertEqual(feedback.open(from: host), .destroyed)
    }

    func testShakeWindowRequiresOptInAndForwardsOneShakeReport() async throws {
        var reports: [FeedbackReport] = []
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { reports.append($0) }
        client = feedback
        let shakeWindow = try XCTUnwrap(window as? FeedbackShakeWindow)
        shakeWindow.feedbackClient = feedback

        shakeWindow.motionEnded(.motionShake, with: nil)
        XCTAssertFalse(feedback.isOpen, "Shake must remain disabled until explicitly enabled")
        XCTAssertNil(host.presentedViewController)

        feedback.setShakeEnabled(true)
        shakeWindow.motionEnded(.motionShake, with: nil)
        XCTAssertTrue(feedback.isOpen)
        let form = try await formController()
        shakeWindow.motionEnded(.motionShake, with: nil)
        XCTAssertTrue(host.presentedViewController === form, "A repeated shake must reuse the active draft")

        try submit(form, text: "Opened with shake")
        try await waitUntil { reports.count == 1 && !feedback.isOpen }
        XCTAssertEqual(reports.count, 1)
        XCTAssertEqual(reports[0].trigger, .shake)
        XCTAssertEqual(reports[0].message, "Opened with shake")
    }

    func testReportKeepsEffectiveHostDiagnosticsFromBeforeTheFormOpens() async throws {
        window.overrideUserInterfaceStyle = .light
        host.overrideUserInterfaceStyle = .dark
        host.view.semanticContentAttribute = .forceRightToLeft
        try await waitUntil { self.host.view.traitCollection.userInterfaceStyle == .dark }
        var report: FeedbackReport?
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { report = $0 }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        let form = try await formController()
        host.overrideUserInterfaceStyle = .light
        host.view.semanticContentAttribute = .forceLeftToRight
        try submit(form, text: "Host diagnostics")
        try await waitUntil { report != nil }
        XCTAssertEqual(report?.device["appearance"], .string("dark"))
        XCTAssertEqual(report?.device["layoutDirection"], .string("rtl"))
        XCTAssertNotNil(report?.device["memoryTotalBytes"])
        XCTAssertNotNil(report?.device["safeAreaInsets"])
    }

    func testFailureRetainsDraftRetryIDAndContextSnapshot() async throws {
        var reports: [FeedbackReport] = []
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { report in
            reports.append(report)
            if reports.count == 1 { throw NSError(domain: "test", code: 1, userInfo: [NSLocalizedDescriptionKey: "Internal upload URL with secret-token"]) }
        }
        client = feedback
        try feedback.setContext(["account": .string("first")])
        XCTAssertEqual(feedback.open(from: host), .presented)
        XCTAssertEqual(feedback.open(from: host), .alreadyOpen)
        try feedback.setContext(["account": .string("changed")])
        let form = try await formController()
        try submit(form, text: "  Needs fixing \n")
        try await waitUntil { reports.count == 1 && self.button("feedback.submit", in: form.view)?.isEnabled == true }
        let status = try XCTUnwrap(find("feedback.status", in: form.view) as? UILabel)
        XCTAssertEqual(status.text, "Couldn’t submit feedback. Please try again.")
        try submit(form, text: "  Needs fixing \n")
        try await waitUntil { reports.count == 2 && !feedback.isOpen }
        XCTAssertEqual(reports[0].id, reports[1].id)
        XCTAssertEqual(reports[0].message, "Needs fixing")
        XCTAssertEqual(reports[0].context["account"], .string("first"))
        XCTAssertNil(reports[0].screenshot)
    }

    func testCloseIgnoresLateSuccessAndAllowsFreshDraft() async throws {
        var continuation: CheckedContinuation<Void, Error>?
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in
            try await withCheckedThrowingContinuation { continuation = $0 }
        }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        let form = try await formController()
        try submit(form, text: "Waiting")
        try await waitUntil { continuation != nil }
        feedback.close()
        try await waitUntil { self.host.presentedViewController == nil && self.host.transitionCoordinator == nil }
        XCTAssertEqual(feedback.open(from: host), .presented)
        continuation?.resume(); continuation = nil
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertTrue(feedback.isOpen, "A canceled attempt must not close the next draft")
    }

    func testRemovedScreenshotNeverReachesHost() async throws {
        var report: FeedbackReport?
        let feedback = FeedbackClient { report = $0 }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        let form = try await formController()
        let remove = try XCTUnwrap(button("feedback.removeScreenshot", in: form.view))
        // Capture may legitimately fail in a simulator; removal must still clear the draft.
        remove.sendActions(for: .touchUpInside)
        try submit(form, text: "Without image")
        try await waitUntil { report != nil }
        XCTAssertNil(report?.screenshot)
    }

    func testBlankSubmissionAndDuplicateTapsAreSuppressed() async throws {
        var count = 0
        var continuation: CheckedContinuation<Void, Error>?
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in
            count += 1
            try await withCheckedThrowingContinuation { continuation = $0 }
        }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        let form = try await formController()
        try submit(form, text: " \n ")
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(count, 0)
        try submit(form, text: "Once")
        try submit(form, text: "Twice")
        try await waitUntil { count == 1 }
        XCTAssertEqual(count, 1)
        feedback.close(); continuation?.resume(); continuation = nil
    }

    func testImmediateReopenDuringDismissalCannotCreateAnInvisibleDraft() async throws {
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        _ = try await formController()
        feedback.close()
        if host.presentedViewController != nil {
            guard case .unavailable = feedback.open(from: host) else { return XCTFail("Must wait for dismissal") }
            XCTAssertFalse(feedback.isOpen)
        }
        try await waitUntil { self.host.presentedViewController == nil && self.host.transitionCoordinator == nil }
        XCTAssertEqual(feedback.open(from: host), .presented)
        XCTAssertTrue(feedback.isOpen)
    }

    func testHostDrivenDismissalDiscardsTheDraft() async throws {
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        _ = try await formController()
        try await Task.sleep(nanoseconds: 400_000_000)
        host.dismiss(animated: false)
        try await waitUntil { !feedback.isOpen }
        XCTAssertEqual(feedback.open(from: host), .presented)
    }

    func testAnotherModalDismissalDoesNotCreateAnInvisibleDraft() async throws {
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        client = feedback
        let modal = UIViewController()
        modal.view.backgroundColor = .systemBackground
        host.present(modal, animated: false)
        try await Task.sleep(nanoseconds: 100_000_000)
        modal.dismiss(animated: true)
        if host.presentedViewController != nil {
            guard case .unavailable = feedback.open(from: host) else { return XCTFail("Host transition should be unavailable") }
            XCTAssertFalse(feedback.isOpen)
        }
        try await waitUntil { self.host.presentedViewController == nil && self.host.transitionCoordinator == nil }
        XCTAssertEqual(feedback.open(from: host), .presented)
    }

    func testDestroyIsTerminalBeforeCloseObserversRun() async throws {
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        _ = try await formController()
        var reopened: FeedbackOpenResult?
        feedback.didClose = { reopened = feedback.open(from: self.host) }
        feedback.destroy()
        XCTAssertEqual(reopened, .destroyed)
        XCTAssertFalse(feedback.isOpen)
    }

    func testSwiftUIPresentationRefusalResetsBindingForRetry() async throws {
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        client = feedback
        let model = PresentationModel(client: feedback)
        let rejectingHost = RejectingPresenter()
        window.rootViewController = rejectingHost
        host = rejectingHost
        mount(PresentationView(model: model))
        try await Task.sleep(nanoseconds: 100_000_000)
        model.showing = true
        try await waitUntil { !model.showing }
        XCTAssertFalse(feedback.isOpen)
    }

    func testSwiftUIUsesReplacementClient() async throws {
        let first = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        let second = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        client = second
        let model = PresentationModel(client: first)
        mount(PresentationView(model: model))
        try await Task.sleep(nanoseconds: 100_000_000)
        first.destroy()
        model.client = second
        try await Task.sleep(nanoseconds: 100_000_000)
        model.showing = true
        try await waitUntil { second.isOpen || !model.showing }
        XCTAssertTrue(second.isOpen)
        XCTAssertFalse(first.isOpen)
    }

    func testCloseDuringPresentationLeavesNoOrphanedForm() async throws {
        let feedback = FeedbackClient(configuration: .init(screenshotEnabled: false)) { _ in }
        client = feedback
        XCTAssertEqual(feedback.open(from: host), .presented)
        feedback.close()
        try await waitUntil { self.host.presentedViewController == nil && self.host.transitionCoordinator == nil }
        XCTAssertFalse(feedback.isOpen)
        XCTAssertEqual(feedback.open(from: host), .presented)
    }

    func testCloseDuringCaptureCancelsOpening() async throws {
        let feedback = FeedbackClient { _ in }
        client = feedback
        _ = try await installCaptureHook { feedback.close() }
        guard case .unavailable = feedback.open(from: host) else { return XCTFail("Closing during capture must cancel opening") }
        XCTAssertFalse(feedback.isOpen)
        XCTAssertNil(host.presentedViewController)
    }

    func testDestroyDuringCaptureRemainsTerminal() async throws {
        let feedback = FeedbackClient { _ in }
        client = feedback
        _ = try await installCaptureHook { feedback.destroy() }
        XCTAssertEqual(feedback.open(from: host), .destroyed)
        XCTAssertFalse(feedback.isOpen)
        XCTAssertNil(host.presentedViewController)
    }

    func testDisableThenEnableDuringCaptureStillDiscardsThePendingImage() async throws {
        var report: FeedbackReport?
        let feedback = FeedbackClient { report = $0 }
        client = feedback
        _ = try await installCaptureHook {
            feedback.setScreenshotEnabled(false)
            feedback.setScreenshotEnabled(true)
        }
        XCTAssertEqual(feedback.open(from: host), .presented)
        let form = try await formController()
        let image = try XCTUnwrap(find("feedback.screenshot", in: form.view) as? UIImageView)
        XCTAssertNil(image.image)
        try submit(form, text: "No pending image")
        try await waitUntil { report != nil }
        XCTAssertNil(report?.screenshot)
    }

    func testOpeningDuringCaptureReusesTheExistingDraft() async throws {
        let feedback = FeedbackClient { _ in }
        client = feedback
        var nested: FeedbackOpenResult?
        _ = try await installCaptureHook { nested = feedback.open(from: self.host) }
        XCTAssertEqual(feedback.open(from: host), .presented)
        XCTAssertEqual(nested, .alreadyOpen)
        _ = try await formController()
        XCTAssertTrue(feedback.isOpen)
    }

    private func installCaptureHook(_ callback: @escaping () -> Void) async throws -> CaptureHookWindow {
        let scene = try XCTUnwrap(window.windowScene)
        window.isHidden = true
        let captureWindow = CaptureHookWindow(windowScene: scene)
        window = captureWindow
        host = UIViewController()
        captureWindow.rootViewController = host
        captureWindow.makeKeyAndVisible()
        try await waitUntil { self.host.view.window != nil }
        captureWindow.onCapture = callback
        return captureWindow
    }

    private func mount<Content: View>(_ content: Content) {
        let child = UIHostingController(rootView: content)
        host.addChild(child)
        child.view.frame = host.view.bounds
        child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.view.addSubview(child.view)
        child.didMove(toParent: host)
    }

    private func formController() async throws -> FeedbackViewController {
        try await waitUntil { self.host.presentedViewController is FeedbackViewController }
        let form = try XCTUnwrap(host.presentedViewController as? FeedbackViewController)
        form.loadViewIfNeeded()
        try await waitUntil { !form.isBeingPresented && form.transitionCoordinator == nil }
        return form
    }
    private func submit(_ form: FeedbackViewController, text: String) throws {
        let input = try XCTUnwrap(find("feedback.message", in: form.view) as? UITextView)
        input.text = text; form.textViewDidChange(input)
        button("feedback.submit", in: form.view)?.sendActions(for: .touchUpInside)
    }
    private func button(_ id: String, in view: UIView) -> UIButton? { find(id, in: view) as? UIButton }
    private func find(_ id: String, in view: UIView) -> UIView? {
        if view.accessibilityIdentifier == id { return view }
        return view.subviews.lazy.compactMap { self.find(id, in: $0) }.first
    }
    private func waitUntil(_ predicate: @escaping @MainActor () -> Bool) async throws {
        for _ in 0..<100 {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTFail("Timed out waiting for expected state")
        throw NSError(domain: "FeedbackTests", code: 1)
    }
}

@MainActor
private final class PresentationModel: ObservableObject {
    @Published var showing = false
    @Published var client: FeedbackClient
    init(client: FeedbackClient) { self.client = client }
}

@MainActor
private struct PresentationView: View {
    @ObservedObject var model: PresentationModel
    var body: some View {
        Text("Host").feedbackSheet(isPresented: $model.showing, client: model.client)
    }
}

@MainActor
private final class RejectingPresenter: UIViewController {
    override func present(_ viewControllerToPresent: UIViewController, animated flag: Bool, completion: (() -> Void)? = nil) {}
}

@MainActor
private final class CaptureHookWindow: UIWindow {
    var onCapture: (() -> Void)?
    override func drawHierarchy(in rect: CGRect, afterScreenUpdates afterUpdates: Bool) -> Bool {
        let callback = onCapture
        onCapture = nil
        callback?()
        UIColor.systemPurple.setFill()
        UIRectFill(rect)
        return true
    }
}

final class FeedbackDeliveryTests: XCTestCase {
    override func tearDown() {
        DeliveryURLProtocol.handler = nil
        DeliveryURLProtocol.onStop = nil
        super.tearDown()
    }

    func testConfigurationUsesAuthenticatedGetAndRequiresTypedVersionedSettings() async throws {
        var requests = 0
        DeliveryURLProtocol.handler = { request, transport in
            requests += 1
            XCTAssertTrue(request.url!.absoluteString.hasSuffix("/triggers/form"))
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Feedback-Key"), "pk_test")
            XCTAssertNil(request.httpBody)
            transport.respond(200, json: ["schemaVersion": 1, "type": "form", "enabled": false, "screenshotEnabled": false, "shakeEnabled": true])
        }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        let settings = try await FeedbackDelivery(configuration: configuration()).loadConfiguration(session: session)
        XCTAssertFalse(settings.enabled); XCTAssertFalse(settings.screenshotEnabled); XCTAssertTrue(settings.shakeEnabled)
        XCTAssertEqual(requests, 1)
        for value: [String: Any] in [
            [:], ["schemaVersion": 2, "type": "form", "enabled": true, "screenshotEnabled": true, "shakeEnabled": false],
            ["schemaVersion": 1, "type": "form", "enabled": "true", "screenshotEnabled": true, "shakeEnabled": false],
            ["schemaVersion": 1, "type": "form", "enabled": true, "shakeEnabled": false],
        ] {
            DeliveryURLProtocol.handler = { _, transport in transport.respond(200, json: value) }
            do { _ = try await FeedbackDelivery(configuration: configuration()).loadConfiguration(session: session); XCTFail("Invalid settings must fail closed") }
            catch { }
        }
    }

    func testConfigurationCancellationStopsItsNetworkRequest() async throws {
        let started = expectation(description: "Configuration started")
        let stopped = expectation(description: "Configuration canceled")
        DeliveryURLProtocol.handler = { _, _ in started.fulfill() }
        DeliveryURLProtocol.onStop = { stopped.fulfill() }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        let delivery = FeedbackDelivery(configuration: try configuration())
        let task = Task { try await delivery.loadConfiguration(session: session) }
        await fulfillment(of: [started], timeout: 2)
        task.cancel()
        do { _ = try await task.value; XCTFail("Canceled settings must not be applied") } catch { }
        await fulfillment(of: [stopped], timeout: 2)
    }

    @MainActor func testConnectedClientLoadsOnceBeforeShakeAndHonorsRemoteDisablement() async throws {
        let queue = DispatchQueue(label: "feedback.test.configuration")
        let listener = try NWListener(using: .tcp, on: .any)
        defer { listener.cancel() }
        let started = expectation(description: "Local configuration server ready")
        var requests = 0
        var enabled = true
        listener.stateUpdateHandler = { state in if case .ready = state { started.fulfill() } }
        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { _, _, _, _ in
                requests += 1
                let body = "{\"schemaVersion\":1,\"type\":\"form\",\"enabled\":\(enabled),\"screenshotEnabled\":false,\"shakeEnabled\":true}"
                let response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
                connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        listener.start(queue: queue)
        await fulfillment(of: [started], timeout: 3)
        let port = try XCTUnwrap(listener.port)
        let source = try FeedbackDeliveryConfiguration(baseURL: URL(string: "http://127.0.0.1:\(port.rawValue)")!, projectID: "p", triggerID: "f", publishableKey: "pk_test", requestTimeout: 2)
        let feedback = FeedbackClient(remoteConfiguration: source) { _ in }
        defer { feedback.destroy() }
        async let first: Void = feedback.refreshConfiguration()
        async let second: Void = feedback.refreshConfiguration()
        try await first; try await second
        XCTAssertEqual(queue.sync { requests }, 1)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController(); window.rootViewController = host; window.makeKeyAndVisible()
        _ = host.view
        defer { window.isHidden = true }
        feedback.handleShake(in: window)
        XCTAssertTrue(feedback.isOpen, "Backend shake=true overrides the local default of false")
        let form = try XCTUnwrap(host.presentedViewController as? FeedbackViewController)
        func views(_ view: UIView) -> [UIView] { [view] + view.subviews.flatMap(views) }
        XCTAssertNil((views(form.view).first { $0.accessibilityIdentifier == "feedback.screenshot" } as? UIImageView)?.image)
        queue.sync { enabled = false }
        try await feedback.refreshConfiguration()
        XCTAssertFalse(feedback.isOpen)
        guard case .unavailable(let reason) = feedback.open(from: host) else { return XCTFail("Disabled forms must not open") }
        XCTAssertTrue(reason.contains("disabled"))
    }

    func testTextOnlyMakesOneAuthenticatedEventRequest() async throws {
        var requests = 0
        DeliveryURLProtocol.handler = { request, transport in
            requests += 1
            XCTAssertEqual(request.url?.absoluteString, "https://feedback.example/prefix/v1/sdk/projects/project%2Fpart/triggers/form")
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Feedback-Key"), "pk_test")
            let body = try! self.jsonBody(request)
            XCTAssertEqual(body["id"] as? String, "stable-report")
            XCTAssertNil(body["screenshot"]); XCTAssertNil(body["uploadId"])
            transport.respond(202, json: ["receipt": ["eventId": "event", "reportId": "stable-report", "receivedAt": "2026-01-01T00:00:00Z"]])
        }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        try await FeedbackDelivery(configuration: configuration()).submit(report(), session: session)
        XCTAssertEqual(requests, 1)
    }

    func testScreenshotUploadsMultipartThenCommitsEventWithoutLeakingAPIKey() async throws {
        var requests = 0
        let png = Data([0x89, 0x50, 0x4e, 0x47, 0xff])
        DeliveryURLProtocol.handler = { request, transport in
            requests += 1
            if requests == 1 {
                XCTAssertTrue(request.url!.path.hasSuffix("/uploads"))
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Feedback-Key"), "pk_test")
                let body = try! self.jsonBody(request)
                XCTAssertEqual(body["reportId"] as? String, "stable-report")
                let image = body["screenshot"] as? [String: Any]
                XCTAssertEqual(image?["byteSize"] as? Int, png.count)
                XCTAssertEqual(image?["mimeType"] as? String, "image/png")
                transport.respond(200, json: ["uploadId": "upload", "url": "https://s3.example/upload", "fields": ["key": "object", "policy": "policy-value"], "expiresAt": "2026-01-01T00:00:00Z"])
            } else if requests == 2 {
                XCTAssertEqual(request.url?.host, "s3.example")
                XCTAssertNil(request.value(forHTTPHeaderField: "X-Feedback-Key"))
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
                let type = request.value(forHTTPHeaderField: "Content-Type") ?? ""
                XCTAssertTrue(type.hasPrefix("multipart/form-data; boundary="))
                let body = self.body(request)
                XCTAssertNotNil(body.range(of: png))
                let text = String(decoding: body, as: UTF8.self)
                XCTAssertTrue(text.contains("name=\"key\"\r\n\r\nobject\r\n"))
                XCTAssertTrue(text.contains("name=\"policy\"\r\n\r\npolicy-value\r\n"))
                XCTAssertTrue(text.contains("name=\"file\"; filename=\"feedback.png\"\r\nContent-Type: image/png\r\n\r\n"))
                transport.respond(204)
            } else {
                XCTAssertTrue(request.url!.path.hasSuffix("/triggers/form"))
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Feedback-Key"), "pk_test")
                let body = try! self.jsonBody(request)
                XCTAssertEqual(body["id"] as? String, "stable-report")
                XCTAssertEqual(body["uploadId"] as? String, "upload")
                let image = body["screenshot"] as? [String: Any]
                XCTAssertEqual(image?["byteSize"] as? Int, png.count)
                XCTAssertNil(image?["data"])
                transport.respond(201, json: ["receipt": ["eventId": "event", "reportId": "stable-report", "receivedAt": "2026-01-01T00:00:00Z"]])
            }
        }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        try await FeedbackDelivery(configuration: configuration()).submit(report(png: png), session: session)
        XCTAssertEqual(requests, 3)
    }

    func testAcceptedDuplicateReceiptSkipsImageUploadAndEvent() async throws {
        var requests = 0
        DeliveryURLProtocol.handler = { _, transport in
            requests += 1
            transport.respond(200, json: ["alreadyAccepted": true, "receipt": ["eventId": "event", "reportId": "stable-report", "receivedAt": "2026-01-01T00:00:00Z"]])
        }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        try await FeedbackDelivery(configuration: configuration()).submit(report(png: Data([1])), session: session)
        XCTAssertEqual(requests, 1)
    }

    func testFinalRejectionFailsWithoutAutomaticRetryAndManualRetryKeepsID() async throws {
        var requests = 0
        DeliveryURLProtocol.handler = { request, transport in
            requests += 1
            XCTAssertEqual(try! self.jsonBody(request)["id"] as? String, "stable-report")
            transport.respond(requests == 1 ? 503 : 200,
                              json: ["receipt": ["eventId": "event", "reportId": "stable-report", "receivedAt": "2026-01-01T00:00:00Z"]])
        }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        let delivery = FeedbackDelivery(configuration: try configuration())
        do { try await delivery.submit(report(), session: session); XCTFail("Expected rejection") }
        catch FeedbackDeliveryError.rejected(503) {}
        XCTAssertEqual(requests, 1)
        try await delivery.submit(report(), session: session)
        XCTAssertEqual(requests, 2)
    }

    func testCancellationStopsPendingURLSessionRequest() async throws {
        let started = expectation(description: "Request started")
        let stopped = expectation(description: "Request canceled")
        DeliveryURLProtocol.handler = { _, _ in started.fulfill() }
        DeliveryURLProtocol.onStop = { stopped.fulfill() }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        let delivery = FeedbackDelivery(configuration: try configuration())
        let value = report()
        let task = Task { try await delivery.submit(value, session: session) }
        await fulfillment(of: [started], timeout: 2)
        task.cancel()
        do { try await task.value; XCTFail("Canceled delivery must not succeed") }
        catch { XCTAssertTrue(error is CancellationError || (error as? URLError)?.code == .cancelled) }
        await fulfillment(of: [stopped], timeout: 2)
    }

    func testOversizedImageFailsBeforeAnyNetworkRequest() async throws {
        DeliveryURLProtocol.handler = { _, _ in XCTFail("Oversized image must not reach network") }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        do {
            try await FeedbackDelivery(configuration: configuration()).submit(report(png: Data(repeating: 0, count: 8 * 1024 * 1024 + 1)), session: session)
            XCTFail("Expected image limit")
        } catch FeedbackDeliveryError.screenshotTooLarge {}
    }

    func testMismatchedReceiptDoesNotAcceptTheReport() async throws {
        DeliveryURLProtocol.handler = { _, transport in
            transport.respond(200, json: ["receipt": ["eventId": "event", "reportId": "another-report", "receivedAt": "2026-01-01T00:00:00Z"]])
        }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        do {
            try await FeedbackDelivery(configuration: configuration()).submit(report(), session: session)
            XCTFail("Receipt must refer to the submitted report")
        } catch FeedbackDeliveryError.invalidResponse {}
    }

    func testMalformedMultipartFieldIsRejectedBeforeUploading() async throws {
        var requests = 0
        DeliveryURLProtocol.handler = { _, transport in
            requests += 1
            transport.respond(200, json: ["uploadId": "upload", "url": "https://s3.example/upload", "fields": ["bad\r\nname": "value"]])
        }
        let session = makeSession(); defer { session.invalidateAndCancel() }
        do {
            try await FeedbackDelivery(configuration: configuration()).submit(report(png: Data([1])), session: session)
            XCTFail("Invalid part name must not reach storage")
        } catch FeedbackDeliveryError.invalidResponse {}
        XCTAssertEqual(requests, 1)
    }

    func testInvalidConfigurationIsRejected() {
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "ftp://example.com")!, projectID: "p", triggerID: "f", publishableKey: "key"))
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "https://example.com?key=bad")!, projectID: "p", triggerID: "f", publishableKey: "key"))
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "https://example.com")!, projectID: "p", triggerID: "f", publishableKey: "bad\r\nheader"))
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "https://example.com")!, projectID: "p", triggerID: "f", publishableKey: "key", requestTimeout: .infinity))
    }

    private func configuration() throws -> FeedbackDeliveryConfiguration {
        try .init(baseURL: URL(string: "https://feedback.example/prefix/")!, projectID: "project/part", triggerID: "form", publishableKey: "pk_test")
    }
    private func report(png: Data? = nil) -> FeedbackReport {
        .init(id: "stable-report", invokedAt: "2026-01-01T00:00:00Z", trigger: .code, message: "Feedback",
              app: .init(id: "com.example.app"), sdk: .init(platform: .ios), device: [:], context: [:],
              screenshot: png.map { .init(data: $0, width: 20, height: 10) })
    }
    private func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DeliveryURLProtocol.self]
        return URLSession(configuration: configuration)
    }
    private func jsonBody(_ request: URLRequest) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: body(request)) as? [String: Any])
    }
    private func body(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open(); defer { stream.close() }
        var result = Data(); var bytes = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&bytes, maxLength: bytes.count)
            guard count > 0 else { break }
            result.append(contentsOf: bytes.prefix(count))
        }
        return result
    }
}

private final class DeliveryURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: ((URLRequest, DeliveryURLProtocol) -> Void)?
    static var onStop: (() -> Void)?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.handler?(request, self) }
    override func stopLoading() { Self.onStop?() }
    func respond(_ status: Int, json: [String: Any]? = nil) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if let json { client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: json)) }
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class FeedbackLayoutTests: XCTestCase {
    func testCloseStaysCompactAtTheTrailingEdgeAcrossSizeAndAppearance() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        for width in [CGFloat(320), 844] {
            for category in [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge] {
                for direction in [UITraitEnvironmentLayoutDirection.leftToRight, .rightToLeft] {
                    for style in [UIUserInterfaceStyle.light, .dark] {
                        let traits = UITraitCollection(traitsFrom: [
                            UITraitCollection(preferredContentSizeCategory: category),
                            UITraitCollection(layoutDirection: direction),
                            UITraitCollection(userInterfaceStyle: style)
                        ])
                        let form = FeedbackViewController(screenshot: nil)
                        host.addChild(form)
                        host.setOverrideTraitCollection(traits, forChild: form)
                        traits.performAsCurrent { form.loadViewIfNeeded() }
                        form.view.semanticContentAttribute = direction == .leftToRight ? .forceLeftToRight : .forceRightToLeft
                        form.view.frame = CGRect(x: 0, y: 0, width: width, height: width == 320 ? 844 : 320)
                        host.view.addSubview(form.view)
                        form.didMove(toParent: host)
                        form.view.setNeedsLayout()
                        form.view.layoutIfNeeded()

                        let close = try XCTUnwrap(findClose(in: form.view))
                        let header = try XCTUnwrap(close.superview as? UIStackView)
                        let heading = try XCTUnwrap(header.arrangedSubviews.compactMap { $0 as? UILabel }.first)
                        let title = try XCTUnwrap(close.titleLabel)
                        let buttonFrame = close.convert(close.bounds, to: form.view)
                        let headerFrame = header.convert(header.bounds, to: form.view)
                        let titleFrame = title.convert(title.bounds, to: form.view)
                        let headingFrame = heading.convert(heading.bounds, to: form.view)
                        let expectedWidth = max(44, close.intrinsicContentSize.width)
                        let context = "width=\(width), text=\(category.rawValue), direction=\(direction.rawValue), style=\(style.rawValue)"

                        XCTAssertGreaterThanOrEqual(buttonFrame.width, 44, context)
                        XCTAssertGreaterThanOrEqual(buttonFrame.height, 44, context)
                        XCTAssertEqual(buttonFrame.width, expectedWidth, accuracy: 1, context)
                        XCTAssertEqual(title.font.pointSize, UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits).pointSize, accuracy: 0.1, context)
                        XCTAssertFalse(buttonFrame.intersects(headingFrame), context)
                        XCTAssertGreaterThan(titleFrame.width, 0, context)
                        let frameGap: CGFloat
                        let titleGap: CGFloat
                        if direction == .leftToRight {
                            frameGap = headerFrame.maxX - buttonFrame.maxX
                            titleGap = headerFrame.maxX - titleFrame.maxX
                        } else {
                            frameGap = buttonFrame.minX - headerFrame.minX
                            titleGap = titleFrame.minX - headerFrame.minX
                        }
                        XCTAssertEqual(frameGap, 0, accuracy: 1, context)
                        XCTAssertGreaterThanOrEqual(titleGap, -1, context)
                        XCTAssertLessThanOrEqual(titleGap, 4, context)
                        print("CLOSE_LAYOUT \(context), buttonWidth=\(buttonFrame.width), hitHeight=\(buttonFrame.height), intrinsicWidth=\(close.intrinsicContentSize.width), titleGap=\(titleGap), font=\(title.font.pointSize)")

                        form.willMove(toParent: nil)
                        form.view.removeFromSuperview()
                        form.removeFromParent()
                    }
                }
            }
        }
    }

    private func findClose(in view: UIView) -> UIButton? {
        if view.accessibilityIdentifier == "feedback.close" { return view as? UIButton }
        return view.subviews.lazy.compactMap { self.findClose(in: $0) }.first
    }
}
