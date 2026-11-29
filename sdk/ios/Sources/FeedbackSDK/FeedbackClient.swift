import UIKit

@MainActor
public final class FeedbackClient {
    public typealias SubmissionHandler = @MainActor (FeedbackReport) async throws -> Void
    private var configuration: FeedbackConfiguration
    private var context: [String: JSONValue] = [:]
    private var onSubmit: SubmissionHandler?
    private var draft: FeedbackDraft?
    private weak var controller: FeedbackViewController?
    private var diagnosticsTask: Task<[String: JSONValue]?, Never>?
    private var submissionTask: Task<Void, Never>?
    private var destroyed = false
    private var dismissing = false
    private var lastShake: Date?
    var didClose: (() -> Void)?

    public init(configuration: FeedbackConfiguration = .init(), onSubmit: @escaping SubmissionHandler) {
        self.configuration = configuration
        self.onSubmit = onSubmit
    }

    /// Choose built-in HTTP delivery instead of supplying a custom submission callback.
    public convenience init(configuration: FeedbackConfiguration = .init(), delivery: FeedbackDeliveryConfiguration) {
        let sender = FeedbackDelivery(configuration: delivery)
        self.init(configuration: configuration) { report in try await sender.submit(report) }
    }

    public var isOpen: Bool { draft != nil }
    public var isDestroyed: Bool { destroyed }

    /// Context is copied by value and validated before installation. This replaces, rather than merges.
    public func setContext(_ context: [String: JSONValue]) throws {
        guard !destroyed else { return }
        _ = try JSONEncoder().encode(context)
        self.context = context
    }
    public func clearContext() { context = [:] }
    public func setScreenshotEnabled(_ enabled: Bool) {
        configuration.screenshotEnabled = enabled
        if !enabled { draft?.captureAllowed = false; draft?.screenshot = nil; controller?.releaseScreenshot() }
    }
    public func setShakeEnabled(_ enabled: Bool) { configuration.shakeEnabled = enabled }

    @discardableResult
    public func open(from presenter: UIViewController, options: FeedbackOpenOptions = .init()) -> FeedbackOpenResult {
        guard !destroyed else { return .destroyed }
        guard draft == nil else { return .alreadyOpen }
        guard !dismissing else { return .unavailable("Feedback is still dismissing. Try after the transition completes.") }
        guard let window = presenter.viewIfLoaded?.window,
              !window.isHidden, window.alpha > 0,
              let scene = window.windowScene, scene.activationState == .foregroundActive,
              !presenter.isBeingDismissed, !presenter.isBeingPresented else {
            return .unavailable("A visible presenter in a foreground window is required.")
        }
        let visible = Self.visiblePresenter(from: presenter)
        guard visible.viewIfLoaded?.window === window, !visible.isBeingDismissed,
              !visible.isBeingPresented, visible.presentedViewController == nil,
              visible.transitionCoordinator == nil else {
            return .unavailable("The host is transitioning. Try after the transition completes.")
        }
        let snapshotContext = options.context ?? context
        guard (try? JSONEncoder().encode(snapshotContext)) != nil else {
            return .unavailable("Context must contain finite JSON values.")
        }
        let id = UUID().uuidString
        let date = Date()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let app = FeedbackApp(id: configuration.appID ?? Bundle.main.bundleIdentifier ?? "unknown",
                              version: configuration.appVersion ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                              build: configuration.appBuild ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
        draft = FeedbackDraft(id: id, invokedAt: formatter.string(from: date), trigger: options.trigger,
                              app: app, sdk: .init(platform: configuration.sdkPlatform),
                              device: [:], context: snapshotContext)
        let device = Diagnostics.snapshot(window: window, hostView: visible.viewIfLoaded)
        if draft?.id == id { draft?.device = device }
        var screenshot: FeedbackScreenshot?
        if draft?.id == id, draft?.captureAllowed == true,
           configuration.screenshotEnabled && options.screenshotEnabled != false {
            screenshot = ScreenshotCapture.capture(window: window, deadline: date.addingTimeInterval(5))
        }
        guard draft?.id == id else {
            return destroyed ? .destroyed : .unavailable("Feedback opening was canceled.")
        }
        if configuration.screenshotEnabled, draft?.captureAllowed == true { draft?.screenshot = screenshot }
        diagnosticsTask = Task { await Diagnostics.networkSnapshot() }
        let form = FeedbackViewController(screenshot: draft?.screenshot)
        form.onClose = { [weak self] in self?.close() }
        form.onRemoveScreenshot = { [weak self] in self?.draft?.screenshot = nil }
        form.onSubmit = { [weak self] message in self?.submit(message: message) }
        form.onDismiss = { [weak self] in self?.finishDismissal(draftID: id) }
        form.modalPresentationStyle = .pageSheet
        if let sheet = form.sheetPresentationController { sheet.detents = [.large()]; sheet.prefersGrabberVisible = true }
        controller = form
        visible.present(form, animated: true)
        guard form.presentingViewController != nil else {
            clearDraft()
            return .unavailable("The host could not present feedback.")
        }
        form.presentationController?.delegate = form
        return .presented
    }

    /// Close always remains available, including while the host callback is suspended.
    public func close() {
        guard draft != nil else { return }
        let form = controller
        clearDraft()
        if let form, form.presentingViewController != nil {
            dismissing = true
            form.dismiss(animated: true) { [weak self] in self?.dismissing = false }
        }
        didClose?()
    }

    public func destroy() {
        destroyed = true
        close()
        onSubmit = nil
        context = [:]
        lastShake = nil
        didClose = nil
    }

    /// Call this from your host's UIKit motionEnded hook. It never replaces a window or responder.
    public func handleShake(in window: UIWindow) {
        guard !destroyed, configuration.shakeEnabled, draft == nil,
              window.windowScene?.activationState == .foregroundActive,
              let presenter = window.rootViewController else { return }
        let now = Date()
        guard lastShake.map({ now < $0 || now.timeIntervalSince($0) >= 2 }) ?? true else { return }
        lastShake = now
        _ = open(from: Self.visiblePresenter(from: presenter), options: .init(trigger: .shake))
    }

    private func submit(message: String) {
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let draftID = draft?.id, submissionTask == nil else { return }
        let networkTask = diagnosticsTask
        submissionTask = Task { [weak self] in
            guard let self else { return }
            let network = await networkTask?.value
            guard !Task.isCancelled, self.draft?.id == draftID else { return }
            if let network { self.draft?.device.merge(network) { _, snapshot in snapshot } }
            guard let current = self.draft else { return }
            guard let handler = self.onSubmit else { return }
            let report = current.report(message: trimmed)
            do {
                try Task.checkCancellation()
                try await handler(report)
                guard !Task.isCancelled, self.draft?.id == draftID else { return }
                self.submissionTask = nil
                self.close()
            } catch {
                guard !Task.isCancelled, self.draft?.id == draftID else { return }
                self.submissionTask = nil
                let message: String
                if let deliveryError = error as? FeedbackDeliveryError, case .screenshotTooLarge = deliveryError {
                    message = deliveryError.localizedDescription
                } else { message = "Couldn’t submit feedback. Please try again." }
                self.controller?.setSubmitting(false, error: message)
            }
        }
        controller?.setSubmitting(true)
    }

    private func finishDismissal(draftID: String) {
        guard draft?.id == draftID else { return }
        clearDraft()
        didClose?()
    }

    private func clearDraft() {
        submissionTask?.cancel(); submissionTask = nil
        diagnosticsTask?.cancel(); diagnosticsTask = nil
        controller?.releaseScreenshot()
        controller = nil
        draft = nil
    }

    static func visiblePresenter(from root: UIViewController) -> UIViewController {
        if let presented = root.presentedViewController, !presented.isBeingDismissed {
            return visiblePresenter(from: presented)
        }
        if let navigation = root as? UINavigationController, let visible = navigation.visibleViewController {
            return visiblePresenter(from: visible)
        }
        if let tabs = root as? UITabBarController, let selected = tabs.selectedViewController {
            return visiblePresenter(from: selected)
        }
        return root
    }
}

struct FeedbackDraft {
    let id: String
    let invokedAt: String
    let trigger: FeedbackTrigger
    var captureAllowed = true
    let app: FeedbackApp
    let sdk: FeedbackSDKInfo
    var device: [String: JSONValue]
    let context: [String: JSONValue]
    var screenshot: FeedbackScreenshot?

    func report(message: String) -> FeedbackReport {
        .init(id: id, invokedAt: invokedAt, trigger: trigger, message: message, app: app, sdk: sdk,
              device: device, context: context, screenshot: screenshot)
    }
}
