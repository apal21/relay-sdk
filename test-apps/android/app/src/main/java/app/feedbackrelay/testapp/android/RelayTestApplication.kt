package app.feedbackrelay.testapp.android

import android.app.Activity
import android.app.Application
import android.os.Handler
import android.os.Looper
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import app.feedbackrelay.sdk.RelayClient
import app.feedbackrelay.sdk.RelayConfiguration
import app.feedbackrelay.sdk.RelayFormData
import app.feedbackrelay.sdk.RelayOperation
import app.feedbackrelay.sdk.RelayReceipt
import app.feedbackrelay.sdk.RelaySendException
import app.feedbackrelay.sdk.RelaySendOptions
import app.feedbackrelay.replay.RelayReplayRecorder
import app.feedbackrelay.replay.RelayReplayMedia
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.lang.ref.WeakReference
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.Future
import kotlin.math.roundToInt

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
    val currentReplayFps: Int? get() = recorder?.currentFps
    var status = "Ready to send synthetic data."
        private set
    var lastResultJson = "No delivery result yet."
        private set
    val collectedJson get() = if (collected.isEmpty()) "No data collected yet." else collected.joinToString("\n\n")
    var batteryText = "Unavailable"
        private set
    var previewFile: File? = null
        private set
    var previewStatus = "Replay preview is off."
        private set
    var previewPending = false
        private set
    var screenshot: Bitmap? = null
        private set
    var screenshotStatus = "No screenshot collected yet."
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
    )
    private data class Retry(val request: Request, val submissionId: String)
    private var retry: Retry? = null
    private var storedContext: Map<String, Any?> = emptyMap()
    private var activeOperation: RelayOperation? = null
    private var generation = 0
    private var sendNumber = 0
    private val collected = ArrayDeque<String>()
    private var observer: (() -> Unit)? = null
    private var recorder: RelayReplayRecorder? = null
    private var foreground = WeakReference<Activity>(null)
    private val main = Handler(Looper.getMainLooper())
    private val previewWorker = ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(2),
        { task -> Thread(task, "RelayLocalPreview").apply { isDaemon = true } }).apply { allowCoreThreadTimeOut(true) }
    @Volatile private var previewVersion = 0
    @Volatile private var previewInput: InputStream? = null
    private var previewWork: Future<*>? = null
    private var borrowed: RelayReplayMedia? = null
    private var previewCancellation: AutoCloseable? = null
    @Volatile private var screenshotVersion = 0
    private var screenshotWork: Future<*>? = null

    override fun onCreate() {
        super.onCreate()
        previewWorker.execute { File(cacheDir, "relay-local-preview").listFiles()?.forEach { it.delete() } }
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
            val configuration = RelayConfiguration(
                teamId = nextTeam,
                relayId = nextRelayId,
                publishableKey = nextKey,
                baseUrl = nextUrl,
                context = initialContext,
            )
            val validated = RelayClient(this, configuration)
            generation++
            clearPreview(); clearScreenshot()
            if (this::relay.isInitialized) relay.destroy()
            recorder?.destroy()
            candidateRecorder = if (enableReplay) RelayReplayRecorder(this, fps = nextFps) else null
            recorder = candidateRecorder
            relay = if (candidateRecorder == null) validated else {
                validated.destroy()
                RelayClient(this, configuration.copy(replay = candidateRecorder))
            }
            foreground.get()?.let { recorder?.observe(it) }
            replayEnabled = enableReplay; replayFps = nextFps
            screenshotStatus = if (enableReplay) "Replay is selected; no PNG is captured." else "No screenshot collected yet."
            storedContext = initialContext
            teamId = nextTeam; publishableKey = nextKey; serverUrl = nextUrl; relayId = nextRelayId
            activeOperation = null; pending = false; retry = null
            collected.clear(); lastResultJson = "No delivery result yet."; batteryText = "Unavailable"
            previewStatus = if (enableReplay) "Recording locally. Move or scroll, then preview without sending." else "Replay preview is off."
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
        clearScreenshot()
        if (replayEnabled) {
            if (saved == null) {
                if (request.screenshotEnabled) previewRecording(forSend = true)
                else { clearPreview(); previewStatus = "Capture is disabled for this send." }
            }
        } else {
            clearPreview()
            screenshotStatus = if (request.screenshotEnabled) "Waiting for the collected screenshot." else "Capture is disabled for this send."
        }
        retry = null; pending = true
        lastResultJson = "Waiting for the delivery result."
        updateStatus(if (saved == null) "Sending to ${request.relayId}…" else "Retrying ${saved.submissionId} with its original data and relay ID…")
        val options = RelaySendOptions(
            submissionId = saved?.submissionId,
            context = request.context,
            screenshotEnabled = request.screenshotEnabled,
            onCollected = { preview, png ->
                if (generation == version && relay === client && sendNumber == number) {
                    if (collected.size == 5) collected.removeFirst()
                    val value = JSONObject(preview)
                    collected.addLast("Send $number\n${value.toString(2)}")
                    val level = (value.getJSONObject("submission").optJSONObject("device")?.opt("batteryLevel") as? Number)?.toDouble()
                    batteryText = if (level != null && level.isFinite() && level in 0.0..1.0) "${(level * 100).roundToInt()}%" else "Unavailable"
                    if (!replayEnabled) showScreenshot(png, request.screenshotEnabled) else png?.fill(0)
                    observer?.invoke()
                } else png?.fill(0)
            },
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
                lastResultJson = JSONObject().put("error", error.message ?: "The send failed.").apply {
                    if (error is RelaySendException) { put("code", error.code); put("submissionId", error.submissionId) }
                }.toString(2)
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

    fun clearReplay() { clearPreview(); recorder?.clear(); updateStatus(if (recorder == null) "Replay is off." else "Replay history cleared.") }
    fun destroyReplay() { clearPreview(); clearScreenshot(); recorder?.destroy(); previewStatus = "Recorder destroyed. Apply connection to record again."; updateStatus("Replay recorder destroyed. Data still sends; Apply connection creates a new recorder.") }
    fun destroyClient() {
        generation++; clearPreview(); clearScreenshot(); if (this::relay.isInitialized) relay.destroy()
        activeOperation = null; pending = false; retry = null
        updateStatus("Client destroyed. Apply connection to create another.")
    }

    fun foreground(activity: Activity) { foreground = WeakReference(activity); recorder?.observe(activity) }
    fun background(activity: Activity) { if (foreground.get() === activity) foreground.clear(); clearPreview() }

    fun previewRecording(forSend: Boolean = false) {
        val source = recorder
        if (source == null) { previewStatus = "Enable replay and apply the connection first."; observer?.invoke(); return }
        clearPreview()
        val version = previewVersion
        previewPending = true
        previewStatus = if (forSend) "Preparing this send's local video. Delivery runs separately." else "Preparing a local video. Nothing is being sent."
        observer?.invoke()
        previewCancellation = source.preview { media ->
            if (version != previewVersion) { media.release(); return@preview }
            val file = media.file
            if (file == null) {
                media.release(); previewCancellation = null; previewPending = false
                previewStatus = "No local video: ${media.omitted ?: "unavailable"}. Let replay record, then try again."; observer?.invoke()
                return@preview
            }
            borrowed = media
            val expectedBytes = media.byteSize
            try { previewWork = previewWorker.submit {
                var output: File? = null
                val failure = try {
                    val directory = File(cacheDir, "relay-local-preview")
                    check(directory.isDirectory || directory.mkdirs())
                    output = File.createTempFile("preview-", ".mp4", directory)
                    file.inputStream().use { input ->
                        previewInput = input
                        output!!.outputStream().use { destination ->
                            val buffer = ByteArray(16 * 1024)
                            while (true) {
                                check(version == previewVersion && !Thread.currentThread().isInterrupted)
                                val count = input.read(buffer); if (count < 0) break; destination.write(buffer, 0, count)
                            }
                        }
                    }
                    check(output!!.length() == expectedBytes)
                    null
                } catch (_: Exception) { "Could not copy the local preview." }
                finally { previewInput = null; media.release() }
                main.post {
                    if (version != previewVersion) { output?.delete(); return@post }
                    borrowed = null; previewWork = null; previewCancellation = null; previewPending = false
                    if (failure != null) { output?.delete(); previewStatus = failure }
                    else {
                        previewFile = output
                        previewStatus = "Local video: ${media.durationMs} ms, $expectedBytes bytes. " +
                            if (forSend) "Collected for this send; see its delivery result below." else "No submission was made."
                    }
                    observer?.invoke()
                }
            } } catch (_: Exception) {
                media.release(); borrowed = null; previewCancellation = null; previewPending = false
                previewStatus = "Could not prepare the local preview."; observer?.invoke()
            }
        }
    }

    fun clearPreview() {
        previewVersion++
        runCatching { previewInput?.close() }; previewInput = null
        previewWork?.cancel(true); previewWork = null; borrowed?.release(); borrowed = null
        previewWorker.purge()
        runCatching { previewCancellation?.close() }; previewCancellation = null
        previewPending = false
        previewStatus = "Local preview cleared."
        val old = previewFile; previewFile = null
        observer?.invoke() // The Activity stops its player before its owned file is removed.
        old?.delete()
    }

    private fun clearScreenshot() {
        screenshotVersion++; screenshotWork?.cancel(true); screenshotWork = null; previewWorker.purge()
        screenshot = null; screenshotStatus = if (replayEnabled) "Replay is selected; no PNG is captured." else "No screenshot collected yet."
        observer?.invoke()
    }

    private fun showScreenshot(bytes: ByteArray?, allowed: Boolean) {
        if (bytes == null) {
            screenshotStatus = if (allowed) "No screenshot was available for this send." else "Capture is disabled for this send."
            return
        }
        val version = screenshotVersion
        try { screenshotWork = previewWorker.submit {
            val image = try { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
            finally { bytes.fill(0) }
            main.post {
                if (version != screenshotVersion) { image?.recycle(); return@post }
                screenshotWork = null; screenshot = image
                screenshotStatus = if (image == null) "The collected PNG could not be decoded." else "Actual collected screenshot. Delivery may still fail."
                observer?.invoke()
            }
        } } catch (_: Exception) {
            bytes.fill(0); screenshotStatus = "The screenshot preview could not be prepared."
        }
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
        return Request(relayId.trim(), data, screenshotEnabled,
            if (overrideContext) mapOf("source" to "android-test-app", "scope" to "one-send") else storedContext.toMap())
    }

    fun contextAction(action: String) {
        try {
            when (action) {
                "clear" -> { relay.clearContext(); storedContext = emptyMap() }
                "invalid" -> relay.setContext(mapOf("bad" to Double.NaN))
                else -> { val next = demoContext(); relay.setContext(next); storedContext = next }
            }
            updateStatus(if (action == "invalid") "Unexpected: non-finite context was accepted." else "Context updated for future sends.")
        } catch (error: Exception) {
            updateStatus(if (action == "invalid" && error is IllegalArgumentException) "Non-finite context rejected (expected)." else error.message ?: "Context rejected.")
        }
    }

    fun observe(callback: () -> Unit) { observer = callback }
    fun stopObserving(callback: () -> Unit) { if (observer === callback) observer = null }
    private fun demoContext(): Map<String, Any?> = mapOf("source" to "android-test-app", "userId" to "synthetic-demo-user")
    private fun updateStatus(message: String) { status = message; observer?.invoke() }
}
