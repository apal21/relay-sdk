import Foundation
import UIKit

@MainActor
@objc(RelaySDKBridge)
public final class RelaySDKBridge: NSObject {
    private final class Operation {
        var reject: ((String, String, NSError?) -> Void)?
        var task: Task<Void, Never>?
        var files: Task<[Int], Error>?
        var file: URL?
        weak var window: UIWindow?
        init(reject: @escaping (String, String, NSError?) -> Void) { self.reject = reject }
    }
    private struct SnapshotOptions: Decodable {
        let operationId: String
        let appId: String
        let appVersion: String?
        let appBuild: String?
    }
    private struct CaptureOptions: Decodable { let operationId: String; let captureDeadline: Double }
    private struct UploadLimits: Decodable, Sendable { let maxFiles: Int; let maxFileBytes: Int; let maxTotalFileBytes: Int }
    private struct FileOptions: Decodable { let operationId: String; let attachmentURIs: [String]; let uploadLimits: UploadLimits }
    private var operations: [String: Operation] = [:]
    private var directory: URL?
    private var invalidated = false
    private var fileInspections = 0

    @objc public nonisolated func getAppId() -> String { Bundle.main.bundleIdentifier ?? "unknown" }

    @objc(collect:resolve:reject:)
    public func collect(_ json: String, resolve: @escaping (Any?) -> Void,
                        reject: @escaping (String, String, NSError?) -> Void) {
        do {
            guard !invalidated else { throw CancellationError() }
            let options = try JSONDecoder().decode(SnapshotOptions.self, from: Data(json.utf8))
            guard UUID(uuidString: options.operationId) != nil, operations[options.operationId] == nil else { throw CancellationError() }
            let operation = Operation(reject: reject)
            operation.window = Self.hostWindow()
            operations[options.operationId] = operation
            operation.task = Task { [weak self] in
                guard let self else { reject("E_CANCELLED", "Relay operation was cancelled.", nil); return }
                guard self.operations[options.operationId] === operation, !self.invalidated, !Task.isCancelled else { return }
                var snapshot = RelayNativeSupport.snapshot(window: operation.window, appID: options.appId, appVersion: options.appVersion, appBuild: options.appBuild)
                if let network = await Diagnostics.networkSnapshot(), case .object(var root) = snapshot,
                   case .object(var device)? = root["device"] {
                    device.merge(network) { _, value in value }; root["device"] = .object(device); snapshot = .object(root)
                }
                guard self.operations[options.operationId] === operation, !self.invalidated, !Task.isCancelled else { return }
                self.finish(operation, value: snapshot, resolve: resolve)
            }
        } catch { reject("E_RELAY", "Could not collect Relay diagnostics.", nil) }
    }
    @objc(inspectFiles:resolve:reject:)
    public func inspectFiles(_ json: String, resolve: @escaping (Any?) -> Void,
                             reject: @escaping (String, String, NSError?) -> Void) {
        do {
            let options = try JSONDecoder().decode(FileOptions.self, from: Data(json.utf8))
            guard !invalidated, let operation = operations[options.operationId], operation.reject == nil else { throw CancellationError() }
            guard fileInspections < 4 else { reject("E_BUSY", "Relay file processing is busy. Try again after the current work finishes.", nil); return }
            fileInspections += 1
            operation.reject = reject
            operation.task = Task { [weak self] in
                guard let self else { return }
                defer { self.fileInspections -= 1; operation.files = nil }
                guard self.operations[options.operationId] === operation, !Task.isCancelled else { return }
                do {
                    let work = Task.detached { try Self.attachmentSizes(options.attachmentURIs, limits: options.uploadLimits) }
                    operation.files = work
                    let sizes = try await work.value
                    guard self.operations[options.operationId] === operation, !self.invalidated, !Task.isCancelled else { return }
                    self.finish(operation, value: .object(["attachments": .array(sizes.map { .number(Double($0)) })]), resolve: resolve)
                } catch {
                    guard self.operations[options.operationId] === operation, !self.invalidated, !Task.isCancelled else { return }
                    operation.reject?("E_ATTACHMENTS", "Files must be readable local files with known sizes within the relay upload limits.", nil)
                    operation.reject = nil; operation.task = nil
                }
            }
        } catch { reject("E_ATTACHMENTS", "Could not inspect Relay files.", nil) }
    }
    nonisolated private static func attachmentSizes(_ uris: [String], limits: UploadLimits) throws -> [Int] {
        guard uris.count <= 1000, uris.count <= limits.maxFiles, limits.maxFiles >= 0, limits.maxFileBytes >= 0, limits.maxTotalFileBytes >= 0 else { throw CocoaError(.fileReadTooLarge) }
        guard uris.isEmpty || (limits.maxFiles > 0 && limits.maxFileBytes > 0 && limits.maxTotalFileBytes > 0) else { throw CocoaError(.fileReadTooLarge) }
        var total = 0
        return try uris.map { uri in
            try Task.checkCancellation()
            guard uri.count <= 8192, let url = URL(string: uri), url.isFileURL,
                  url.host == nil || url.host == "" || url.host == "localhost", url.query == nil, url.fragment == nil else { throw CocoaError(.fileReadUnsupportedScheme) }
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard values.isRegularFile == true, let size = values.fileSize, size >= 0, size <= limits.maxFileBytes, size <= limits.maxTotalFileBytes - total else { throw CocoaError(.fileReadTooLarge) }
            let handle = try FileHandle(forReadingFrom: url); try handle.close()
            total += size; return size
        }
    }

    @objc(capture:resolve:reject:)
    public func capture(_ json: String, resolve: @escaping (Any?) -> Void,
                        reject: @escaping (String, String, NSError?) -> Void) {
        do {
            let options = try JSONDecoder().decode(CaptureOptions.self, from: Data(json.utf8))
            guard !invalidated, let operation = operations[options.operationId], operation.reject == nil else { throw CancellationError() }
            operation.reject = reject
            operation.task = Task { [weak self] in
                guard let self, self.operations[options.operationId] === operation, !Task.isCancelled else { return }
                var descriptor = JSONValue.null
                let deadline = min(Date(timeIntervalSince1970: options.captureDeadline / 1000), Date().addingTimeInterval(5))
                if let window = operation.window, let screenshot = RelayNativeSupport.capture(window: window, deadline: deadline),
                   let folder = try? self.temporaryDirectory() {
                    let file = folder.appendingPathComponent(options.operationId).appendingPathExtension("png")
                    if (try? screenshot.data.write(to: file, options: [.atomic, .completeFileProtection])) != nil {
                        operation.file = file
                        descriptor = .object(["uri": .string(file.absoluteString), "mimeType": .string("image/png"),
                            "width": .number(Double(screenshot.width)), "height": .number(Double(screenshot.height)), "byteSize": .number(Double(screenshot.byteSize))])
                    }
                }
                self.finish(operation, value: descriptor, resolve: resolve)
            }
        } catch { reject("E_CANCELLED", "Relay capture was cancelled.", nil) }
    }
    private func finish(_ operation: Operation, value: JSONValue, resolve: (Any?) -> Void) {
        guard let encoded = try? JSONEncoder().encode(value) else {
            operation.reject?("E_RELAY", "Could not encode Relay diagnostics.", nil); operation.reject = nil; return
        }
        operation.reject = nil; operation.task = nil
        resolve(String(decoding: encoded, as: UTF8.self))
    }
    @objc(release:resolve:reject:)
    public func release(_ operationId: String, resolve: @escaping (Any?) -> Void, reject: @escaping (String, String, NSError?) -> Void) {
        releaseOperation(operationId); resolve(nil)
    }
    private func releaseOperation(_ id: String) {
        guard let operation = operations.removeValue(forKey: id) else { return }
        operation.task?.cancel(); operation.task = nil; operation.files?.cancel(); operation.files = nil
        if let file = operation.file { try? FileManager.default.removeItem(at: file) }; operation.file = nil
        operation.reject?("E_CANCELLED", "Relay operation was cancelled.", nil); operation.reject = nil
        if operations.isEmpty, let directory { try? FileManager.default.removeItem(at: directory); self.directory = nil }
    }
    @objc public func invalidate() {
        invalidated = true
        for id in Array(operations.keys) { releaseOperation(id) }
        if let directory { try? FileManager.default.removeItem(at: directory) }; directory = nil
    }
    private func temporaryDirectory() throws -> URL {
        if let directory { return directory }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("relay-rn-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        directory = folder; return folder
    }
    private static func hostWindow() -> UIWindow? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive }.flatMap(\.windows).filter(\.isKeyWindow)
        return windows.count == 1 ? windows[0] : nil
    }
}
