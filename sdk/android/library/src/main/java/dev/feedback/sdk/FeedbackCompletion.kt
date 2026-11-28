package dev.feedback.sdk

/**
 * Complete once from any thread. The host owns asynchronous work and its delivery policy.
 * Register [onCancel] to cancel that work when the user closes the draft or destroys the client.
 */
class FeedbackCompletion internal constructor(finish: (String?) -> Unit) {
    private enum class State { PENDING, COMPLETED, CANCELLED }
    private val lock = Any()
    private var state = State.PENDING
    private var finish: ((String?) -> Unit)? = finish
    private var cancelHook: (() -> Unit)? = null

    fun success() = complete(null)
    fun failure(message: String) = complete(message.ifBlank { "Could not submit feedback. Please try again." })

    fun onCancel(callback: () -> Unit) {
        val callNow = synchronized(lock) {
            when (state) {
                State.PENDING -> { cancelHook = callback; false }
                State.CANCELLED -> true
                State.COMPLETED -> false
            }
        }
        if (callNow) runCatching(callback)
    }

    private fun complete(error: String?) {
        val callback = synchronized(lock) {
            if (state != State.PENDING) null else {
                state = State.COMPLETED; cancelHook = null
                finish.also { finish = null }
            }
        }
        callback?.invoke(error)
    }

    internal fun cancel() {
        val callback = synchronized(lock) {
            if (state != State.PENDING) null else {
                state = State.CANCELLED
                finish = null
                cancelHook.also { cancelHook = null }
            }
        }
        callback?.let { runCatching(it) }
    }
}

/** Pure state used by the UI coordinator; report identity is owned by its draft, not an attempt. */
internal class SubmissionState {
    var pending: Boolean = false
        private set
    var error: String? = null
        private set

    fun begin(message: String): String? {
        if (pending) return null
        val trimmed = message.trim()
        if (trimmed.isEmpty()) { error = "Please enter your feedback."; return null }
        error = null; pending = true
        return trimmed
    }

    fun failed(message: String) { pending = false; error = message }
}
