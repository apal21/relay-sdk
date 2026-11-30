import UIKit
import RelaySDK

/// Opt-in, app-window video replay. Keep one recorder for clients in the same backend/team/app.
@MainActor public final class RelayReplayRecorder: RelayReplayProvider {
    private let native: RelayVideoRecorder
    private var queued: [ReplayJob] = []
    private var active: (id: UUID, attachment: UUID, task: Task<Void, Never>)?
    private var scheduled = Set<UUID>()
    private var destroyed = false

    public init(fps: Int? = nil) { native = RelayVideoRecorder(fps: fps) }
    public func setWindow(_ window: UIWindow?) { native.setWindow(window) }

    public func attach(destination: RelayReplayDestination) -> (any RelayReplayAttachment)? {
        let id = native.attach(scope: destination.scope, enabled: destination.configuration.screenshotEnabled)
        return ReplayAttachment(owner: self, destination: destination, nativeID: id)
    }

    public func clear() {
        active?.task.cancel(); queued.removeAll()
        scheduled = Set(active.map { [$0.id] } ?? []); native.clear()
    }

    public func destroy() {
        guard !destroyed else { return }
        destroyed = true; clear(); native.destroy()
    }

    fileprivate func freeze(attachment: ReplayAttachment, submissionID: String, isRetry: Bool, allowed: Bool, window: UIWindow?) -> any RelayReplayLease {
        if attachment.nativeID != nil, attachment.destination.configuration.screenshotEnabled, allowed, let window { native.setWindow(window) }
        let id = native.freeze(attachmentID: attachment.nativeID ?? UUID(), submissionID: submissionID, isRetry: isRetry, allowed: allowed)
        return ReplayLease(owner: self, attachment: attachment.id, nativeID: id, submissionID: submissionID, destination: attachment.destination)
    }

    fileprivate func detach(id: UUID, nativeID: UUID?) {
        queued.removeAll { job in
            if job.attachment == id { native.release(leaseID: job.id); scheduled.remove(job.id); return true }; return false
        }
        if active?.attachment == id { active?.task.cancel() }
        if let nativeID { native.detach(attachmentID: nativeID) }
    }

    fileprivate func cancel(leaseID: UUID) { native.release(leaseID: leaseID) }

    fileprivate func enqueue(_ lease: ReplayLease) {
        guard !destroyed, scheduled.insert(lease.nativeID).inserted else { return }
        guard queued.count + (active == nil ? 0 : 1) < 4 else { scheduled.remove(lease.nativeID); native.release(leaseID: lease.nativeID); return }
        queued.append(ReplayJob(id: lease.nativeID, attachment: lease.attachment, submissionID: lease.submissionID, destination: lease.destination))
        pump()
    }

    private func pump() {
        guard !destroyed, active == nil, !queued.isEmpty else { return }
        let job = queued.removeFirst()
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            // The timer includes materialization and every HTTP step. A lease independently expires at 60 seconds.
            let deadline = min(self.native.deadline(leaseID: job.id) ?? .distantPast, Date().addingTimeInterval(30))
            let remaining = min(30, max(0, deadline.timeIntervalSinceNow))
            let timer = Task { try? await Task.sleep(nanoseconds: UInt64(remaining * 1_000_000_000)); if !Task.isCancelled, self.active?.id == job.id { self.active?.task.cancel() } }
            var succeeded = false
            defer {
                timer.cancel(); if succeeded { self.native.release(leaseID: job.id) }; self.scheduled.remove(job.id)
                if self.active?.id == job.id { self.active = nil; self.pump() }
            }
            do {
                guard remaining > 0 else { throw CancellationError() }
                let video: RelayRecordedVideo
                do { video = try await self.native.materialize(leaseID: job.id) }
                catch is CancellationError { throw CancellationError() }
                catch { video = RelayRecordedVideo(url: nil, omitted: "encoding-failed", width: 0, height: 0, byteSize: 0, durationMs: 0, startedBeforeEventMs: 0, endedBeforeEventMs: 0) }
                try Task.checkCancellation()
                try await ReplayUpload.send(video: video, submissionID: job.submissionID, destination: job.destination, deadline: deadline)
                succeeded = true
            } catch { /* Event acceptance is final. Media failures never change its receipt. */ }
        }
        active = (job.id, job.attachment, task)
    }
}

private struct ReplayJob {
    let id: UUID
    let attachment: UUID
    let submissionID: String
    let destination: RelayReplayDestination
}

@MainActor private final class ReplayAttachment: RelayReplayAttachment {
    let id = UUID()
    let owner: RelayReplayRecorder
    let destination: RelayReplayDestination
    let nativeID: UUID?
    private var detached = false
    init(owner: RelayReplayRecorder, destination: RelayReplayDestination, nativeID: UUID?) {
        self.owner = owner; self.destination = destination; self.nativeID = nativeID
    }
    deinit {
        let owner = owner, id = id, nativeID = nativeID
        Task { @MainActor in owner.detach(id: id, nativeID: nativeID) }
    }
    func freeze(submissionID: String, isRetry: Bool, allowed: Bool, window: UIWindow?) -> any RelayReplayLease {
        owner.freeze(attachment: self, submissionID: submissionID, isRetry: isRetry, allowed: allowed && !detached, window: window)
    }
    func detach() { guard !detached else { return }; detached = true; owner.detach(id: id, nativeID: nativeID) }
}

@MainActor private final class ReplayLease: RelayReplayLease {
    weak var owner: RelayReplayRecorder?
    let attachment: UUID
    let nativeID: UUID
    let submissionID: String
    let destination: RelayReplayDestination
    private var cancelled = false
    init(owner: RelayReplayRecorder, attachment: UUID, nativeID: UUID, submissionID: String, destination: RelayReplayDestination) {
        self.owner = owner; self.attachment = attachment; self.nativeID = nativeID; self.submissionID = submissionID; self.destination = destination
    }
    func accepted() { if !cancelled { owner?.enqueue(self) } }
    func cancel() { cancelled = true; owner?.cancel(leaseID: nativeID) }
}
