package app.feedbackrelay.sdk

import android.app.Activity
import android.app.Application
import android.os.Handler
import android.os.Looper
import java.lang.ref.WeakReference
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/** Sends developer-supplied data. It never presents UI or installs automatic triggers. */
class RelayClient(private val application: Application, configuration: RelayConfiguration) {
    private class Input(val value: Any?, val kind: String, val multipart: RelayMultipart? = null)
    private class Pending(val id: String, activity: Activity?, callback: (Result<RelayReceipt>) -> Unit) {
        val source = WeakReference(activity)
        val terminal = AtomicBoolean(false)
        var callback: ((Result<RelayReceipt>) -> Unit)? = callback
        lateinit var operation: RelayOperation
        var envelope: RelayEnvelope? = null
        var cancelNetwork: (() -> Unit)? = null
        var capture: RelayCapture? = null
        var replay: RelayReplayLease? = null
        var onCollected: ((String, ByteArray?) -> Unit)? = null
    }
    private val configuration = configuration.copy(context = emptyMap())
    private val main = Handler(Looper.getMainLooper())
    private val native = RelayNativeSupport()
    private val sender = RelayDelivery(this.configuration, application.contentResolver)
    private val replay = try { configuration.replay?.attach(RelayReplayDestination(
        configuration.baseUrl, configuration.teamId, configuration.relayId, configuration.publishableKey,
        configuration.appId ?: application.packageName, configuration.connectTimeoutMillis, configuration.readTimeoutMillis, configuration.screenshotEnabled,
    )) } catch (_: Exception) { null }
    private val lock = Any()
    private val pending = mutableSetOf<Pending>()
    @Volatile private var context = JsonSnapshot.copyMap(configuration.context)
    @Volatile private var destroyed = false

    init {
        require(configuration.appId == null || configuration.appId.isNotBlank()) { "appId cannot be blank." }
    }

    fun send(data: Any?, activity: Activity? = null, options: RelaySendOptions = RelaySendOptions(),
             callback: (Result<RelayReceipt>) -> Unit): RelayOperation = prepare(activity, options, callback) {
        if (data is RelayFormData) Input(null, "data", data.snapshot()) else try { Input(JsonSnapshot.copy(data), "data") }
        catch (_: JsonSnapshot.UnsupportedValue) {
            val value = RelayPayload.snapshot(data)
            Input(mapOf("type" to value.type, "value" to value.value, "truncated" to value.truncated), "diagnostic")
        }
    }

    fun setContext(value: Map<String, Any?>) {
        check(!destroyed) { "RelayClient has been destroyed." }
        val snapshot = JsonSnapshot.copyMap(value)
        synchronized(lock) { check(!destroyed) { "RelayClient has been destroyed." }; context = snapshot }
    }
    fun clearContext() = setContext(emptyMap())

    fun destroy() {
        val current = synchronized(lock) {
            if (destroyed) return
            destroyed = true; context = emptyMap(); pending.toList()
        }
        onMain {
            current.forEach { finish(it, failure(it, "cancelled", "Submission was cancelled because RelayClient was destroyed.")) }
            native.destroy(); sender.shutdown()
            try { replay?.detach() } catch (_: Exception) { }
        }
    }

    private fun prepare(activity: Activity?, options: RelaySendOptions,
                        callback: (Result<RelayReceipt>) -> Unit, data: () -> Input): RelayOperation {
        val id = options.submissionId ?: UUID.randomUUID().toString()
        val current = Pending(id, activity, callback)
        current.onCollected = options.onCollected
        current.operation = RelayOperation(id) { onMain { finish(current, failure(current, "cancelled", "Submission was cancelled.")) } }
        val invalidOptions = !UUID_PATTERN.matches(id)
        val error = synchronized(lock) {
            when {
                destroyed -> "destroyed"
                invalidOptions -> "invalid-options"
                pending.size >= 4 -> "busy"
                else -> { pending.add(current); null }
            }
        }
        if (error != null) {
            onMain { finish(current, failure(current, error, when (error) {
                "destroyed" -> "RelayClient has been destroyed."
                "busy" -> "Four submissions are already in progress. Wait for one to finish."
                else -> "submissionId must be a UUID."
            })) }
            return current.operation
        }
        try {
            val snapshotContext = JsonSnapshot.copyMap(options.context ?: context)
            val screenshot = options.screenshotEnabled != false
            val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
            current.replay = try { replay?.freeze(id, activity, configuration.screenshotEnabled && screenshot, options.submissionId != null) } catch (_: Exception) { null }
            val values = data()
            onMain {
                if (current.terminal.get()) return@onMain
                if (destroyed) { finish(current, failure(current, "cancelled", "Submission was cancelled because RelayClient was destroyed.")); return@onMain }
                try {
                    val host = current.source.get()
                    val app = try { AndroidDiagnostics.app(application, configuration.appId, configuration.appVersion, configuration.appBuild) }
                    catch (_: Exception) { RelayApp(configuration.appId ?: "unknown", configuration.appVersion, configuration.appBuild) }
                    val device = try { AndroidDiagnostics.collect(host ?: application) } catch (_: Exception) { emptyMap() }
                    current.envelope = RelayEnvelope(id, timestamp, values.kind, values.value,
                        app, RelaySdk(), device, snapshotContext, null, values.multipart)
                    if (JsonSnapshot.utf8(current.envelope!!.toJson().toString()).size > 128 * 1024) {
                        finish(current, failure(current, "invalid-data", "Submission exceeds 128 KiB. Reduce the data and try again.")); return@onMain
                    }
                    prepareContent(current, screenshot)
                } catch (_: Exception) {
                    finish(current, failure(current, "delivery", "Could not prepare the submission. Please try again."))
                }
            }
        } catch (_: Exception) {
            onMain { finish(current, failure(current, "invalid-data", "Data, context or multipart input exceeds its limits or is invalid.")) }
        }
        return current.operation
    }

    private fun prepareContent(current: Pending, screenshot: Boolean) {
        val multipart = current.envelope!!.multipart
        if (multipart == null) { capture(current, screenshot); return }
        val cancel = sender.prepareMultipart(multipart, configuration.uploadLimits) { result -> onMain {
            if (current.terminal.get()) { result.onSuccess(RelayMultipart::clear); return@onMain }
            current.cancelNetwork = null
            result.fold({ prepared ->
                current.envelope = current.envelope!!.copy(multipart = prepared)
                capture(current, screenshot)
            }, { finish(current, wrap(current, it, "invalid-data")) })
        } }
        if (current.terminal.get()) cancel() else current.cancelNetwork = cancel
    }

    private fun capture(current: Pending, screenshot: Boolean) {
        if (destroyed) { finish(current, failure(current, "cancelled", "Submission was cancelled because RelayClient was destroyed.")); return }
        val host = current.source.get()
        if (configuration.replay == null && configuration.screenshotEnabled && screenshot && host != null) {
            current.capture = native.capture(host) { image ->
                if (current.terminal.get()) image?.clear() else {
                    current.capture = null
                    current.envelope = current.envelope!!.copy(screenshot = image)
                    deliver(current)
                }
            }
        } else deliver(current)
    }

    private fun deliver(current: Pending) {
        if (current.terminal.get()) return
        val envelope = current.envelope!!
        if ((envelope.screenshot?.byteSize ?: 0) > 8 * 1024 * 1024) {
            finish(current, failure(current, "screenshot-too-large", RelayDelivery.OVERSIZED_SCREENSHOT)); return
        }
        val observer = current.onCollected; current.onCollected = null
        var metadata: JSONObject? = null
        if (observer != null) {
            val preview = try {
                envelope.toJson().also { metadata = it }.let { value ->
                    require(JsonSnapshot.utf8(value.toString()).size <= 128 * 1024)
                    envelope.collectedJson(value)
                }
            } catch (_: Exception) {
                finish(current, failure(current, "invalid-data", "Submission exceeds its limits or contains invalid data.")); return
            }
            val png = try { envelope.screenshot?.data } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
            runCatching { observer(preview, png) }
            if (current.terminal.get()) return
            if (destroyed) { finish(current, failure(current, "cancelled", "Submission was cancelled because RelayClient was destroyed.")); return }
        }
        val cancel = sender.submit(envelope, metadata) { result -> onMain {
            if (current.terminal.get()) return@onMain
            current.cancelNetwork = null
            finish(current, if (destroyed) failure(current, "cancelled", "Submission was cancelled because RelayClient was destroyed.")
                else result.fold({ Result.success(it) }, { wrap(current, it, "delivery") }))
        } }
        if (current.terminal.get()) cancel() else current.cancelNetwork = cancel
    }

    private fun finish(current: Pending, result: Result<RelayReceipt>) {
        if (!current.terminal.compareAndSet(false, true)) return
        val wasActive = synchronized(lock) { pending.remove(current) }
        try { current.cancelNetwork?.invoke() } catch (_: Exception) { }
        current.cancelNetwork = null
        try { current.capture?.cancel() } catch (_: Exception) { }
        current.capture = null
        current.envelope?.screenshot?.clear(); current.envelope?.multipart?.clear(); current.envelope = null; current.source.clear()
        current.operation.release()
        current.onCollected = null
        val callback = current.callback; current.callback = null
        val outcome = if (destroyed && wasActive) failure(current, "cancelled", "Submission was cancelled because RelayClient was destroyed.") else result
        val lease = current.replay; current.replay = null
        if (lease != null) try {
            if (outcome.isSuccess) replay?.accepted(lease)
            else if ((outcome.exceptionOrNull() as? RelaySendException)?.code == "cancelled") replay?.cancel(lease)
        } catch (_: Exception) { }
        runCatching { callback?.invoke(outcome) }
    }

    private fun failure(current: Pending, code: String, message: String): Result<RelayReceipt> = Result.failure(RelaySendException(current.id, code, message))
    private fun wrap(current: Pending, error: Throwable, fallback: String): Result<RelayReceipt> = if (error is RelayDeliveryError) failure(current, error.code, error.message!!)
        else failure(current, fallback, "Could not send data. Please try again.")
    private fun onMain(action: () -> Unit) { if (Looper.myLooper() == Looper.getMainLooper()) action() else main.post(action) }

    companion object { private val UUID_PATTERN = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}") }
}
