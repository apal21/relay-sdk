import UIKit
import FeedbackSDK

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Default", sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

@MainActor
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let controller = FeedbackTestViewController()
        // Explicit host integration: UIKit motion events are forwarded by this window.
        let window = FeedbackShakeWindow(windowScene: scene)
        window.feedbackClient = controller.feedback
        window.rootViewController = controller
        self.window = window
        window.makeKeyAndVisible()
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        (window?.rootViewController as? FeedbackTestViewController)?.shutdown()
        (window as? FeedbackShakeWindow)?.feedbackClient = nil
        window = nil
    }
}

@MainActor
final class FeedbackTestViewController: UIViewController {
    private enum Mode: String, CaseIterable {
        case success = "Success"
        case failFirst = "Fail first"
        case waitForClose = "Wait for Close"
    }

    private enum DemoError: Error { case firstAttempt }
    private struct PendingSubmission {
        let id: UUID
        let continuation: CheckedContinuation<Void, Error>
    }

    private let screenshotSwitch = UISwitch()
    private let shakeSwitch = UISwitch()
    private let modeControl = UISegmentedControl(items: Mode.allCases.map(\.rawValue))
    private let status = UILabel()
    private let reportView = UITextView()
    private var failedReportID: String?
    private var pending: PendingSubmission?

    lazy var feedback = FeedbackClient { [weak self] report in
        guard let self else { throw CancellationError() }
        try await self.submit(report)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40)
        ])

        let title = label("Feedback SDK · Swift", style: .title1)
        title.accessibilityTraits = .header
        stack.addArrangedSubview(title)
        stack.addArrangedSubview(label("Local submission only. No backend or upload.", style: .subheadline))
        screenshotSwitch.isOn = true
        screenshotSwitch.accessibilityIdentifier = "test.screenshot"
        shakeSwitch.accessibilityIdentifier = "test.shake"
        stack.addArrangedSubview(switchRow("Capture screenshot", control: screenshotSwitch))
        stack.addArrangedSubview(switchRow("Open on shake", control: shakeSwitch))
        screenshotSwitch.addTarget(self, action: #selector(settingsChanged), for: .valueChanged)
        shakeSwitch.addTarget(self, action: #selector(settingsChanged), for: .valueChanged)

        modeControl.selectedSegmentIndex = 0
        modeControl.accessibilityIdentifier = "test.mode"
        modeControl.addTarget(self, action: #selector(settingsChanged), for: .valueChanged)
        stack.addArrangedSubview(modeControl)
        stack.addArrangedSubview(label("Fail first rejects the first attempt of each report; Retry succeeds. Wait for Close stays pending until you close the form.", style: .footnote))

        let openButton = UIButton(type: .system)
        openButton.setTitle("Open feedback", for: .normal)
        openButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        openButton.titleLabel?.adjustsFontForContentSizeCategory = true
        openButton.accessibilityIdentifier = "test.open"
        openButton.addTarget(self, action: #selector(openFeedback), for: .touchUpInside)
        openButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        stack.addArrangedSubview(openButton)

        status.font = .preferredFont(forTextStyle: .body)
        status.adjustsFontForContentSizeCategory = true
        status.numberOfLines = 0
        status.text = "Ready"
        status.accessibilityIdentifier = "test.status"
        stack.addArrangedSubview(status)
        let reportTitle = label("Last submitted report", style: .headline)
        reportTitle.accessibilityTraits = .header
        stack.addArrangedSubview(reportTitle)
        reportView.isEditable = false
        reportView.font = .preferredFont(forTextStyle: .footnote)
        reportView.adjustsFontForContentSizeCategory = true
        reportView.backgroundColor = .secondarySystemBackground
        reportView.accessibilityLabel = "Last report JSON; screenshot bytes excluded"
        reportView.accessibilityIdentifier = "test.report"
        reportView.text = "Submit feedback to inspect its ID, context, diagnostics and screenshot descriptor. PNG bytes are never shown here."
        reportView.heightAnchor.constraint(equalToConstant: 320).isActive = true
        stack.addArrangedSubview(reportView)
        settingsChanged()
    }

    private func label(_ text: String, style: UIFont.TextStyle) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: style)
        label.adjustsFontForContentSizeCategory = true
        label.numberOfLines = 0
        return label
    }

    private func switchRow(_ text: String, control: UISwitch) -> UIStackView {
        control.accessibilityLabel = text
        let row = UIStackView(arrangedSubviews: [label(text, style: .body), control])
        row.alignment = .center
        row.spacing = 12
        return row
    }

    @objc private func settingsChanged() {
        feedback.setScreenshotEnabled(screenshotSwitch.isOn)
        feedback.setShakeEnabled(shakeSwitch.isOn)
        try? feedback.setContext([
            "testApp": .string("swift-uikit"),
            "submissionMode": .string(Mode.allCases[modeControl.selectedSegmentIndex].rawValue)
        ])
    }

    @objc private func openFeedback() {
        switch feedback.open(from: self) {
        case .presented: status.text = "Feedback opened"
        case .alreadyOpen: status.text = "Feedback is already open"
        case .destroyed: status.text = "Client has shut down"
        case .unavailable(let reason): status.text = reason
        }
    }

    private func submit(_ report: FeedbackReport) async throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        reportView.text = String(decoding: try encoder.encode(report), as: UTF8.self)
        reportView.setContentOffset(.zero, animated: false)
        let mode: Mode
        if case .string(let value) = report.context["submissionMode"], let snapshot = Mode(rawValue: value) {
            mode = snapshot
        } else { mode = .success }

        switch mode {
        case .success:
            status.text = "Accepted locally: \(report.id)"
        case .failFirst:
            if failedReportID != report.id {
                failedReportID = report.id
                status.text = "First attempt rejected. Retry keeps report ID \(report.id)."
                throw DemoError.firstAttempt
            }
            status.text = "Retry accepted with the same ID: \(report.id)"
        case .waitForClose:
            status.text = "Submission pending. Close the feedback form to cancel."
            let id = UUID()
            do {
                try await withTaskCancellationHandler {
                    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                        if Task.isCancelled { continuation.resume(throwing: CancellationError()) }
                        else { pending = PendingSubmission(id: id, continuation: continuation) }
                    }
                } onCancel: {
                    Task { @MainActor [weak self] in self?.cancelWaiting(id) }
                }
            } catch {
                status.text = "Pending submission canceled. Open feedback for a new draft."
                throw error
            }
        }
    }

    private func cancelWaiting(_ id: UUID) {
        guard let waiting = pending, waiting.id == id else { return }
        pending = nil
        waiting.continuation.resume(throwing: CancellationError())
    }

    func shutdown() {
        feedback.destroy()
        if let pending { cancelWaiting(pending.id) }
    }
}
