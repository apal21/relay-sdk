import Flutter
import Foundation
import UIKit

@objc(FeedbackrelayReplayPlugin)
public final class FeedbackrelayReplayPlugin: NSObject, FlutterPlugin {
    private weak var registrar: FlutterPluginRegistrar?
    @MainActor private var replay: RelayFlutterReplay?
    @MainActor private var invalidated = false

    private init(registrar: FlutterPluginRegistrar) { self.registrar = registrar; super.init() }

    public static func register(with registrar: FlutterPluginRegistrar) {
        let plugin = FeedbackrelayReplayPlugin(registrar: registrar)
        let channel = FlutterMethodChannel(name: "app.feedbackrelay/replay", binaryMessenger: registrar.messenger())
        registrar.addMethodCallDelegate(plugin, channel: channel); registrar.publish(plugin)
    }

    public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        Task { @MainActor [weak self] in
            guard let self, !self.invalidated else {
                result(FlutterError(code: "cancelled", message: "Relay replay runtime is unavailable.", details: nil)); return
            }
            let replay = self.replay ?? RelayFlutterReplay(window: { [weak registrar = self.registrar] in
                registrar?.viewController?.viewIfLoaded?.window
            })
            self.replay = replay
            replay.handle(call.method, arguments: call.arguments as? [String: Any] ?? [:], result: result)
        }
    }

    public func detachFromEngine(for registrar: FlutterPluginRegistrar) {
        Task { @MainActor in self.invalidated = true; self.replay?.reset(); self.replay = nil }
    }
}

@MainActor
private final class RelayFlutterReplay {
    private final class Owner {
        let recorder: String; let scope: String; let enabled: Bool
        var attachment: UUID?
        init(recorder: String, scope: String, enabled: Bool) { self.recorder = recorder; self.scope = scope; self.enabled = enabled }
    }
    private final class Lease {
        let recorder: String; let attachment: String; let native: UUID
        var task: Task<Void, Never>?
        var result: FlutterResult?
        init(recorder: String, attachment: String, native: UUID) { self.recorder = recorder; self.attachment = attachment; self.native = native }
    }
    private var recorders: [String: RelayVideoRecorder] = [:]
    private var owners: [String: Owner] = [:]
    private var leases: [String: Lease] = [:]
    private let window: () -> UIWindow?
    private var observers: [NSObjectProtocol] = []

    init(window: @escaping () -> UIWindow?) {
        self.window = window
        for name in [RelayVideoRecorder.ownershipAvailable, UIApplication.didBecomeActiveNotification, UIWindow.didBecomeKeyNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.rebind() }
            })
        }
    }

    deinit { for observer in observers { NotificationCenter.default.removeObserver(observer) } }

    func handle(_ method: String, arguments: [String: Any], result: @escaping FlutterResult) {
        if method == "reset" { reset(); result(nil); return }
        if method == "create" {
            let number = arguments["fps"] as? NSNumber
            let fps = number.flatMap { $0.doubleValue.isFinite && $0.doubleValue.rounded(.down) == $0.doubleValue && (1...10).contains($0.intValue) ? $0.intValue : nil }
            let id = UUID().uuidString.lowercased(); recorders[id] = RelayVideoRecorder(fps: fps, completionTimestamps: true); result(id); return
        }
        if method == "attach" {
            guard let recorder = arguments["recorderId"] as? String, recorders[recorder] != nil,
                  let base = arguments["baseUrl"] as? String, let team = arguments["teamId"] as? String else { unavailable(result); return }
            let app = arguments["appId"] as? String ?? Bundle.main.bundleIdentifier ?? "unknown"
            guard let data = try? JSONSerialization.data(withJSONObject: [base.trimmingCharacters(in: CharacterSet(charactersIn: "/")), team, app]) else { unavailable(result); return }
            let owner = Owner(recorder: recorder, scope: String(decoding: data, as: UTF8.self), enabled: arguments["enabled"] as? Bool ?? false)
            let id = UUID().uuidString.lowercased(); owners[id] = owner; bind(owner); result(id); return
        }
        if method == "freeze" || method == "preview" {
            guard let attachment = arguments["attachmentId"] as? String, let owner = owners[attachment],
                  let recorder = recorders[owner.recorder] else { unavailable(result); return }
            let native: UUID
            if method == "preview" {
                bind(owner); native = recorder.preview(attachmentID: owner.attachment ?? UUID(), window: window())
            } else {
                guard let submission = arguments["submissionId"] as? String, UUID(uuidString: submission) != nil,
                      let epoch = arguments["invokedAtEpochMs"] as? NSNumber, epoch.doubleValue.isFinite, epoch.doubleValue >= 0 else { unavailable(result); return }
                let allowed = arguments["allowed"] as? Bool ?? false
                if allowed { bind(owner) }
                native = recorder.freeze(attachmentID: owner.attachment ?? UUID(), submissionID: submission,
                    isRetry: arguments["isRetry"] as? Bool ?? false, allowed: allowed, invokedAtEpochMs: epoch.doubleValue)
            }
            if let existing = leases.first(where: { $0.value.recorder == owner.recorder && $0.value.attachment == attachment && $0.value.native == native }) {
                result(existing.key); return
            }
            let id = UUID().uuidString.lowercased(); leases[id] = Lease(recorder: owner.recorder, attachment: attachment, native: native); result(id); return
        }
        if method == "materialize" {
            guard let id = arguments["leaseId"] as? String, let lease = leases[id], lease.result == nil,
                  let recorder = recorders[lease.recorder] else { unavailable(result); return }
            lease.result = result
            lease.task = Task { [weak self] in
                guard let self, self.leases[id] === lease, !Task.isCancelled else { return }
                do {
                    let video = try await recorder.materialize(leaseID: lease.native)
                    guard self.leases[id] === lease, !Task.isCancelled else { return }
                    var descriptor: [String: Any] = ["byteSize": video.byteSize, "width": video.width, "height": video.height,
                        "durationMs": video.durationMs, "startedBeforeEventMs": video.startedBeforeEventMs, "endedBeforeEventMs": video.endedBeforeEventMs]
                    if let uri = video.url { descriptor["uri"] = uri.absoluteString }
                    if let omitted = video.omitted { descriptor["omitted"] = omitted }
                    self.finish(lease, descriptor)
                } catch {
                    guard self.leases[id] === lease else { return }
                    self.finish(lease, FlutterError(code: "cancelled", message: "Relay replay preparation was cancelled or unavailable.", details: nil))
                }
            }
            return
        }
        if method == "release", let id = arguments["leaseId"] as? String { release(id); result(nil); return }
        if method == "detach", let id = arguments["attachmentId"] as? String { detach(id); result(nil); return }
        guard let id = arguments["recorderId"] as? String else { unavailable(result); return }
        switch method {
        case "getCurrentFPS": rebind(); result(recorders[id]?.currentFPS)
        case "clear": clear(id); result(nil)
        case "destroy": destroy(id); result(nil)
        default: result(FlutterMethodNotImplemented)
        }
    }

    private func unavailable(_ result: FlutterResult) {
        result(FlutterError(code: "cancelled", message: "Relay replay resource is unavailable.", details: nil))
    }

    private func bind(_ owner: Owner) {
        guard let recorder = recorders[owner.recorder] else { return }
        if owner.enabled {
            guard let window = window(), !window.isHidden, window.windowScene?.activationState == .foregroundActive else { return }
            recorder.setWindow(window)
        }
        if owner.attachment == nil { owner.attachment = recorder.attach(scope: owner.scope, enabled: owner.enabled) }
    }

    private func rebind() { for owner in owners.values { bind(owner) } }

    private func finish(_ lease: Lease, _ value: Any?) {
        let result = lease.result; lease.result = nil; lease.task = nil; result?(value)
    }

    private func release(_ id: String) {
        guard let lease = leases.removeValue(forKey: id) else { return }
        lease.task?.cancel(); lease.task = nil
        let result = lease.result; lease.result = nil
        result?(FlutterError(code: "cancelled", message: "Relay replay lease was released.", details: nil))
        recorders[lease.recorder]?.release(leaseID: lease.native)
    }

    private func detach(_ id: String) {
        guard let owner = owners.removeValue(forKey: id) else { return }
        for key in leases.keys.filter({ leases[$0]?.attachment == id }) { release(key) }
        if let attachment = owner.attachment { recorders[owner.recorder]?.detach(attachmentID: attachment) }
    }

    private func clear(_ id: String) {
        for key in leases.keys.filter({ leases[$0]?.recorder == id }) { release(key) }
        recorders[id]?.clear()
    }

    private func destroy(_ id: String) {
        for key in owners.keys.filter({ owners[$0]?.recorder == id }) { detach(key) }
        clear(id); recorders.removeValue(forKey: id)?.destroy()
    }

    func reset() { for id in Array(recorders.keys) { destroy(id) } }
}
