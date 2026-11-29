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
    private let remoteConfiguration: FeedbackDeliveryConfiguration?
    private var runtime: FeedbackRuntimeConfiguration?
    private var configurationTask: Task<Void, Error>?
    private var shakeAllowed = true
    private var invocation: TriggerInvocation?
    var didClose: (() -> Void)?

    public init(configuration: FeedbackConfiguration = .init(), remoteConfiguration: FeedbackDeliveryConfiguration? = nil,
                onSubmit: @escaping SubmissionHandler) {
        self.configuration = configuration
        self.remoteConfiguration = remoteConfiguration
        self.onSubmit = onSubmit
        if remoteConfiguration != nil {
            Task { [weak self] in try? await self?.refreshConfiguration() }
        }
    }

    /// Choose built-in HTTP delivery instead of supplying a custom submission callback.
    public convenience init(configuration: FeedbackConfiguration = .init(), delivery: FeedbackDeliveryConfiguration) {
        let sender = FeedbackDelivery(configuration: delivery)
        self.init(configuration: configuration, remoteConfiguration: delivery) { report in try await sender.submit(report) }
    }

    public var isOpen: Bool { draft != nil }
    public var isDestroyed: Bool { destroyed }

    /// Initialization loads automatically. Await this to observe failures or reload settings.
    public func refreshConfiguration() async throws {
        guard !destroyed else { throw CancellationError() }
        guard let source = remoteConfiguration else { return }
        if let pending = configurationTask { return try await pending.value }
        let task = Task { [weak self] in
            let settings = try await FeedbackDelivery(configuration: source).loadConfiguration()
            try Task.checkCancellation()
            guard let self, !self.destroyed else { throw CancellationError() }
            let previouslyLoaded = self.runtime != nil
            let changedType = previouslyLoaded && self.runtime?.type != settings.type
            self.runtime = settings
            if changedType || (!settings.enabled && previouslyLoaded) { self.close() }
            else if !settings.screenshotEnabled { self.removeScreenshot() }
            try Task.checkCancellation()
        }
        configurationTask = task
        defer { configurationTask = nil }
        try await task.value
    }

    private var screenshotEnabled: Bool {
        configuration.screenshotEnabled && (remoteConfiguration == nil || runtime?.screenshotEnabled == true)
    }

    private func removeScreenshot() {
        invocation?.captureAllowed = false
        draft?.captureAllowed = false; draft?.screenshot = nil; controller?.releaseScreenshot()
    }

    /// Context is copied by value and validated before installation. This replaces, rather than merges.
    public func setContext(_ context: [String: JSONValue]) throws {
        guard !destroyed else { return }
        _ = try JSONEncoder().encode(context)
        self.context = context
    }
    public func clearContext() { context = [:] }
    public func setScreenshotEnabled(_ enabled: Bool) {
        configuration.screenshotEnabled = enabled
        if !enabled { removeScreenshot() }
    }
    public func setShakeEnabled(_ enabled: Bool) {
        if remoteConfiguration == nil { configuration.shakeEnabled = enabled }
        else { shakeAllowed = enabled }
    }

    @discardableResult
    public func open(from presenter: UIViewController, options: FeedbackOpenOptions = .init()) -> FeedbackOpenResult {
        presentForm(from: presenter, options: options)
    }

    private func presentForm(from presenter: UIViewController, options: FeedbackOpenOptions, data: FeedbackPayload? = nil,
                             reportID: String? = nil, date: Date = Date(), device: [String: JSONValue]? = nil) -> FeedbackOpenResult {
        guard !destroyed else { return .destroyed }
        guard invocation == nil else { return .unavailable("A trigger invocation is already in progress.") }
        if remoteConfiguration != nil {
            guard let runtime else { return .unavailable("Feedback configuration is not loaded. Await refreshConfiguration() and try again.") }
            guard runtime.enabled else { return .unavailable("Feedback is disabled by the service.") }
            guard runtime.type == .form else { return .unavailable("Use invoke(data) for an event trigger.") }
        }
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
        let id = reportID ?? UUID().uuidString
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let app = FeedbackApp(id: configuration.appID ?? Bundle.main.bundleIdentifier ?? "unknown",
                              version: configuration.appVersion ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                              build: configuration.appBuild ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
        draft = FeedbackDraft(id: id, invokedAt: formatter.string(from: date), trigger: options.trigger,
                              app: app, sdk: .init(platform: configuration.sdkPlatform),
                              device: [:], context: snapshotContext)
        draft?.data = data
        let snapshot = device ?? Diagnostics.snapshot(window: window, hostView: visible.viewIfLoaded)
        if draft?.id == id { draft?.device = snapshot }
        var screenshot: FeedbackScreenshot?
        if draft?.id == id, draft?.captureAllowed == true,
           screenshotEnabled && options.screenshotEnabled != false {
            screenshot = ScreenshotCapture.capture(window: window, deadline: date.addingTimeInterval(5))
        }
        guard draft?.id == id else {
            return destroyed ? .destroyed : .unavailable("Feedback opening was canceled.")
        }
        if screenshotEnabled, draft?.captureAllowed == true { draft?.screenshot = screenshot }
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

    public func invoke(_ value: Any? = nil, from presenter: UIViewController? = nil,
                       options: FeedbackInvocationOptions = .init()) async throws -> FeedbackInvocationResult {
        try await performInvocation(from: presenter, options: options) { FeedbackPayload.snapshot(value) }
    }

    /// The bridge supplies an already-normalized payload so images and live objects never cross it.
    public func invoke(payload: FeedbackPayload, from presenter: UIViewController? = nil,
                       options: FeedbackInvocationOptions = .init()) async throws -> FeedbackInvocationResult {
        try await performInvocation(from: presenter, options: options) { payload }
    }

    private func performInvocation(from presenter: UIViewController?, options: FeedbackInvocationOptions,
                                   makePayload: () -> FeedbackPayload) async throws -> FeedbackInvocationResult {
        try Task.checkCancellation()
        guard !destroyed else { throw CancellationError() }
        guard invocation == nil else { throw invocationError("A trigger invocation is already in progress.") }
        if draft != nil { return .init(status: .alreadyOpen, reportID: nil) }
        // Error formatting and diagnostics can reenter the client.
        let operation = TriggerInvocation(captureAllowed: configuration.screenshotEnabled && options.screenshotEnabled != false)
        invocation = operation
        defer { if invocation === operation { invocation = nil } }
        let payload = makePayload()
        guard try JSONEncoder().encode(payload).count <= 32 * 1024 else { throw invocationError("Normalized payload exceeds 32 KiB.") }
        let reportID = options.reportID ?? UUID().uuidString
        guard UUID(uuidString: reportID) != nil else { throw invocationError("reportId must be a UUID.") }
        let snapshotContext = options.context ?? context
        _ = try JSONEncoder().encode(snapshotContext)
        let date = Date()
        var device = Diagnostics.snapshot(window: presenter?.viewIfLoaded?.window, hostView: presenter?.viewIfLoaded)
        let task = Task { [weak self, weak presenter] () throws -> FeedbackInvocationResult in
            guard let self else { throw CancellationError() }
            if self.remoteConfiguration != nil, self.runtime == nil { try await self.refreshConfiguration() }
            try Task.checkCancellation()
            guard !self.destroyed, self.invocation === operation else { throw CancellationError() }
            guard self.runtime?.enabled != false else { throw self.invocationError("The trigger is disabled by the service.") }
            if self.runtime?.type != .event {
                self.invocation = nil
                guard let presenter else { throw self.invocationError("A foreground presenter is required for form triggers.") }
                let result = self.presentForm(from: presenter, options: .init(context: snapshotContext, screenshotEnabled: operation.captureAllowed && options.screenshotEnabled != false),
                                              data: payload, reportID: reportID, date: date, device: device)
                switch result {
                case .presented: return .init(status: .presented, reportID: nil)
                case .alreadyOpen: return .init(status: .alreadyOpen, reportID: nil)
                case .destroyed: throw CancellationError()
                case .unavailable(let message): throw self.invocationError(message)
                }
            }
            do {
                operation.captureAllowed = operation.captureAllowed && self.screenshotEnabled && options.screenshotEnabled != false
                var screenshot: FeedbackScreenshot?
                if operation.captureAllowed, !self.dismissing, let presenter,
                   !(Self.visiblePresenter(from: presenter) is FeedbackViewController), let window = presenter.viewIfLoaded?.window,
                   window.windowScene?.activationState == .foregroundActive, !window.isHidden {
                    screenshot = ScreenshotCapture.capture(window: window, deadline: Date().addingTimeInterval(5))
                }
                if let network = await Diagnostics.networkSnapshot() { device.merge(network) { _, snapshot in snapshot } }
                try Task.checkCancellation()
                guard self.invocation === operation, !self.destroyed, let handler = self.onSubmit else { throw CancellationError() }
                let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                let app = FeedbackApp(id: self.configuration.appID ?? Bundle.main.bundleIdentifier ?? "unknown",
                    version: self.configuration.appVersion ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                    build: self.configuration.appBuild ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
                let report = FeedbackReport(id: reportID, invokedAt: formatter.string(from: date), trigger: .code, message: "", app: app,
                    sdk: .init(platform: self.configuration.sdkPlatform), device: device, context: snapshotContext,
                    screenshot: operation.captureAllowed ? screenshot : nil, type: .event, data: payload)
                try await handler(report)
                try Task.checkCancellation()
                guard self.invocation === operation, !self.destroyed else { throw CancellationError() }
                return .init(status: .submitted, reportID: reportID)
            } catch {
                if Task.isCancelled { throw CancellationError() }
                throw FeedbackInvocationError(reportID: reportID)
            }
        }
        operation.task = task
        return try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
    }

    private func invocationError(_ message: String) -> NSError {
        NSError(domain: "FeedbackSDK", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    /// Close always remains available, including while the host callback is suspended.
    public func close() {
        invocation?.task?.cancel(); invocation = nil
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
        configurationTask?.cancel(); configurationTask = nil
        close()
        onSubmit = nil
        context = [:]
        lastShake = nil
        didClose = nil
    }

    /// Call this from your host's UIKit motionEnded hook. It never replaces a window or responder.
    public func handleShake(in window: UIWindow) {
        let enabled = remoteConfiguration == nil ? configuration.shakeEnabled : runtime?.type == .form && runtime?.enabled == true && runtime?.shakeEnabled == true && shakeAllowed
        guard !destroyed, enabled, draft == nil, invocation == nil,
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
    var data: FeedbackPayload?

    func report(message: String) -> FeedbackReport {
        .init(id: id, invokedAt: invokedAt, trigger: trigger, message: message, app: app, sdk: sdk,
              device: device, context: context, screenshot: screenshot, data: data)
    }
}

@MainActor
private final class TriggerInvocation {
    // Disabling capture is permanent for this invocation, including while settings load.
    var captureAllowed: Bool
    var task: Task<FeedbackInvocationResult, Error>?

    init(captureAllowed: Bool) { self.captureAllowed = captureAllowed }
}
