import Foundation
import UIKit

@MainActor @objc(RelayReplayBridge)
public final class RelayReplayBridge: NSObject {
    private final class Owner {
        let recorder: String; let scope: String; let enabled: Bool
        var attachment: UUID?
        init(recorder: String, scope: String, enabled: Bool, attachment: UUID?) {
            self.recorder = recorder; self.scope = scope; self.enabled = enabled; self.attachment = attachment
        }
    }
    private final class Lease {
        let recorder: String; let attachment: String; let value: UUID
        var task: Task<Void, Never>?
        var reject: ((String, String, NSError?) -> Void)?
        init(recorder: String, attachment: String, value: UUID) { self.recorder = recorder; self.attachment = attachment; self.value = value }
    }
    private var recorders: [String: RelayVideoRecorder] = [:]
    private var owners: [String: Owner] = [:]
    private var leases: [String: Lease] = [:]
    private var invalidated = false
    private var ownershipObserver: NSObjectProtocol?
    public override init() {
        super.init()
        ownershipObserver = NotificationCenter.default.addObserver(forName: RelayVideoRecorder.ownershipAvailable, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.rebind() }
        }
    }
    deinit { if let ownershipObserver { NotificationCenter.default.removeObserver(ownershipObserver) } }
    private func rebind() {
        guard !invalidated else { return }
        for owner in owners.values where owner.enabled && owner.attachment == nil {
            guard let recorder = recorders[owner.recorder] else { continue }
            owner.attachment = recorder.attach(scope: owner.scope, enabled: owner.enabled)
            if owner.attachment != nil { recorder.setWindow(Self.window()) }
        }
    }
    private func object(_ json: String) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] }
    @objc public func create(_ json: String) -> String {
        guard !invalidated else { return "" }
        let fps = (object(json)?["fps"] as? NSNumber)?.intValue
        let id = UUID().uuidString.lowercased(); recorders[id] = RelayVideoRecorder(fps: fps); return id
    }
    @objc public func getCurrentFPS(_ id: String) -> Double {
        guard !invalidated else { return 0 }
        return Double(recorders[id]?.currentFPS ?? 0)
    }
    @objc public func attach(_ json: String) -> String {
        guard !invalidated, let value = object(json), let recorderID = value["recorderId"] as? String,
              let recorder = recorders[recorderID], let base = value["baseUrl"] as? String,
              let team = value["teamId"] as? String, let app = value["appId"] as? String else { return "" }
        let enabled = value["enabled"] as? Bool ?? false
        guard let data = try? JSONSerialization.data(withJSONObject: [base, team, app]) else { return "" }
        let scope = String(decoding: data, as: UTF8.self)
        let attachment = recorder.attach(scope: scope, enabled: enabled)
        if attachment != nil, enabled { recorder.setWindow(Self.window()) }
        let id = UUID().uuidString.lowercased(); owners[id] = Owner(recorder: recorderID, scope: scope, enabled: enabled, attachment: attachment); return id
    }
    @objc public func freeze(_ json: String) -> String {
        guard !invalidated, let value = object(json), let ownerID = value["attachmentId"] as? String,
              let owner = owners[ownerID], let recorder = recorders[owner.recorder], let submission = value["submissionId"] as? String else { return "" }
        if owner.attachment != nil, owner.enabled, value["allowed"] as? Bool == true { recorder.setWindow(Self.window()) }
        let frozen = recorder.freeze(attachmentID: owner.attachment ?? UUID(), submissionID: submission,
            isRetry: value["isRetry"] as? Bool ?? false, allowed: value["allowed"] as? Bool ?? false)
        let id = UUID().uuidString.lowercased(); leases[id] = Lease(recorder: owner.recorder, attachment: ownerID, value: frozen); return id
    }
    @objc public func preview(_ json: String) -> String {
        guard !invalidated, let ownerID = object(json)?["attachmentId"] as? String,
              let owner = owners[ownerID], let recorder = recorders[owner.recorder] else { return "" }
        let value = recorder.preview(attachmentID: owner.attachment ?? UUID(), window: Self.window())
        let id = UUID().uuidString.lowercased(); leases[id] = Lease(recorder: owner.recorder, attachment: ownerID, value: value); return id
    }
    @objc(materialize:resolve:reject:)
    public func materialize(_ id: String, resolve: @escaping (Any?) -> Void, reject: @escaping (String, String, NSError?) -> Void) {
        guard !invalidated, let lease = leases[id], lease.reject == nil, let recorder = recorders[lease.recorder] else { reject("E_REPLAY", "Replay lease is unavailable.", nil); return }
        lease.reject = reject
        lease.task = Task { [weak self] in
            do {
                let video = try await recorder.materialize(leaseID: lease.value)
                guard let self, self.leases[id] === lease, !Task.isCancelled else { return }
                var result: [String: Any] = ["width": video.width, "height": video.height, "byteSize": video.byteSize,
                    "durationMs": video.durationMs, "startedBeforeEventMs": video.startedBeforeEventMs, "endedBeforeEventMs": video.endedBeforeEventMs]
                if let url = video.url { result["uri"] = url.absoluteString }
                if let omitted = video.omitted { result["omitted"] = omitted }
                let data = try JSONSerialization.data(withJSONObject: result)
                lease.reject = nil; lease.task = nil; resolve(String(decoding: data, as: UTF8.self))
            } catch {
                guard let self, self.leases[id] === lease else { return }
                lease.reject = nil; lease.task = nil; reject("E_REPLAY", "Could not materialize replay.", nil)
            }
        }
    }
    @objc public func release(_ id: String) -> Bool {
        guard let lease = leases.removeValue(forKey: id) else { return true }
        lease.task?.cancel(); lease.task = nil
        lease.reject?("E_CANCELLED", "Replay lease was released.", nil); lease.reject = nil
        recorders[lease.recorder]?.release(leaseID: lease.value); return true
    }
    @objc public func detach(_ id: String) -> Bool {
        guard let owner = owners.removeValue(forKey: id) else { return true }
        for key in leases.keys.filter({ leases[$0]?.attachment == id }) { _ = release(key) }
        if let attachment = owner.attachment { recorders[owner.recorder]?.detach(attachmentID: attachment) }; return true
    }
    @objc public func clear(_ id: String) -> Bool {
        for key in leases.keys.filter({ leases[$0]?.recorder == id }) { _ = release(key) }
        recorders[id]?.clear(); return true
    }
    @objc public func destroy(_ id: String) -> Bool {
        for key in owners.keys.filter({ owners[$0]?.recorder == id }) { _ = detach(key) }
        _ = clear(id); recorders.removeValue(forKey: id)?.destroy(); return true
    }
    @objc public func invalidate() {
        invalidated = true
        if let ownershipObserver { NotificationCenter.default.removeObserver(ownershipObserver); self.ownershipObserver = nil }
        for id in Array(recorders.keys) { _ = destroy(id) }
    }
    private static func window() -> UIWindow? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.filter { $0.activationState == .foregroundActive }.flatMap(\.windows).filter(\.isKeyWindow)
        return windows.count == 1 ? windows[0] : nil
    }
}
