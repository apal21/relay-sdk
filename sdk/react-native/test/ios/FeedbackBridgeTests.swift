import XCTest
import UIKit
@testable import FeedbackSDK

@MainActor
final class FeedbackBridgeTests: XCTestCase {
    private var bridge: FeedbackSDKBridge!
    private var window: UIWindow!
    private weak var previousWindow: UIWindow?
    private var requests: [NSDictionary] = []
    private var cancellations: [String] = []

    override func setUp() async throws {
        bridge = FeedbackSDKBridge()
        bridge.onSubmitRequested = { [weak self] in self?.requests.append($0) }
        bridge.onSubmitCancelled = { [weak self] in
            if let id = $0["attemptId"] as? String { self?.cancellations.append(id) }
        }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive })
        previousWindow = scene.windows.first { $0.isKeyWindow }
        window = UIWindow(windowScene: scene)
        window.frame = scene.coordinateSpace.bounds
        let root = UIViewController()
        root.view.backgroundColor = .systemGreen
        window.rootViewController = root
        window.makeKeyAndVisible()
        try await Task.sleep(nanoseconds: 100_000_000)
    }

    override func tearDown() async throws {
        bridge.invalidate()
        let closed = await waitUntil { self.window.rootViewController?.presentedViewController == nil }
        XCTAssertTrue(closed)
        window.isHidden = true
        previousWindow?.makeKeyAndVisible()
        bridge = nil; window = nil
        requests = []; cancellations = []
    }

    func testShutdownCanRestartButTerminalInvalidationCannot() {
        XCTAssertNil(initializeError())
        bridge.shutdown({ _ in }, reject: { _, message, _ in XCTFail(message) })
        XCTAssertNil(initializeError())
        bridge.invalidate()
        XCTAssertTrue(initializeError()?.contains("invalidated") == true)
    }

    func testCloseBeforeInvocationTaskRunsPreventsLatePresentation() async throws {
        XCTAssertNil(initializeError())
        var settled = false
        bridge.invoke("{\"data\":{\"type\":\"string\",\"value\":\"attached\",\"truncated\":false}}", resolve: { _ in
            settled = true
        }, reject: { _, _, _ in settled = true })
        bridge.close({ _ in }, reject: { _, message, _ in XCTFail(message) })
        let completed = await waitUntil { settled }
        XCTAssertTrue(completed)
        XCTAssertNil(window.rootViewController?.presentedViewController)
    }

    func testInvokeReturnsPresentationAndAttachesNormalizedData() async throws {
        XCTAssertNil(initializeError())
        var result: String?
        bridge.invoke("{\"data\":{\"type\":\"string\",\"value\":\"attached\",\"truncated\":false},\"screenshotEnabled\":false}", resolve: {
            result = $0 as? String
        }, reject: { _, message, _ in XCTFail(message) })
        let completed = await waitUntil { result != nil }
        XCTAssertTrue(completed)
        let status = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try XCTUnwrap(result).utf8)) as? [String: Any])
        XCTAssertEqual(status["status"] as? String, "presented")
        try await submitForm()
        let json = try XCTUnwrap(requests.first?["reportJson"] as? String)
        let report = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(report["type"] as? String, "form")
        XCTAssertEqual((report["data"] as? [String: Any])?["value"] as? String, "attached")
    }

    func testRejectedAttemptDeletesItsPngWhileTheDraftRemainsAndRetryUsesANewFile() async throws {
        XCTAssertNil(initializeError())
        try await openAndSubmit()
        let first = try XCTUnwrap(requests.first)
        let firstID = try XCTUnwrap(first["attemptId"] as? String)
        let firstURL = try XCTUnwrap(URL(string: try XCTUnwrap(first["screenshotUri"] as? String)))
        XCTAssertTrue(FileManager.default.fileExists(atPath: firstURL.path))
        let json = try XCTUnwrap(first["reportJson"] as? String)
        let metadata = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        let screenshot = try XCTUnwrap(metadata["screenshot"] as? [String: Any])
        XCTAssertEqual(screenshot["byteSize"] as? Int, try Data(contentsOf: firstURL).count)
        let diagnostics = try XCTUnwrap(metadata["device"] as? NSDictionary)
        let insets = try XCTUnwrap(diagnostics["safeAreaInsets"] as? [String: NSNumber])
        XCTAssertEqual(Set(insets.keys), ["top", "right", "bottom", "left"])
        XCTAssertTrue(insets.values.allSatisfy { $0.doubleValue.isFinite && $0.doubleValue >= 0 })
        XCTAssertGreaterThan(try XCTUnwrap(diagnostics["memoryTotalBytes"] as? NSNumber).int64Value, 0)
        XCTAssertGreaterThan(try XCTUnwrap(diagnostics["processorCount"] as? NSNumber).intValue, 0)
        XCTAssertTrue(["light", "dark"].contains(try XCTUnwrap(diagnostics["appearance"] as? String)))
        let sizeError = "Screenshot exceeds 8 MiB. Remove it and try again."
        bridge.completeSubmit(firstID, success: false, errorMessage: sizeError, resolve: { _ in }, reject: { _, message, _ in XCTFail(message) })
        let removed = await waitUntil { !FileManager.default.fileExists(atPath: firstURL.path) }
        XCTAssertTrue(removed, "Rejected feedback must not retain its private PNG until the draft closes")
        XCTAssertNotNil(window.rootViewController?.presentedViewController)
        let controller = try XCTUnwrap(window.rootViewController?.presentedViewController)
        let button = try XCTUnwrap(descendants(controller.view, UIButton.self).first { $0.accessibilityIdentifier == "feedback.submit" })
        let retryReady = await waitUntil { button.isEnabled }
        XCTAssertTrue(retryReady)
        XCTAssertTrue(descendants(controller.view, UILabel.self).contains { $0.text == sizeError })
        // A layout change while feedback is open must not resample the opening diagnostics.
        window.rootViewController?.additionalSafeAreaInsets = UIEdgeInsets(top: 25, left: 4, bottom: 9, right: 4)
        window.layoutIfNeeded()
        button.sendActions(for: .touchUpInside)
        let retried = await waitUntil { self.requests.count == 2 }
        XCTAssertTrue(retried)
        guard requests.count == 2 else { return }
        let second = requests[1]
        let secondID = try XCTUnwrap(second["attemptId"] as? String)
        let secondURL = try XCTUnwrap(URL(string: try XCTUnwrap(second["screenshotUri"] as? String)))
        XCTAssertNotEqual(firstID, secondID)
        XCTAssertNotEqual(firstURL, secondURL)
        XCTAssertEqual(try reportID(first), try reportID(second))
        let secondJSON = try XCTUnwrap(second["reportJson"] as? String)
        let secondMetadata = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(secondJSON.utf8)) as? [String: Any])
        XCTAssertEqual(try XCTUnwrap(secondMetadata["device"] as? NSDictionary), diagnostics)
        bridge.completeSubmit(secondID, success: true, errorMessage: "", resolve: { _ in }, reject: { _, message, _ in XCTFail(message) })
        let settled = await waitUntil { !FileManager.default.fileExists(atPath: secondURL.path) }
        XCTAssertTrue(settled)
    }

    func testCloseCancelsThePendingAttemptAndDeletesItsFile() async throws {
        XCTAssertNil(initializeError())
        try await openAndSubmit()
        let event = try XCTUnwrap(requests.first)
        let id = try XCTUnwrap(event["attemptId"] as? String)
        let url = try XCTUnwrap(URL(string: try XCTUnwrap(event["screenshotUri"] as? String)))
        bridge.close({ _ in }, reject: { _, message, _ in XCTFail(message) })
        let cancelled = await waitUntil { self.cancellations == [id] }
        XCTAssertTrue(cancelled)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        bridge.completeSubmit(id, success: true, errorMessage: "", resolve: { _ in }, reject: { _, message, _ in XCTFail(message) })
    }

    private func initializeError() -> String? {
        var failure: String?
        bridge.initialize("{}", resolve: { _ in }, reject: { _, message, _ in failure = message })
        return failure
    }

    private func openAndSubmit() async throws {
        // The fixture window must have reached a visible foreground layout before capture.
        window.layoutIfNeeded()
        var failure: String?
        bridge.open("{}", resolve: { _ in }, reject: { _, message, _ in failure = message })
        XCTAssertNil(failure)
        try await submitForm()
    }

    private func submitForm() async throws {
        let shown = await waitUntil { self.window.rootViewController?.presentedViewController != nil }
        XCTAssertTrue(shown)
        let controller = try XCTUnwrap(window.rootViewController?.presentedViewController)
        let editor = try XCTUnwrap(descendants(controller.view, UITextView.self).first)
        editor.text = "Bridge lifecycle regression"
        editor.delegate?.textViewDidChange?(editor)
        let button = try XCTUnwrap(descendants(controller.view, UIButton.self).first { $0.accessibilityIdentifier == "feedback.submit" })
        let ready = await waitUntil { button.isEnabled }
        XCTAssertTrue(ready)
        button.sendActions(for: .touchUpInside)
        let submitted = await waitUntil { !self.requests.isEmpty }
        XCTAssertTrue(submitted)
    }

    private func reportID(_ event: NSDictionary) throws -> String {
        let json = try XCTUnwrap(event["reportJson"] as? String)
        let value = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
        return try XCTUnwrap(value?["id"] as? String)
    }

    private func descendants<T: UIView>(_ view: UIView, _ type: T.Type) -> [T] {
        var result = (view as? T).map { [$0] } ?? []
        for child in view.subviews { result += descendants(child, type) }
        return result
    }

    private func waitUntil(_ predicate: () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(8)
        while !predicate() {
            if Date() >= deadline { return false }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
        return true
    }
}
