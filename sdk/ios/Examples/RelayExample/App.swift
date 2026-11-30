import UIKit
import RelaySDK
import RelayReplay

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        UISceneConfiguration(name: "Example", sessionRole: session.role)
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = RelayDemoController(); window.makeKeyAndVisible(); self.window = window
    }
}

@MainActor
final class RelayDemoController: UIViewController, UITextFieldDelegate {
    private var client: RelayClient?
    private var recorder: RelayReplayRecorder?
    private let replayEnabled = UISwitch()
    private let replayFPS = UISegmentedControl(items: ["Auto", "1", "5", "10"])
    private var task: Task<Void, Never>?
    private var generation = UUID()
    private var retry: (baseURL: String, relayID: String, data: Any, options: RelaySendOptions)?
    private var connection: (baseURL: String, relayID: String)?
    private var sampleURL: URL?
    private let baseURL = UITextField()
    private let relayID = UITextField()
    private let input = UITextView()
    private let screenshot = UISwitch()
    private let status = UILabel()
    private let context = UISwitch()

    override func viewDidLoad() {
        super.viewDidLoad(); view.backgroundColor = .systemBackground
        let scroll = UIScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(scroll)
        let stack = UIStackView(); stack.axis = .vertical; stack.spacing = 12; stack.translatesAutoresizingMaskIntoConstraints = false; scroll.addSubview(stack)
        NSLayoutConstraint.activate([scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20), stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20), stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40)])
        func label(_ text: String) { let label = UILabel(); label.text = text; label.numberOfLines = 0; label.font = .preferredFont(forTextStyle: .body); label.adjustsFontForContentSizeCategory = true; stack.addArrangedSubview(label) }
        func field(_ field: UITextField, text: String, id: String) { field.text = text; field.borderStyle = .roundedRect; field.autocorrectionType = .no; field.autocapitalizationType = .none; field.clearButtonMode = .whileEditing; field.returnKeyType = .done; field.delegate = self; field.accessibilityIdentifier = id; stack.addArrangedSubview(field) }
        func button(_ title: String, _ id: String, _ action: @escaping () -> Void) { let button = UIButton(type: .system); button.setTitle(title, for: .normal); button.accessibilityIdentifier = id; button.titleLabel?.font = .preferredFont(forTextStyle: .body); button.titleLabel?.adjustsFontForContentSizeCategory = true; button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true; button.addAction(UIAction { _ in action() }, for: .touchUpInside); stack.addArrangedSubview(button) }
        label("Relay iOS example"); label("Set your base URL, team ID and publishable key in this example before using your service. This app owns all controls.")
        field(baseURL, text: "https://api.feedbackrelay.app", id: "test.url")
        button("Connect", "test.connect") { [weak self] in self?.connect() }
        label("Relay ID")
        field(relayID, text: "contact", id: "test.relay")
        label("JSON data")
        input.text = "{\"message\":\"Hello from iOS\",\"count\":2}"; input.font = .preferredFont(forTextStyle: .body); input.adjustsFontForContentSizeCategory = true; input.layer.borderWidth = 1; input.layer.borderColor = UIColor.separator.cgColor
        input.accessibilityIdentifier = "test.data"; input.heightAnchor.constraint(equalToConstant: 100).isActive = true; stack.addArrangedSubview(input)
        label("Enable video replay, then Connect"); replayEnabled.accessibilityIdentifier = "test.replay"; stack.addArrangedSubview(replayEnabled)
        replayFPS.selectedSegmentIndex = 0; replayFPS.accessibilityIdentifier = "test.fps"; stack.addArrangedSubview(replayFPS)
        button("Clear replay history", "test.replay.clear") { [weak self] in self?.recorder?.clear() }
        button("Destroy recorder", "test.replay.destroy") { [weak self] in self?.recorder?.destroy() }
        label("Allow screenshot or replay"); screenshot.isOn = true; screenshot.accessibilityIdentifier = "test.screenshot"; stack.addArrangedSubview(screenshot)
        label("Include sample custom context"); context.isOn = true; context.accessibilityIdentifier = "test.context"; stack.addArrangedSubview(context)
        button("Send JSON", "test.send") { [weak self] in self?.sendJSON() }
        button("Send error", "test.error") { [weak self] in self?.sendError() }
        button("Send circular object", "test.object") { [weak self] in self?.sendObject() }
        button("Send form with files", "test.form") { [weak self] in self?.sendForm() }
        button("Retry last submission", "test.retry") { [weak self] in self?.retryLast() }
        button("Cancel", "test.cancel") { [weak self] in self?.task?.cancel() }
        button("Destroy client", "test.destroy") { [weak self] in self?.generation = UUID(); self?.task?.cancel(); self?.task = nil; self?.client?.destroy(); self?.recorder?.destroy(); self?.recorder = nil; self?.retry = nil; self?.status.text = "Destroyed. Connect to create a new client." }
        status.numberOfLines = 0; status.font = .preferredFont(forTextStyle: .body); status.adjustsFontForContentSizeCategory = true; status.accessibilityIdentifier = "test.status"; stack.addArrangedSubview(status)
        connect()
    }
    func textFieldShouldReturn(_ textField: UITextField) -> Bool { textField.resignFirstResponder(); return true }

    private func connect() {
        view.endEditing(true); generation = UUID(); task?.cancel(); task = nil; client?.destroy(); client = nil; recorder?.destroy(); recorder = nil; connection = nil; retry = nil
        do {
            guard let url = URL(string: baseURL.text ?? "") else { throw NSError(domain: "Invalid URL", code: 1) }
            if replayEnabled.isOn { recorder = RelayReplayRecorder(fps: [nil, 1, 5, 10][replayFPS.selectedSegmentIndex]); recorder?.setWindow(view.window) }
            client = RelayClient(configuration: try .init(teamID: "YOUR_TEAM_ID", relayID: relayID.text ?? "", publishableKey: "YOUR_PUBLISHABLE_KEY", baseURL: url), replay: recorder)
            connection = (baseURL.text ?? "", relayID.text ?? ""); status.text = "Ready"
        } catch { status.text = error.localizedDescription }
    }
    private func options() -> RelaySendOptions {
        .init(context: context.isOn ? ["screen": .string("Relay demo"), "userId": .string("sample-user")] : [:], screenshotEnabled: screenshot.isOn)
    }
    private func sendJSON() {
        do { start(data: try JSONDecoder().decode(JSONValue.self, from: Data((input.text ?? "").utf8)), options: options()) }
        catch { status.text = "Invalid JSON: \(error.localizedDescription)" }
    }
    private func sendError() {
        start(data: NSError(domain: "Checkout", code: 42,
            userInfo: [NSLocalizedDescriptionKey: "Example payment failed", "accessToken": "must-be-redacted"]), options: options())
    }
    private func sendObject() {
        let node = DemoNode(); node.next = node
        start(data: node, options: options())
    }
    private func sendForm() {
        guard task == nil else { return }
        do {
            let url = sampleURL ?? FileManager.default.temporaryDirectory.appendingPathComponent("relay-" + UUID().uuidString + ".txt")
            try Data("Synthetic Relay file\n".utf8).write(to: url); sampleURL = url
            var form = RelayFormData()
            form.append("tag", value: "one"); form.append("tag", value: "two")
            form.append("attachment", file: url, mimeType: "text/plain")
            let image = UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).pngData { context in
                UIColor.systemBlue.setFill(); context.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
            }
            form.append("attachment", data: image, filename: "pixel.png", mimeType: "image/png")
            let pdf = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 20, height: 20)).pdfData { $0.beginPage() }
            form.append("attachment", data: pdf, filename: "sample.pdf", mimeType: "application/pdf")
            start(data: form, options: options())
        } catch { status.text = error.localizedDescription }
    }
    private func retryLast() {
        guard var last = retry else { status.text = "No submission to retry."; return }
        guard last.baseURL == baseURL.text, last.relayID == relayID.text else {
            retry = nil; status.text = "Relay or connection changed. Send a new submission."; return
        }
        last.options.screenshotEnabled = screenshot.isOn
        start(data: last.data, options: last.options)
    }
    private func start(data: Any, options: RelaySendOptions) {
        view.endEditing(true)
        if connection?.baseURL != baseURL.text || connection?.relayID != relayID.text { connect() }
        guard task == nil, let client, let connection else { return }
        let id = options.submissionID ?? UUID().uuidString.lowercased()
        var options = options; options.submissionID = id
        retry = (connection.baseURL, connection.relayID, data, options); status.text = "Sending: \(id)"
        let generation = self.generation
        task = Task { [weak self] in
            defer { if self?.generation == generation { self?.task = nil } }
            do {
                let result = try await client.send(data: data, from: self?.view.window, options: options)
                guard self?.generation == generation else { return }
                self?.status.text = "Accepted: \(result.submissionID)"; self?.retry = nil
            } catch let error as RelaySendError { guard self?.generation == generation else { return }; self?.status.text = "Error [\(error.code.rawValue)]: \(error.message)\nSubmission: \(error.submissionID ?? id)" }
            catch { guard self?.generation == generation else { return }; self?.status.text = error.localizedDescription }
        }
    }
    deinit { task?.cancel(); if let sampleURL { try? FileManager.default.removeItem(at: sampleURL) } }
}

private final class DemoNode {
    var screen = "Checkout"
    var password = "must-be-redacted"
    weak var next: DemoNode?
}
