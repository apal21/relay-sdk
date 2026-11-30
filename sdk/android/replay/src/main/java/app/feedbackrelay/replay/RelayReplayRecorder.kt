package app.feedbackrelay.replay

import android.app.Application
import android.app.Activity
import app.feedbackrelay.sdk.RelayReplayAttachment
import app.feedbackrelay.sdk.RelayReplayDestination
import app.feedbackrelay.sdk.RelayReplayLease
import app.feedbackrelay.sdk.RelayReplayProvider

/** Optional ten-second video replay. Null or invalid fps adapts from 1–5; valid fixed fps is 1–10. */
class RelayReplayRecorder(application: Application, fps: Int? = null) : RelayReplayProvider {
    private val capture = RelayReplayCapture(application, fps)
    val currentFps: Int? get() = capture.currentFps

    override fun attach(destination: RelayReplayDestination): RelayReplayAttachment {
        val attachment = capture.attach(destination)
        return object : RelayReplayAttachment by attachment {
            override fun accepted(lease: RelayReplayLease) { capture.deliver(lease) { id, media, job -> ReplayDelivery(destination).send(id, media, job) } }
        }
    }

    fun clear() = capture.clear()
    fun destroy() = capture.destroy()
    fun observe(activity: Activity) = capture.observe(activity)
    fun preview(callback: (RelayReplayMedia) -> Unit): AutoCloseable = capture.preview(callback)
}
