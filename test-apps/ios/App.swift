import UIKit
import AVKit
import RelaySDK
import RelayReplay

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        UISceneConfiguration(name: "Default", sessionRole: session.role)
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func sceneDidBecomeActive(_ scene: UIScene) { (window?.rootViewController as? RelayDemoController)?.setFPSRefresh(true) }
    func sceneWillResignActive(_ scene: UIScene) { (window?.rootViewController as? RelayDemoController)?.setFPSRefresh(false) }
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = RelayDemoController(); window.makeKeyAndVisible(); self.window = window
    }
}

@MainActor
final class RelayDemoController: UIViewController, UITextFieldDelegate {
    private var client: RelayClient?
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
    private let scroll = UIScrollView()
    private let screenshotImage = UIImageView()
    private let screenshotStatus = UILabel()
    private let context = UISwitch()
    private let replayEnabled = UISwitch()
    private let replayFPS = UITextField()
    private let fpsStatus = UILabel()
    private var fpsTimer: Timer?
    private var configuredFPS: Int?
    private var recorder: RelayReplayRecorder?
    private var collected: [String] = []
    private let collectedData = UITextView()
    private let battery = UILabel()
    private let previewStatus = UILabel()
    private let player = AVPlayerViewController()
    private var previewTask: Task<Void, Never>?
    private var previewGeneration = UUID()
    private var playbackStatus: NSKeyValueObservation?
    private var playbackTimeObserver: Any?
    private var playbackPlayer: AVPlayer?
    private let previewCacheURL = FileManager.default.temporaryDirectory.appendingPathComponent("relay-test-preview.mp4")

    override func viewDidLoad() {
        super.viewDidLoad(); view.backgroundColor = .systemBackground
        scroll.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(scroll)
        let stack = UIStackView(); stack.axis = .vertical; stack.spacing = 12; stack.translatesAutoresizingMaskIntoConstraints = false; scroll.addSubview(stack)
        NSLayoutConstraint.activate([scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20), stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20), stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40)])
        func label(_ text: String) { let label = UILabel(); label.text = text; label.numberOfLines = 0; label.font = .preferredFont(forTextStyle: .body); label.adjustsFontForContentSizeCategory = true; stack.addArrangedSubview(label) }
        func field(_ field: UITextField, text: String, id: String) { field.text = text; field.borderStyle = .roundedRect; field.autocorrectionType = .no; field.autocapitalizationType = .none; field.clearButtonMode = .whileEditing; field.returnKeyType = .done; field.delegate = self; field.accessibilityIdentifier = id; stack.addArrangedSubview(field) }
        func button(_ title: String, _ id: String, _ action: @escaping () -> Void) { let button = UIButton(type: .system); button.setTitle(title, for: .normal); button.accessibilityIdentifier = id; button.titleLabel?.font = .preferredFont(forTextStyle: .body); button.titleLabel?.adjustsFontForContentSizeCategory = true; button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true; button.addAction(UIAction { _ in action() }, for: .touchUpInside); stack.addArrangedSubview(button) }
        label("Relay iOS test app"); label("Send data to inspect it locally. Start the static test server when you also want to test delivery. These controls belong to this app.")
        field(baseURL, text: "http://localhost:8787", id: "test.url")
        label("Record local replay (last 10 seconds)"); replayEnabled.accessibilityIdentifier = "test.replay"; stack.addArrangedSubview(replayEnabled)
        label("Replay FPS: auto or 1–10"); field(replayFPS, text: "auto", id: "test.replayFPS")
        fpsStatus.text = "Replay FPS: Unavailable"; fpsStatus.font = .preferredFont(forTextStyle: .body); fpsStatus.adjustsFontForContentSizeCategory = true; fpsStatus.accessibilityIdentifier = "test.currentFPS"; stack.addArrangedSubview(fpsStatus)
        button("Connect", "test.connect") { [weak self] in self?.connect() }
        button("Clear replay history", "test.clearReplay") { [weak self] in self?.clearLocalPreview(); self?.recorder?.clear(); self?.status.text = "Replay history cleared." }
        button("Destroy replay recorder", "test.destroyReplay") { [weak self] in self?.clearLocalPreview(); self?.recorder?.destroy(); self?.status.text = "Recorder destroyed. Data still sends; Connect creates a new recorder." }
        button("Preview recording", "test.preview") { [weak self] in self?.previewRecording() }
        button("Clear preview", "test.clearPreview") { [weak self] in self?.clearLocalPreview(); self?.previewStatus.text = "Preview cleared." }
        previewStatus.text = "Enable replay and Connect. Preview works without a server or Send."; previewStatus.numberOfLines = 0; previewStatus.font = .preferredFont(forTextStyle: .body); previewStatus.adjustsFontForContentSizeCategory = true; previewStatus.accessibilityIdentifier = "test.preview.status"; stack.addArrangedSubview(previewStatus)
        addChild(player); let playerHeight = player.view.heightAnchor.constraint(equalToConstant: 220); playerHeight.priority = .defaultHigh; playerHeight.isActive = true
        player.view.accessibilityIdentifier = "test.preview.player"; player.view.isHidden = true; stack.addArrangedSubview(player.view); player.didMove(toParent: self)
        label("Relay ID: contact, diagnostic, fail-once, wait or upload-fail. Replay replaces PNG capture; sends do not fetch settings.")
        field(relayID, text: "contact", id: "test.relay")
        label("JSON data")
        input.text = "{\"message\":\"Hello from iOS\",\"count\":2}"; input.font = .preferredFont(forTextStyle: .body); input.adjustsFontForContentSizeCategory = true; input.layer.borderWidth = 1; input.layer.borderColor = UIColor.separator.cgColor
        input.accessibilityIdentifier = "test.data"; input.heightAnchor.constraint(equalToConstant: 100).isActive = true; stack.addArrangedSubview(input)
        label("Allow screenshot or replay for this send"); screenshot.isOn = true; screenshot.accessibilityIdentifier = "test.screenshot"; stack.addArrangedSubview(screenshot)
        screenshot.addAction(UIAction { [weak self] _ in if self?.screenshot.isOn == false { self?.clearLocalPreview(); self?.screenshotStatus.text = "Capture disabled." } }, for: .valueChanged)
        label("Include sample custom context"); context.isOn = true; context.accessibilityIdentifier = "test.context"; stack.addArrangedSubview(context)
        button("Send JSON", "test.send") { [weak self] in self?.sendJSON() }
        button("Send error", "test.error") { [weak self] in self?.sendError() }
        button("Send circular object", "test.object") { [weak self] in self?.sendObject() }
        button("Send form with files", "test.form") { [weak self] in self?.sendForm() }
        button("Retry last submission", "test.retry") { [weak self] in self?.retryLast() }
        button("Cancel", "test.cancel") { [weak self] in self?.task?.cancel(); self?.previewTask?.cancel() }
        button("Destroy client", "test.destroy") { [weak self] in self?.generation = UUID(); self?.task?.cancel(); self?.task = nil; self?.clearLocalPreview(); self?.client?.destroy(); self?.retry = nil; self?.status.text = "Destroyed. Connect to create a new client." }
        label("Local collected data appears before delivery. A receipt confirms server acceptance; replay uploads separately.")
        status.numberOfLines = 0; status.font = .preferredFont(forTextStyle: .body); status.adjustsFontForContentSizeCategory = true; status.accessibilityIdentifier = "test.status"; stack.addArrangedSubview(status)
        screenshotStatus.text = "Screenshot unavailable until a captured Send."; screenshotStatus.numberOfLines = 0; screenshotStatus.font = .preferredFont(forTextStyle: .body); screenshotStatus.adjustsFontForContentSizeCategory = true; screenshotStatus.accessibilityIdentifier = "test.screenshot.status"; stack.addArrangedSubview(screenshotStatus)
        screenshotImage.contentMode = .scaleAspectFit; screenshotImage.clipsToBounds = true; screenshotImage.isHidden = true; screenshotImage.isAccessibilityElement = true; screenshotImage.accessibilityIdentifier = "test.screenshot.preview"; screenshotImage.accessibilityLabel = "Latest collected screenshot"
        let imageHeight = screenshotImage.heightAnchor.constraint(equalToConstant: 240); imageHeight.priority = .defaultHigh; imageHeight.isActive = true; stack.addArrangedSubview(screenshotImage)
        battery.text = "Battery: Not collected yet"; battery.font = .preferredFont(forTextStyle: .body); battery.adjustsFontForContentSizeCategory = true; battery.accessibilityIdentifier = "test.battery"; stack.addArrangedSubview(battery)
        label("Local collected data (last 5 sends)")
        collectedData.isEditable = false; collectedData.text = "[]"; collectedData.font = .preferredFont(forTextStyle: .caption1); collectedData.adjustsFontForContentSizeCategory = true
        collectedData.accessibilityIdentifier = "test.collected"; collectedData.heightAnchor.constraint(equalToConstant: 240).isActive = true; stack.addArrangedSubview(collectedData)
        button("Clear local collected data", "test.clearCollected") { [weak self] in self?.collected.removeAll(); self?.collectedData.text = "[]"; self?.battery.text = "Battery: Not collected yet"; self?.clearLocalPreview() }
        connect()
    }
    override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); if let window = view.window { recorder?.setWindow(window) }; setFPSRefresh(view.window?.windowScene?.activationState == .foregroundActive) }
    func setFPSRefresh(_ active: Bool) {
        fpsTimer?.invalidate(); fpsTimer = nil
        guard active else { fpsStatus.text = "Replay FPS: Paused / unavailable"; return }
        updateFPS()
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in Task { @MainActor in self?.updateFPS() } }
        fpsTimer = timer; RunLoop.main.add(timer, forMode: .common)
    }
    private func updateFPS() {
        guard let recorder else { fpsStatus.text = "Replay FPS: Unavailable"; return }
        let mode = configuredFPS == nil ? "Auto" : "Fixed"
        fpsStatus.text = recorder.currentFPS.map { "\(mode) · \($0) FPS" } ?? "\(mode) · Paused / unavailable"
    }
    func textFieldShouldReturn(_ textField: UITextField) -> Bool { textField.resignFirstResponder(); return true }
    func textFieldDidEndEditing(_ textField: UITextField) {
        if (textField === baseURL || textField === relayID), connection?.baseURL != baseURL.text || connection?.relayID != relayID.text { clearLocalPreview() }
    }

    @discardableResult private func connect() -> Bool {
        view.endEditing(true)
        do {
            guard let url = URL(string: baseURL.text ?? "") else { throw NSError(domain: "Invalid URL", code: 1) }
            let configuration = try RelayConfiguration(teamID: "local-team", relayID: relayID.text ?? "", publishableKey: "pk_local_test", baseURL: url)
            let value = replayFPS.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "auto"
            let fps = value == "auto" ? nil : Int(value)
            guard !replayEnabled.isOn || value == "auto" || fps.map({ (1...10).contains($0) }) == true else { throw NSError(domain: "Use auto or 1–10 FPS", code: 1) }
            generation = UUID(); task?.cancel(); task = nil; clearLocalPreview(); client?.destroy(); client = nil; recorder?.destroy(); recorder = nil; retry = nil
            configuredFPS = replayEnabled.isOn ? fps : nil
            if replayEnabled.isOn { recorder = RelayReplayRecorder(fps: fps) }
            client = RelayClient(configuration: configuration, replay: recorder)
            if let window = view.window { recorder?.setWindow(window) }
            updateFPS()
            connection = (baseURL.text ?? "", relayID.text ?? ""); status.text = replayEnabled.isOn ? "Ready. Move or scroll, then Preview recording. If an old export is stopping, retry Preview." : "Ready"
            return true
        } catch { status.text = error.localizedDescription; return false }
    }
    private func clearLocalPreview() {
        previewGeneration = UUID(); previewTask?.cancel(); previewTask = nil
        screenshotImage.image = nil; screenshotImage.isHidden = true; screenshotStatus.text = "Screenshot unavailable for this attempt."
        playbackStatus?.invalidate(); playbackStatus = nil
        if let playbackTimeObserver, let current = playbackPlayer { current.removeTimeObserver(playbackTimeObserver) }; playbackTimeObserver = nil
        playbackPlayer?.pause(); playbackPlayer = nil
        player.player?.pause(); player.player = nil; player.view.isHidden = true
        try? FileManager.default.removeItem(at: previewCacheURL)
    }
    private func previewRecording() {
        view.endEditing(true)
        if connection?.baseURL != baseURL.text || connection?.relayID != relayID.text { guard connect() else { return } }
        guard let recorder else { previewStatus.text = "Enable replay and Connect first."; return }
        clearLocalPreview(); let token = previewGeneration; previewStatus.text = "Preparing local recording…"
        previewTask = Task { [weak self] in
            guard let self else { return }
            defer { if self.previewGeneration == token { self.previewTask = nil } }
            do {
                let clip = try await recorder.preview(from: self.view.window); defer { clip.release() }
                try Task.checkCancellation()
                guard self.previewGeneration == token else { return }
                guard let url = clip.url else { self.previewStatus.text = "No local recording: \(clip.omitted ?? "unavailable"). Move or scroll and try Preview again."; return }
                let staged = self.previewCacheURL.deletingLastPathComponent().appendingPathComponent("relay-test-preview-\(token.uuidString).mp4")
                defer { try? FileManager.default.removeItem(at: staged) }
                let copy = Task.detached(priority: .utility) {
                    try Task.checkCancellation()
                    do { try FileManager.default.copyItem(at: url, to: staged); try Task.checkCancellation() }
                    catch { try? FileManager.default.removeItem(at: staged); throw error }
                }
                try await withTaskCancellationHandler(operation: { try await copy.value }, onCancel: { copy.cancel() })
                try Task.checkCancellation()
                guard self.previewGeneration == token else { return }
                try FileManager.default.moveItem(at: staged, to: self.previewCacheURL)
                let current = AVPlayer(url: self.previewCacheURL)
                self.playbackPlayer = current; self.player.player = current; self.player.view.isHidden = false
                let details = "\(clip.width)×\(clip.height), \(String(format: "%.1f", Double(clip.durationMs) / 1000)) seconds, \(clip.byteSize) bytes"
                self.previewStatus.text = "Opening local recording: \(details). Local preview is separate from delivery."
                self.playbackStatus = current.currentItem?.observe(\.status, options: [.initial, .new]) { [weak self, weak current] item, _ in
                    Task { @MainActor in
                        guard let self, let current, self.previewGeneration == token, self.playbackPlayer === current else { return }
                        if item.status == .readyToPlay { self.previewStatus.text = "Local recording ready: \(details). Local preview is separate from delivery."; self.reveal(self.player.view) }
                        else if item.status == .failed { self.previewStatus.text = "Local playback failed: \(item.error?.localizedDescription ?? "Unavailable")" }
                    }
                }
                self.playbackTimeObserver = current.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self, weak current] time in
                    Task { @MainActor in
                        guard let self, let current, self.previewGeneration == token, self.playbackPlayer === current, current.currentItem?.status == .readyToPlay else { return }
                        let seconds = CMTimeGetSeconds(time)
                        if seconds.isFinite, seconds >= 0.1 { self.previewStatus.text = "Local recording ready: \(details). Played \(String(format: "%.1f", seconds)) seconds. Local preview is separate from delivery." }
                    }
                }
                current.play()
            } catch {
                if self.previewGeneration == token { self.clearLocalPreview(); self.previewStatus.text = error is CancellationError ? "Preview cancelled." : "Preview unavailable: \(error.localizedDescription)" }
            }
        }
    }
    private func reveal(_ media: UIView) {
        view.layoutIfNeeded()
        scroll.scrollRectToVisible(media.convert(media.bounds, to: scroll).insetBy(dx: 0, dy: -12), animated: true)
        UIAccessibility.post(notification: .announcement, argument: "Local capture ready")
    }
    private func updateBattery(from json: String) {
        let root = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
        let device = (root?["submission"] as? [String: Any])?["device"] as? [String: Any]
        if let level = device?["batteryLevel"] as? Double, level.isFinite, (0...1).contains(level) { battery.text = "Battery: \(Int((level * 100).rounded()))%" }
        else {
            #if targetEnvironment(simulator)
            battery.text = "Battery: Unavailable (simulator)"
            #else
            battery.text = "Battery: Unavailable"
            #endif
        }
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
        last.options.screenshotEnabled = last.options.screenshotEnabled != false && screenshot.isOn
        start(data: last.data, options: last.options)
    }
    private func start(data: Any, options: RelaySendOptions) {
        view.endEditing(true)
        if connection?.baseURL != baseURL.text || connection?.relayID != relayID.text { guard connect() else { return } }
        guard task == nil, let client, let connection else { return }
        let isNewSubmission = options.submissionID == nil
        if isNewSubmission {
            if recorder != nil, options.screenshotEnabled != false { previewRecording() }
            else { clearLocalPreview(); previewStatus.text = "Recording unavailable for this send." }
        } else if options.screenshotEnabled == false || recorder == nil { clearLocalPreview() }
        retry = nil; status.text = "Sending…"
        let generation = self.generation
        var options = options
        let captureAllowed = options.screenshotEnabled != false
        options.onCollected = { [weak self] json, png in
            guard let self, self.generation == generation else { return }
            self.collected.append(json); if self.collected.count > 5 { self.collected.removeFirst() }
            self.collectedData.text = "[\n" + self.collected.joined(separator: ",\n") + "\n]"
            self.updateBattery(from: json)
            if let png, let image = UIImage(data: png) {
                self.screenshotImage.image = image; self.screenshotImage.isHidden = false
                self.screenshotStatus.text = "Screenshot captured locally. Delivery status is separate."
                self.reveal(self.screenshotImage)
            } else {
                self.screenshotImage.image = nil; self.screenshotImage.isHidden = true
                self.screenshotStatus.text = !captureAllowed ? "Capture disabled." : self.recorder != nil ? "Screenshot unavailable: replay mode uses the recording above." : "Screenshot unavailable for this attempt."
                if captureAllowed, self.recorder != nil, self.playbackPlayer?.currentItem?.status == .readyToPlay { self.reveal(self.player.view) }
            }
        }
        task = Task { [weak self] in
            defer { if self?.generation == generation { self?.task = nil } }
            do {
                let result = try await client.send(data: data, from: self?.view.window, options: options)
                guard self?.generation == generation else { return }
                self?.status.text = "Accepted: \(result.submissionID)"; self?.retry = nil
            } catch let error as RelaySendError {
                guard self?.generation == generation else { return }
                if let id = error.submissionID { var saved = options; saved.submissionID = id; self?.retry = (connection.baseURL, connection.relayID, data, saved) }
                self?.status.text = "Error [\(error.code.rawValue)]: \(error.message)\nSubmission: \(error.submissionID ?? "unavailable")"
            }
            catch { guard self?.generation == generation else { return }; self?.status.text = error.localizedDescription }
        }
    }
    override func viewDidDisappear(_ animated: Bool) { super.viewDidDisappear(animated); setFPSRefresh(false); if isMovingFromParent || isBeingDismissed { clearLocalPreview() } }
    deinit { fpsTimer?.invalidate(); task?.cancel(); previewTask?.cancel(); playbackStatus?.invalidate(); if let playbackTimeObserver, let playbackPlayer { playbackPlayer.removeTimeObserver(playbackTimeObserver) }; playbackPlayer?.pause(); try? FileManager.default.removeItem(at: previewCacheURL); if let sampleURL { try? FileManager.default.removeItem(at: sampleURL) } }
}

private final class DemoNode {
    var screen = "Checkout"
    var password = "must-be-redacted"
    weak var next: DemoNode?
}
