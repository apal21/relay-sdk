package dev.feedback.example

import android.app.Application
import android.os.Handler
import android.os.Looper
import dev.feedback.sdk.FeedbackClient
import dev.feedback.sdk.FeedbackConfiguration

class ExampleApplication : Application() {
    enum class Outcome { SUCCESS, FAILURE, WAIT_FOR_CANCEL }
    var outcome = Outcome.SUCCESS
    var onResultChanged: (() -> Unit)? = null
    var lastResult = "No submissions yet."
        set(value) { field = value; onResultChanged?.invoke() }
    lateinit var feedback: FeedbackClient
        private set
    override fun onCreate() {
        super.onCreate()
        val handler = Handler(Looper.getMainLooper())
        feedback = FeedbackClient(this, FeedbackConfiguration(context = mapOf("source" to "local-example"))) { report, completion ->
            val requestedOutcome = outcome
            lastResult = "Received report ${report.id}; screenshot: ${report.screenshot != null}."
            val task = Runnable {
                when (requestedOutcome) {
                    Outcome.SUCCESS -> { lastResult = "Local handler succeeded."; completion.success() }
                    Outcome.FAILURE -> { lastResult = "Local handler failed; draft can retry."; completion.failure("Example failure. Your draft is still here; try again or Close.") }
                    Outcome.WAIT_FOR_CANCEL -> Unit
                }
            }
            completion.onCancel {
                handler.removeCallbacks(task)
                lastResult = "Local handler cancelled when the feedback form closed."
            }
            if (requestedOutcome != Outcome.WAIT_FOR_CANCEL) handler.postDelayed(task, 600)
        }
    }
}
