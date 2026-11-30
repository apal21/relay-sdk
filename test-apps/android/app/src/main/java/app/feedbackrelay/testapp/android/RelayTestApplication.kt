package app.feedbackrelay.testapp.android

import android.app.Activity
import android.app.Application
import android.os.Handler
import android.os.Looper
import app.feedbackrelay.sdk.RelayClient
import app.feedbackrelay.sdk.RelayConfiguration
import app.feedbackrelay.sdk.RelayFormData
import app.feedbackrelay.sdk.RelayOperation
import app.feedbackrelay.sdk.RelayReceipt
import app.feedbackrelay.sdk.RelaySendException
import app.feedbackrelay.sdk.RelaySendOptions
import app.feedbackrelay.replay.RelayReplayRecorder
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

class RelayTestApplication : Application() {
    var teamId = "local-team"
        private set
    var publishableKey = "pk_local_test"
        private set
    var serverUrl = "http://127.0.0.1:8787"
        private set
    var relayId = "contact"
        private set
    var secureWindow = false
    var replayEnabled = false
        private set
    var replayFps: Int? = null
        private set
    var status = "Ready to send synthetic data."
        private set
    var lastResultJson = "Send data, then read the test server's submissions."
        private set
    var pending = false
        private set
    lateinit var relay: RelayClient
        private set
    val canRetry get() = retry != null && !pending

    private data class Request(
        val relayId: String,
        val data: Any?,
        val screenshotEnabled: Boolean,
        val context: Map<String, Any?>,
        val summary: String,
    )
    private data class Retry(val request: Request, val submissionId: String)
    private var retry: Retry? = null
    private var storedContext: Map<String, Any?> = emptyMap()
    private var activeOperation: RelayOperation? = null
    private var generation = 0
    private var sendNumber = 0
    private val handler = Handler(Looper.getMainLooper())
    private var observer: (() -> Unit)? = null
    private var recorder: RelayReplayRecorder? = null

    override fun onCreate() {
        super.onCreate()
        connect(teamId, publishableKey, serverUrl)
    }

    fun connect(team: String, key: String, baseUrl: String, selectedRelayId: String = relayId,
                enableReplay: Boolean = replayEnabled, fpsText: String? = null): Boolean {
        var candidateRecorder: RelayReplayRecorder? = null
        return try {
            val nextTeam = team.trim()
            val nextKey = key.trim()
            val nextUrl = baseUrl.trim().trimEnd('/')
            val nextRelayId = selectedRelayId.trim()
            val initialContext = demoContext()
            val nextFps = if (fpsText == null) replayFps else if (fpsText.trim() == "auto") null else fpsText.trim().toInt()
            require(nextFps == null || nextFps in 1..10) { "Use auto or a whole FPS from 1 to 10." }
            candidateRecorder = if (enableReplay) RelayReplayRecorder(this, fps = nextFps) else null
            val candidate = RelayClient(this, RelayConfiguration(
                teamId = nextTeam,
                relayId = nextRelayId,
                publishableKey = nextKey,
                baseUrl = nextUrl,
                context = initialContext,
                replay = candidateRecorder,
            ))
            generation++
            if (this::relay.isInitialized) relay.destroy()
            recorder?.destroy(); recorder = candidateRecorder
            relay = candidate
            replayEnabled = enableReplay; replayFps = nextFps
            storedContext = initialContext
            teamId = nextTeam; publishableKey = nextKey; serverUrl = nextUrl; relayId = nextRelayId
            activeOperation = null; pending = false; retry = null
            updateStatus(if (enableReplay) "Ready for relay $relayId. Replay keeps the last 10 seconds; move or scroll before sending." else "Ready for relay $relayId. Replay is off.")
            true
        } catch (error: Exception) {
            candidateRecorder?.destroy()
            updateStatus(error.message ?: "Could not configure Relay.")
            false
        }
    }

    fun sendExample(activity: Activity?, kind: Int, screenshotEnabled: Boolean, overrideContext: Boolean,
                    selectedRelayId: String = relayId, retryLast: Boolean = false) {
        if (selectedRelayId.trim() != relayId) {
            if (!connect(teamId, publishableKey, serverUrl, selectedRelayId)) return
            if (retryLast) {
                updateStatus("Ready for relay $relayId. The previous relay's retry was cleared; send new data.")
                return
            }
        }
        if (pending) { updateStatus("Cancel or finish the current send first."); return }
        val saved = if (retryLast) retry else null
        if (retryLast && saved == null) { updateStatus("No failed submission to retry."); return }
        val request = saved?.request?.let { it.copy(screenshotEnabled = it.screenshotEnabled && screenshotEnabled) }
            ?: request(kind, screenshotEnabled, overrideContext)
        val client = relay
        val version = generation
        val number = ++sendNumber
        retry = null; pending = true
        lastResultJson = request.summary
        updateStatus(if (saved == null) "Sending to ${request.relayId}…" else "Retrying ${saved.submissionId} with its original data and relay ID…")
        val options = RelaySendOptions(
            submissionId = saved?.submissionId,
            context = request.context,
            screenshotEnabled = request.screenshotEnabled,
        )
        var completed = false
        val complete: (Result<RelayReceipt>) -> Unit = complete@{ result ->
            completed = true
            if (generation != version || relay !== client || sendNumber != number) return@complete
            activeOperation = null; pending = false
            result.fold({ receipt ->
                lastResultJson = JSONObject().put("id", receipt.id).put("submissionId", receipt.submissionId)
                    .put("receivedAt", receipt.receivedAt).toString(2)
                updateStatus("Accepted by the service: ${receipt.submissionId}.")
            }, { error ->
                if (error is RelaySendException) retry = Retry(request, error.submissionId)
                updateStatus(if (error is RelaySendException) "${error.code}: ${error.message}" else error.message ?: "The send was cancelled or failed.")
            })
        }
        try {
            val operation = client.send(request.data, activity, options, complete)
            if (!completed && generation == version && sendNumber == number) {
                activeOperation = operation
                updateStatus("Sending ${operation.submissionId} to ${request.relayId}…")
            }
        } catch (error: Exception) { complete(Result.failure(error)) }
    }

    fun cancel() {
        val operation = activeOperation
        if (operation == null) updateStatus("No send is waiting to be cancelled.")
        else operation.cancel()
    }

    fun clearReplay() { recorder?.clear(); updateStatus(if (recorder == null) "Replay is off." else "Replay history cleared.") }
    fun destroyReplay() { recorder?.destroy(); updateStatus("Replay recorder destroyed. Data still sends; Apply connection creates a new recorder.") }
    fun destroyClient() {
        generation++; if (this::relay.isInitialized) relay.destroy()
        activeOperation = null; pending = false; retry = null
        updateStatus("Client destroyed. Apply connection to create another.")
    }

    private fun request(kind: Int, screenshotEnabled: Boolean, overrideContext: Boolean): Request {
        val data: Any? = when (kind) {
            1 -> "Synthetic feedback from Android"
            2 -> IllegalStateException("Synthetic checkout failure", IllegalArgumentException("Synthetic cause"))
            3 -> linkedMapOf<String, Any?>("screen" to "checkout", "password" to "synthetic-secret").apply { put("self", this) }
            4 -> RelayFormData()
                .append("message", "Synthetic Android feedback")
                .append("tag", "android")
                .append("tag", "synthetic")
                .append("attachment", byteArrayOf(82, 101, 108, 97, 121, 10), filename = "sample.txt", contentType = "text/plain")
            else -> linkedMapOf(
                "screen" to "checkout",
                "count" to 0,
                "enabled" to false,
                "empty" to null,
                "items" to listOf(0, false, null, "sample", mapOf("amount" to 12.5)),
                "customer" to mapOf("name" to "Synthetic demo", "returning" to false),
            )
        }
        val summary = when (kind) {
            1 -> "JSON string: Synthetic feedback from Android"
            2 -> "Error: IllegalStateException with a synthetic cause. Relay detects diagnostic data automatically."
            3 -> "Object: self-reference and a synthetic password key. Relay detects diagnostic data automatically."
            4 -> "Multipart: message, repeated tag fields (android, synthetic), and sample.txt (text/plain, 6 bytes)."
            else -> JSONObject(data as Map<*, *>).toString(2)
        }
        return Request(relayId.trim(), data, screenshotEnabled,
            if (overrideContext) mapOf("source" to "android-test-app", "scope" to "one-send") else storedContext.toMap(), summary)
    }

    fun readServerSubmissions() {
        val version = generation
        val base = serverUrl
        thread(isDaemon = true, name = "RelayTestSubmissions") {
            val text = try {
                val request = URL("$base/_test/submissions").openConnection() as HttpURLConnection
                request.connectTimeout = 3000; request.readTimeout = 3000
                try {
                    if (request.responseCode != 200) throw IllegalStateException("Test server returned ${request.responseCode}.")
                    request.inputStream.bufferedReader().use { JSONObject(it.readText()).toString(2) }
                } finally { request.disconnect() }
            } catch (error: Exception) { error.message ?: "Could not reach the test server." }
            handler.post {
                if (version == generation) {
                    lastResultJson = text
                    updateStatus("Test server submissions and request history shown below.")
                }
            }
        }
    }

    fun contextAction(action: String) {
        try {
            when (action) {
                "clear" -> { relay.clearContext(); storedContext = emptyMap() }
                "invalid" -> relay.setContext(mapOf("bad" to Double.NaN))
                else -> { val next = demoContext(); relay.setContext(next); storedContext = next }
            }
            updateStatus(if (action == "invalid") "Unexpected: non-finite context was accepted." else "Context updated for future sends.")
        } catch (error: IllegalArgumentException) {
            updateStatus(if (action == "invalid") "Non-finite context rejected (expected)." else error.message ?: "Context rejected.")
        }
    }

    fun observe(callback: () -> Unit) { observer = callback }
    fun stopObserving(callback: () -> Unit) { if (observer === callback) observer = null }
    private fun demoContext(): Map<String, Any?> = mapOf("source" to "android-test-app", "userId" to "synthetic-demo-user")
    private fun updateStatus(message: String) { status = message; observer?.invoke() }
}
