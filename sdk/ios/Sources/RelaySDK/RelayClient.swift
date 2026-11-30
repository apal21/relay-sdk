import UIKit

/// A data-only sender. The application owns all UI and retry decisions.
@MainActor
public final class RelayClient {
    private let configuration: RelayConfiguration
    private let delivery: RelayDelivery
    private var context: [String: JSONValue]
    private var operations: [UUID: Task<RelayReceipt, Error>] = [:]
    private var destroyed = false
    private struct SubmissionSnapshot {
        let context: [String: JSONValue]
        let invokedAt: String
        let metadata: JSONValue
    }

    public convenience init(configuration: RelayConfiguration) {
        self.init(configuration: configuration, session: RelayDelivery.makeSession(timeout: configuration.requestTimeout))
    }

    init(configuration: RelayConfiguration, session: URLSession) {
        self.context = configuration.context
        var configuration = configuration
        configuration.context = [:]
        self.configuration = configuration
        self.delivery = RelayDelivery(configuration: configuration, session: session)
    }

    deinit { delivery.session.invalidateAndCancel() }

    public func setContext(_ context: [String: JSONValue]) throws {
        guard !destroyed else { throw RelaySendError(.destroyed, "This Relay client has been destroyed.") }
        try StrictJSON.validate(.object(context), code: .invalidOptions)
        self.context = context
    }

    public func clearContext() { context = [:] }

    public func send(data: JSONValue, from window: UIWindow? = nil,
                     options: RelaySendOptions = .init()) async throws -> RelayReceipt {
        try await send(data: data as Any, from: window, options: options)
    }

    public func send(data: Any?, from window: UIWindow? = nil,
                     options: RelaySendOptions = .init()) async throws -> RelayReceipt {
        guard !destroyed else {
            throw RelaySendError(.destroyed, "This Relay client has been destroyed.",
                                 submissionID: options.submissionID ?? UUID().uuidString.lowercased())
        }
        let snapshot = snapshot(window: window, options: options)
        return try await begin(input: data ?? NSNull(), window: window, options: options, snapshot: snapshot)
    }

    public func destroy() {
        destroyed = true; context = [:]
        for task in operations.values { task.cancel() }
        operations.removeAll(); delivery.session.invalidateAndCancel()
    }

    private func snapshot(window: UIWindow?, options: RelaySendOptions) -> SubmissionSnapshot {
        let context = options.context ?? context
        let invokedAt = ISO8601DateFormatter().string(from: Date())
        let metadata = RelayNativeSupport.snapshot(window: window, appID: configuration.appID, appVersion: configuration.appVersion, appBuild: configuration.appBuild)
        return SubmissionSnapshot(context: context, invokedAt: invokedAt, metadata: metadata)
    }

    private func begin(input: Any, window: UIWindow?, options: RelaySendOptions,
                       snapshot: SubmissionSnapshot) async throws -> RelayReceipt {
        let submissionID = options.submissionID ?? UUID().uuidString.lowercased()
        do {
            guard !destroyed else { throw RelaySendError(.destroyed, "This Relay client has been destroyed.") }
            guard UUID(uuidString: submissionID) != nil else { throw RelaySendError(.invalidOptions, "submissionID must be a UUID. Reuse it only when retrying the same submission.") }
            try Task.checkCancellation()
            guard operations.count < 4 else { throw RelaySendError(.busy, "Four submissions are already active. Wait for one to finish.") }
            let form = input as? RelayFormData
            let data: JSONValue?
            let kind: String
            if let form { try form.validateStructure(); data = nil; kind = "data" }
            else if let value = try StrictJSON.value(input) { data = value; kind = "data" }
            else {
                let diagnostic = RelayDiagnostic.snapshot(input)
                data = .object(["type": .string(diagnostic.type), "value": diagnostic.value, "truncated": .bool(diagnostic.truncated)])
                kind = "diagnostic"
            }
            guard !destroyed else { throw RelaySendError(.destroyed, "This Relay client has been destroyed.") }
            try StrictJSON.validate(.object(snapshot.context), code: .invalidOptions)
            guard case .object(let metadata) = snapshot.metadata else { preconditionFailure("Native snapshot is an object") }
            var envelope = RelayEnvelope(submissionId: submissionID, invokedAt: snapshot.invokedAt, kind: kind,
                                         data: data, app: metadata["app"]!, device: metadata["device"]!, context: snapshot.context)
            guard try JSONEncoder().encode(envelope).count <= 128 * 1024 else { throw RelaySendError(.invalidData, "Submission exceeds 128 KiB.") }
            let token = UUID()
            let task = Task<RelayReceipt, Error> { @MainActor [configuration, delivery] in
                try Task.checkCancellation()
                let settings = try await delivery.loadConfiguration()
                guard settings.enabled else { throw RelaySendError(.disabled, "This relay is disabled.") }
                try Task.checkCancellation()
                let form = try await form?.prepared(limits: settings.uploadLimits)
                try Task.checkCancellation()
                if configuration.screenshotEnabled, settings.screenshotEnabled, options.screenshotEnabled != false, let window {
                    // Capture is serialized on the main actor. The deadline includes any queued main-actor work.
                    let deadline = Date().addingTimeInterval(5)
                    await Task.yield()
                    try Task.checkCancellation()
                    envelope.screenshot = RelayNativeSupport.capture(window: window, deadline: deadline)
                }
                if let network = await Diagnostics.networkSnapshot(), case .object(var device) = envelope.device {
                    device.merge(network) { _, new in new }
                    envelope = RelayEnvelope(submissionId: envelope.submissionId, invokedAt: envelope.invokedAt, kind: envelope.kind,
                                             data: envelope.data, app: envelope.app, device: .object(device), context: envelope.context, screenshot: envelope.screenshot)
                }
                try Task.checkCancellation()
                guard try JSONEncoder().encode(envelope).count <= 128 * 1024 else { throw RelaySendError(.invalidData, "Submission exceeds 128 KiB.") }
                return try await delivery.submit(envelope, form: form)
            }
            operations[token] = task
            defer { operations.removeValue(forKey: token) }
            return try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled {
                throw RelaySendError(.cancelled, "Submission cancelled. It may already have reached the server; retry with the same submissionID.", submissionID: submissionID)
            }
            if let error = error as? RelaySendError { throw RelaySendError(error.code, error.message, submissionID: submissionID) }
            throw RelaySendError(.delivery, "Could not deliver the submission. Retry with the same submissionID.", submissionID: submissionID)
        }
    }
}
