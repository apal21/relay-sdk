import Flutter
import Foundation
import CoreFoundation
import UIKit

@objc(FeedbackrelayPlugin)
public final class FeedbackrelayPlugin: NSObject, FlutterPlugin {
    private weak var registrar: FlutterPluginRegistrar?
    @MainActor private var operations: RelayFlutterOperations?
    @MainActor private var invalidated = false

    private init(registrar: FlutterPluginRegistrar) { self.registrar = registrar; super.init() }

    public static func register(with registrar: FlutterPluginRegistrar) {
        let plugin = FeedbackrelayPlugin(registrar: registrar)
        let channel = FlutterMethodChannel(name: "app.feedbackrelay/sdk", binaryMessenger: registrar.messenger())
        registrar.addMethodCallDelegate(plugin, channel: channel)
        registrar.publish(plugin)
    }

    public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
        Task { @MainActor [weak self] in
            guard let self, !self.invalidated else {
                result(FlutterError(code: "cancelled", message: "Relay native runtime is unavailable.", details: nil)); return
            }
            let operations = self.operations ?? RelayFlutterOperations(window: { [weak registrar = self.registrar] in
                registrar?.viewController?.viewIfLoaded?.window
            })
            self.operations = operations
            operations.handle(call.method, arguments: call.arguments as? [String: Any] ?? [:], result: result)
        }
    }

    public func detachFromEngine(for registrar: FlutterPluginRegistrar) {
        Task { @MainActor in self.invalidated = true; self.operations?.reset(); self.operations = nil }
    }
}

@MainActor
private final class RelayFlutterOperations {
    private final class Operation {
        var result: FlutterResult?
        var task: Task<Void, Never>?
        var inspection: Task<[FileRecord], Error>?
        var file: URL?
        weak var window: UIWindow?
        init(result: @escaping FlutterResult, window: UIWindow?) { self.result = result; self.window = window }
    }
    private struct Limits: Sendable { let files: Int; let fileBytes: Int; let totalBytes: Int }
    private struct FileRecord: Sendable { let uri: String; let byteSize: Int }
    private var operations: [String: Operation] = [:]
    private var directory: URL?
    private var inspections = 0
    private let window: () -> UIWindow?

    init(window: @escaping () -> UIWindow?) { self.window = window }

    func handle(_ method: String, arguments: [String: Any], result: @escaping FlutterResult) {
        if method == "reset" { reset(); result(nil); return }
        guard let id = arguments["operationId"] as? String, UUID(uuidString: id) != nil else {
            result(FlutterError(code: "invalid-options", message: "Relay requires a valid operation ID.", details: nil)); return
        }
        if method == "release" { release(id); result(nil); return }
        if method == "collect" {
            guard operations[id] == nil else {
                result(FlutterError(code: "busy", message: "Relay operation already exists.", details: nil)); return
            }
            let operation = Operation(result: result, window: window()); operations[id] = operation
            operation.task = Task { [weak self] in
                guard let self, self.operations[id] === operation, !Task.isCancelled else { return }
                var snapshot = RelayNativeSupport.snapshot(window: operation.window, appID: arguments["appId"] as? String,
                    appVersion: arguments["appVersion"] as? String, appBuild: arguments["appBuild"] as? String)
                if let network = await Diagnostics.networkSnapshot(), case .object(var root) = snapshot,
                   case .object(var device)? = root["device"] {
                    device.merge(network) { _, value in value }; root["device"] = .object(device); snapshot = .object(root)
                }
                guard self.operations[id] === operation, !Task.isCancelled else { return }
                do { self.finish(operation, try JSONSerialization.jsonObject(with: JSONEncoder().encode(snapshot))) }
                catch { self.finish(operation, FlutterError(code: "delivery", message: "Could not collect Relay diagnostics.", details: nil)) }
            }
            return
        }
        guard let operation = operations[id], operation.result == nil else {
            result(FlutterError(code: "cancelled", message: "Relay operation is unavailable or busy.", details: nil)); return
        }
        if method == "capture" {
            guard operation.file == nil else {
                result(FlutterError(code: "busy", message: "Relay capture already exists.", details: nil)); return
            }
            guard let milliseconds = arguments["deadlineMs"] as? NSNumber, milliseconds.doubleValue.isFinite else { result(nil); return }
            let deadline = min(Date(timeIntervalSince1970: milliseconds.doubleValue / 1000), Date().addingTimeInterval(5))
            guard let window = operation.window, self.window() === window,
                  let screenshot = RelayNativeSupport.capture(window: window, deadline: deadline) else { result(nil); return }
            var created: URL?
            do {
                let folder = try temporaryDirectory()
                let file = folder.appendingPathComponent("\(UUID().uuidString).png")
                created = file
                try screenshot.data.write(to: file, options: .atomic)
                guard Date() < deadline else { try? FileManager.default.removeItem(at: file); result(nil); return }
                operation.file = file
                result(["uri": file.absoluteString, "mimeType": screenshot.mimeType, "width": screenshot.width,
                        "height": screenshot.height, "byteSize": screenshot.byteSize])
            } catch { if let created { try? FileManager.default.removeItem(at: created) }; result(nil) }
            return
        }
        if method == "inspectFiles" {
            guard inspections < 4 else {
                result(FlutterError(code: "busy", message: "Relay file inspection is busy.", details: nil)); return
            }
            guard let uris = arguments["uris"] as? [String], let values = arguments["uploadLimits"] as? [String: Any],
                  let files = Self.limit(values["maxFiles"]), let fileBytes = Self.limit(values["maxFileBytes"]),
                  let totalBytes = Self.limit(values["maxTotalFileBytes"]) else {
                result(FlutterError(code: "invalid-data", message: "Relay requires valid files and local upload limits.", details: nil)); return
            }
            inspections += 1; operation.result = result
            operation.task = Task { [weak self] in
                guard let self else { return }
                defer { self.inspections -= 1; operation.inspection = nil }
                guard self.operations[id] === operation, !Task.isCancelled else { return }
                do {
                    let task = Task.detached { try Self.inspect(uris, limits: Limits(files: files, fileBytes: fileBytes, totalBytes: totalBytes)) }
                    operation.inspection = task
                    let files = try await task.value
                    guard self.operations[id] === operation, !Task.isCancelled else { return }
                    self.finish(operation, files.map { ["uri": $0.uri, "byteSize": $0.byteSize] as [String: Any] })
                } catch {
                    guard self.operations[id] === operation, !Task.isCancelled else { return }
                    self.finish(operation, FlutterError(code: "invalid-data", message: "Files must be readable local files within the upload limits.", details: nil))
                }
            }
            return
        }
        result(FlutterMethodNotImplemented)
    }

    private func finish(_ operation: Operation, _ value: Any?) {
        let result = operation.result; operation.result = nil; operation.task = nil; result?(value)
    }

    func reset() { for id in Array(operations.keys) { release(id) } }

    private func release(_ id: String) {
        guard let operation = operations.removeValue(forKey: id) else { return }
        operation.task?.cancel(); operation.task = nil; operation.inspection?.cancel(); operation.inspection = nil
        if let file = operation.file { try? FileManager.default.removeItem(at: file) }; operation.file = nil
        let result = operation.result; operation.result = nil
        result?(FlutterError(code: "cancelled", message: "Relay operation was released.", details: nil))
        if operations.isEmpty, let directory { try? FileManager.default.removeItem(at: directory); self.directory = nil }
    }

    private func temporaryDirectory() throws -> URL {
        if let directory { return directory }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("relay-flutter-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true); directory = folder; return folder
    }

    private static func limit(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let value = number.doubleValue
        return value.isFinite && value >= 0 && value <= 9_007_199_254_740_991 && value.rounded(.down) == value ? Int(value) : nil
    }

    nonisolated private static func inspect(_ uris: [String], limits: Limits) throws -> [FileRecord] {
        guard uris.count <= min(1000, limits.files), uris.isEmpty || limits.fileBytes > 0 && limits.totalBytes > 0 else { throw CocoaError(.fileReadTooLarge) }
        var total = 0
        return try uris.map { uri in
            try Task.checkCancellation()
            guard uri.count <= 8192, let url = URL(string: uri), url.isFileURL,
                  url.host == nil || url.host == "" || url.host == "localhost", url.query == nil, url.fragment == nil else { throw CocoaError(.fileReadUnsupportedScheme) }
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard values.isRegularFile == true, let size = values.fileSize, size >= 0,
                  size <= limits.fileBytes, size <= limits.totalBytes - total else { throw CocoaError(.fileReadTooLarge) }
            let handle = try FileHandle(forReadingFrom: url); try handle.close()
            total += size; return FileRecord(uri: uri, byteSize: size)
        }
    }
}
