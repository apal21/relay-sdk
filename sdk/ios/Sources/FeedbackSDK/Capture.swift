import UIKit

@MainActor
enum ScreenshotCapture {
    /// UIKit rendering is synchronous and cannot be preempted. Discard work exceeding the
    /// five-second deadline and cap resolution to avoid large full-resolution allocations.
    static func capture(window: UIWindow, deadline: Date) -> FeedbackScreenshot? {
        guard Date() < deadline, window.bounds.width > 0, window.bounds.height > 0,
              window.bounds.width.isFinite, window.bounds.height.isFinite else { return nil }
        let maxEdge: CGFloat = 1440
        let format = UIGraphicsImageRendererFormat()
        format.scale = min(window.screen.scale, maxEdge / max(window.bounds.width, window.bounds.height))
        format.opaque = true
        var rendered = false
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            rendered = window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        guard rendered, Date() < deadline, let data = image.pngData(), Date() < deadline,
              data.count <= 8 * 1024 * 1024, let cgImage = image.cgImage else { return nil }
        return FeedbackScreenshot(data: data, width: cgImage.width, height: cgImage.height)
    }
}
