import UIKit
import Network

@MainActor
enum Diagnostics {
    static func snapshot(window: UIWindow) -> [String: JSONValue] {
        let device = UIDevice.current
        let bounds = window.bounds
        var result: [String: JSONValue] = [
            "osName": .string(device.systemName), "osVersion": .string(device.systemVersion),
            "model": .string(device.model), "manufacturer": .string("Apple"),
            "language": .string(Locale.preferredLanguages.first ?? Locale.current.identifier),
            "viewport": .object(["width": .number(Double(bounds.width)),
                                  "height": .number(Double(bounds.height)),
                                  "scale": .number(Double(window.screen.scale)),
                                  "orientation": .string(bounds.width > bounds.height ? "landscape" : "portrait")])
        ]
        let wasMonitoring = device.isBatteryMonitoringEnabled
        device.isBatteryMonitoringEnabled = true
        defer { device.isBatteryMonitoringEnabled = wasMonitoring }
        if device.batteryLevel >= 0 {
            result["batteryLevel"] = .number(Double(device.batteryLevel))
            let state: String
            switch device.batteryState {
            case .charging: state = "charging"
            case .full: state = "full"
            case .unplugged: state = "unplugged"
            default: state = "unknown"
            }
            result["batteryState"] = .string(state)
        }
        return result
    }

    static func networkType() async -> String? {
        let probe = NetworkProbe()
        return await withTaskCancellationHandler(operation: { await probe.run() }, onCancel: { probe.cancel() })
    }
}

/// Owns one short-lived path monitor; the lock gates the timeout, cancellation and path callbacks.
private final class NetworkProbe: @unchecked Sendable {
    private let lock = NSLock()
    private let monitor = NWPathMonitor()
    private var continuation: CheckedContinuation<String?, Never>?
    private var finished = false
    private let queue = DispatchQueue(label: "FeedbackSDK.network-snapshot")

    func run() async -> String? {
        await withCheckedContinuation { continuation in
            lock.lock()
            if finished { lock.unlock(); continuation.resume(returning: nil); return }
            self.continuation = continuation
            monitor.pathUpdateHandler = { [weak self] path in
                let type: String?
                if path.status == .unsatisfied { type = "none" }
                else if path.status != .satisfied { type = nil }
                else if path.usesInterfaceType(.wifi) { type = "wifi" }
                else if path.usesInterfaceType(.cellular) { type = "cellular" }
                else if path.usesInterfaceType(.wiredEthernet) { type = "ethernet" }
                else { type = "other" }
                self?.finish(type)
            }
            monitor.start(queue: queue)
            queue.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.finish(nil) }
            lock.unlock()
        }
    }

    func cancel() { finish(nil) }

    private func finish(_ value: String?) {
        lock.lock()
        guard !finished else { lock.unlock(); return }
        finished = true
        let continuation = self.continuation
        self.continuation = nil
        lock.unlock()
        monitor.pathUpdateHandler = nil
        monitor.cancel()
        continuation?.resume(returning: value)
    }
}
