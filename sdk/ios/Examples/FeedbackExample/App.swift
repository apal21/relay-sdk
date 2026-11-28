import UIKit
import SwiftUI
import FeedbackSDK

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Example", sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let root = DemoController()
        let window = FeedbackShakeWindow(windowScene: scene)
        window.rootViewController = UINavigationController(rootViewController: root)
        window.feedbackClient = root.feedback
        window.makeKeyAndVisible()
        self.window = window
    }
}

@MainActor
final class DemoController: UIViewController {
    private let behavior = UISegmentedControl(items: ["Success", "Fail first", "Wait"])
    private let result = UILabel()
    private var attempts = 0
    private var firstReportID: String?
    lazy var feedback = FeedbackClient(configuration: .init(shakeEnabled: true)) { [weak self] report in
        guard let self else { return }
        self.attempts += 1
        let stable = self.firstReportID == nil || self.firstReportID == report.id
        self.firstReportID = report.id
        self.result.text = "Attempt \(self.attempts); stable ID: \(stable); screenshot: \(report.screenshot != nil)"
        if self.behavior.selectedSegmentIndex == 1 && self.attempts == 1 {
            throw NSError(domain: "Example", code: 1, userInfo: [NSLocalizedDescriptionKey: "Local example failure. Tap Submit to retry."])
        }
        if self.behavior.selectedSegmentIndex == 2 {
            do { try await Task.sleep(nanoseconds: 60_000_000_000) }
            catch { self.result.text = "Submission canceled locally"; throw error }
        }
        // Host owns persistence/networking. This example deliberately makes no requests.
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Feedback SDK example"
        view.backgroundColor = .systemBackground
        let stack = UIStackView()
        stack.axis = .vertical; stack.spacing = 20; stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 32),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24)
        ])
        let description = UILabel()
        description.text = "This is the app content captured before feedback opens. Shake the device, or use a button below. Submission stays local."
        description.font = .preferredFont(forTextStyle: .body)
        description.adjustsFontForContentSizeCategory = true; description.numberOfLines = 0
        stack.addArrangedSubview(description)
        behavior.selectedSegmentIndex = 0
        behavior.accessibilityIdentifier = "example.behavior"
        behavior.addTarget(self, action: #selector(resetAttempts), for: .valueChanged)
        stack.addArrangedSubview(behavior)
        let open = UIButton(type: .system)
        open.setTitle("Open UIKit feedback", for: .normal)
        open.accessibilityIdentifier = "example.open"
        open.addTarget(self, action: #selector(openFeedback), for: .touchUpInside)
        stack.addArrangedSubview(open)
        let swiftUI = UIButton(type: .system)
        swiftUI.setTitle("Open SwiftUI example", for: .normal)
        swiftUI.addTarget(self, action: #selector(openSwiftUI), for: .touchUpInside)
        stack.addArrangedSubview(swiftUI)
        result.numberOfLines = 0; result.font = .preferredFont(forTextStyle: .footnote)
        result.adjustsFontForContentSizeCategory = true
        result.accessibilityIdentifier = "example.result"
        stack.addArrangedSubview(result)
    }
    @objc private func resetAttempts() { attempts = 0; firstReportID = nil; result.text = nil }
    @objc private func openFeedback() { _ = feedback.open(from: self) }
    @objc private func openSwiftUI() {
        navigationController?.pushViewController(UIHostingController(rootView: SwiftUIExample(feedback: feedback)), animated: true)
    }
}

struct SwiftUIExample: View {
    let feedback: FeedbackClient
    @State private var showing = false
    var body: some View {
        VStack(spacing: 24) {
            Text("SwiftUI host content").font(.title)
            Button("Send feedback") { showing = true }
            Text("The same native form captures this window before it opens.")
        }
        .padding()
        .feedbackSheet(isPresented: $showing, client: feedback)
    }
}
