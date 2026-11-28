import UIKit

/// Opt-in helper. The host explicitly chooses this class when creating its window.
/// Apps with an existing window subclass may forward motionEnded to handleShake(in:) instead.
@MainActor
open class FeedbackShakeWindow: UIWindow {
    public weak var feedbackClient: FeedbackClient?

    open override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        super.motionEnded(motion, with: event)
        if motion == .motionShake { feedbackClient?.handleShake(in: self) }
    }
}
