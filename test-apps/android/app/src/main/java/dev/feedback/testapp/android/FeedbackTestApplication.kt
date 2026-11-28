package dev.feedback.testapp.android

import android.app.Application
import android.os.Handler
import android.os.Looper
import dev.feedback.sdk.FeedbackClient
import dev.feedback.sdk.FeedbackConfiguration

class FeedbackTestApplication : Application() {
    enum class Mode { SUCCESS, FAIL_ONCE, WAIT_FOR_CANCEL }

    var mode = Mode.SUCCESS
    var screenshotEnabled = true
        private set
    var shakeEnabled = false
        private set
    var status = "No submissions yet."
        private set
    var lastReportJson = "Submit feedback to inspect its metadata here."
        private set
    lateinit var feedback: FeedbackClient
        private set

    private val handler = Handler(Looper.getMainLooper())
    private var observer: (() -> Unit)? = null
    private var reportId: String? = null
    private var attempts = 0

    override fun onCreate() {
        super.onCreate()
        feedback = FeedbackClient(this, FeedbackConfiguration(context = mapOf("source" to "android-test-app"))) { report, completion ->
            if (report.id != reportId) { reportId = report.id; attempts = 0 }
            val attempt = ++attempts
            val requestedMode = mode
            // toJson() deliberately includes only the screenshot descriptor, never its bytes.
            lastReportJson = report.toJson().toString(2)
            updateStatus("Attempt $attempt for ${report.id}: submitting locally…")

            val deliver = Runnable {
                if (requestedMode == Mode.FAIL_ONCE && attempt == 1) {
                    updateStatus("Attempt $attempt failed locally. Retry keeps this report ID.")
                    completion.failure("Simulated failure. Tap Submit again to retry.")
                } else {
                    updateStatus("Attempt $attempt succeeded locally. Nothing was uploaded.")
                    completion.success()
                }
            }
            completion.onCancel {
                handler.removeCallbacks(deliver)
                updateStatus("Attempt $attempt canceled. The pending callback was removed.")
            }
            if (requestedMode != Mode.WAIT_FOR_CANCEL) handler.postDelayed(deliver, 800)
        }
    }

    fun setScreenshotEnabled(enabled: Boolean) {
        screenshotEnabled = enabled
        feedback.setScreenshotEnabled(enabled)
    }

    fun setShakeEnabled(enabled: Boolean) {
        shakeEnabled = enabled
        feedback.setShakeEnabled(enabled)
    }

    fun observe(callback: () -> Unit) { observer = callback }
    fun stopObserving(callback: () -> Unit) { if (observer === callback) observer = null }
    fun showOpenFailure(message: String) { updateStatus(message) }

    private fun updateStatus(message: String) { status = message; observer?.invoke() }
}
