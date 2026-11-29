import XCTest
import UIKit
import SwiftUI
@testable import FeedbackSDK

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

    func testTextOnlyMakesOneAuthenticatedEventRequest() async throws {
        var requests = 0
        DeliveryURLProtocol.handler = { request, transport in
            requests += 1
            XCTAssertEqual(request.url?.absoluteString, "https://feedback.example/prefix/v1/sdk/projects/project%2Fpart/forms/form/events")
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
                XCTAssertTrue(request.url!.path.hasSuffix("/events"))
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
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "ftp://example.com")!, projectID: "p", formID: "f", publishableKey: "key"))
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "https://example.com?key=bad")!, projectID: "p", formID: "f", publishableKey: "key"))
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "https://example.com")!, projectID: "p", formID: "f", publishableKey: "bad\r\nheader"))
        XCTAssertThrowsError(try FeedbackDeliveryConfiguration(baseURL: URL(string: "https://example.com")!, projectID: "p", formID: "f", publishableKey: "key", requestTimeout: .infinity))
    }

    private func configuration() throws -> FeedbackDeliveryConfiguration {
        try .init(baseURL: URL(string: "https://feedback.example/prefix/")!, projectID: "project/part", formID: "form", publishableKey: "pk_test")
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
