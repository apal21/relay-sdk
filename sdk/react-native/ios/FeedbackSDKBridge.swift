import Foundation
import UIKit

/// Objective-C++ only adapts Codegen; all presentation/capture stays in the native core.
@MainActor
@objc(FeedbackSDKBridge)
public final class FeedbackSDKBridge: NSObject {
    @objc public var onSubmitRequested: ((NSDictionary) -> Void)?
    @objc public var onSubmitCancelled: ((NSDictionary) -> Void)?
    private static weak var active: FeedbackSDKBridge?
    private var client: FeedbackClient?
    private var pending: [String: CheckedContinuation<Void, Error>] = [:]
    private var directory: URL?
    private var invalidated = false

    private struct Configuration: Decodable {
        var appId: String?; var appVersion: String?; var appBuild: String?
        var context: [String: JSONValue]?
        var screenshotEnabled: Bool?; var shakeEnabled: Bool?
    }
    private struct OpenOptions: Decodable {
        var context: [String: JSONValue]?
        var screenshotEnabled: Bool?
    }

    @objc(initialize:resolve:reject:)
    public func initialize(_ json: String, resolve: @escaping (Any?) -> Void,
                           reject: @escaping (String, String, NSError?) -> Void) {
        do {
            guard !invalidated else { throw error("Feedback module was invalidated.") }
            guard client == nil else { throw error("Feedback is already initialized.") }
            let options = try JSONDecoder().decode(Configuration.self, from: Data(json.utf8))
            let configuration = FeedbackConfiguration(appID: options.appId, appVersion: options.appVersion,
                appBuild: options.appBuild, screenshotEnabled: options.screenshotEnabled ?? true,
                shakeEnabled: options.shakeEnabled ?? false, sdkPlatform: .reactNative)
            let client = FeedbackClient(configuration: configuration) { [weak self] report in
                guard let self else { throw CancellationError() }
                try await self.requestSubmission(report)
            }
            try client.setContext(options.context ?? [:])
            client.didClose = { [weak self] in self?.cancelAll(); self?.cleanFiles() }
            self.client = client
            Self.active = self
            resolve(nil)
        } catch { reject("E_CONFIG", error.localizedDescription, error as NSError) }
    }

    @objc(open:resolve:reject:)
    public func open(_ json: String, resolve: @escaping (Any?) -> Void,
                     reject: @escaping (String, String, NSError?) -> Void) {
        do {
            let client = try requireClient()
            let options = try JSONDecoder().decode(OpenOptions.self, from: Data(json.utf8))
            guard let presenter = Self.hostWindow()?.rootViewController else { throw error("A single foreground app window is required. Multiple active windows are unsupported for programmatic opening.") }
            switch client.open(from: presenter, options: .init(context: options.context, screenshotEnabled: options.screenshotEnabled)) {
            case .presented: resolve("presented")
            case .alreadyOpen: resolve("alreadyOpen")
            case .destroyed: throw error("Feedback has been shut down.")
            case .unavailable(let message): throw error(message)
            }
        } catch { reject("E_PRESENT", error.localizedDescription, error as NSError) }
    }

    @objc(close:reject:)
    public func close(_ resolve: @escaping (Any?) -> Void, reject: @escaping (String, String, NSError?) -> Void) {
        client?.close(); cancelAll(); cleanFiles(); resolve(nil)
    }
    @objc(replaceContext:resolve:reject:)
    public func replaceContext(_ json: String, resolve: @escaping (Any?) -> Void,
                               reject: @escaping (String, String, NSError?) -> Void) {
        do {
            let context = try JSONDecoder().decode([String: JSONValue].self, from: Data(json.utf8))
            try requireClient().setContext(context); resolve(nil)
        } catch { reject("E_CONTEXT", error.localizedDescription, error as NSError) }
    }
    @objc(clearContext:reject:)
    public func clearContext(_ resolve: @escaping (Any?) -> Void, reject: @escaping (String, String, NSError?) -> Void) {
        client?.clearContext(); resolve(nil)
    }
    @objc(setScreenshotEnabled:resolve:reject:)
    public func setScreenshotEnabled(_ enabled: Bool, resolve: @escaping (Any?) -> Void,
                                     reject: @escaping (String, String, NSError?) -> Void) {
        client?.setScreenshotEnabled(enabled); resolve(nil)
    }
    @objc(setShakeEnabled:resolve:reject:)
    public func setShakeEnabled(_ enabled: Bool, resolve: @escaping (Any?) -> Void,
                                reject: @escaping (String, String, NSError?) -> Void) {
        client?.setShakeEnabled(enabled); resolve(nil)
    }
    @objc(shutdown:reject:)
    public func shutdown(_ resolve: @escaping (Any?) -> Void, reject: @escaping (String, String, NSError?) -> Void) {
        reset(); resolve(nil)
    }
    @objc(completeSubmit:success:errorMessage:resolve:reject:)
    public func completeSubmit(_ attemptID: String, success: Bool, errorMessage: String,
                               resolve: @escaping (Any?) -> Void, reject: @escaping (String, String, NSError?) -> Void) {
        if let continuation = pending.removeValue(forKey: attemptID) {
            if success { continuation.resume() }
            else if errorMessage == FeedbackDeliveryError.screenshotTooLarge.localizedDescription {
                continuation.resume(throwing: FeedbackDeliveryError.screenshotTooLarge)
            } else { continuation.resume(throwing: error("Unable to submit feedback. Please try again.")) }
        }
        resolve(nil)
    }

    @objc public func invalidate() {
        invalidated = true
        reset()
        onSubmitRequested = nil; onSubmitCancelled = nil
    }

    private func reset() {
        client?.destroy(); client = nil
        cancelAll(); cleanFiles()
        if Self.active === self { Self.active = nil }
    }

    private func requestSubmission(_ report: FeedbackReport) async throws {
        let attemptID = UUID().uuidString
        let json = String(decoding: try report.metadataJSONData(), as: UTF8.self)
        var image: URL?
        defer { if let image { try? FileManager.default.removeItem(at: image) } }
        if let screenshot = report.screenshot {
            let folder = try temporaryDirectory()
            let url = folder.appendingPathComponent(attemptID).appendingPathExtension("png")
            image = url
            try screenshot.data.write(to: url, options: [.atomic, .completeFileProtection])
        }
        try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                guard !Task.isCancelled, let emit = onSubmitRequested else {
                    continuation.resume(throwing: CancellationError()); return
                }
                pending[attemptID] = continuation
                emit(["attemptId": attemptID, "reportJson": json, "screenshotUri": image?.absoluteString ?? ""])
            }
        }, onCancel: { [weak self] in
            Task { @MainActor in self?.cancel(attemptID) }
        })
    }

    private func cancel(_ attemptID: String) {
        guard let continuation = pending.removeValue(forKey: attemptID) else { return }
        continuation.resume(throwing: CancellationError())
        onSubmitCancelled?(["attemptId": attemptID])
    }
    private func cancelAll() { for id in Array(pending.keys) { cancel(id) } }
    private func cleanFiles() {
        if let directory { try? FileManager.default.removeItem(at: directory) }
        directory = nil
    }
    private func temporaryDirectory() throws -> URL {
        if let directory { return directory }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("feedback-rn-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        directory = url; return url
    }
    private func requireClient() throws -> FeedbackClient {
        guard !invalidated else { throw error("Feedback module was invalidated.") }
        guard let client else { throw error("Feedback is not initialized.") }
        return client
    }
    private func error(_ message: String) -> NSError { NSError(domain: "FeedbackSDK", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
    private static func hostWindow() -> UIWindow? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive }
            .flatMap(\.windows).filter(\.isKeyWindow)
        return windows.count == 1 ? windows[0] : nil
    }
    fileprivate static func handleShake(in window: UIWindow) { active?.client?.handleShake(in: window) }
}

/// Install explicitly as the host window; there is no responder swizzling.
@MainActor
@objc(FeedbackSDKWindow)
public final class FeedbackSDKWindow: UIWindow {
    @objc public static func forwardShake(in window: UIWindow) { FeedbackSDKBridge.handleShake(in: window) }
    public override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        super.motionEnded(motion, with: event)
        if motion == .motionShake { Self.forwardShake(in: self) }
    }
}
