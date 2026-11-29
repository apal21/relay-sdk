package dev.feedback.reactnative

import android.app.Application
import android.net.Uri
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import dev.feedback.sdk.FeedbackClient
import dev.feedback.sdk.FeedbackCompletion
import dev.feedback.sdk.FeedbackConfiguration
import dev.feedback.sdk.FeedbackDeliveryConfiguration
import dev.feedback.sdk.FeedbackOpenOptions
import dev.feedback.sdk.FeedbackReport
import dev.feedback.sdk.FeedbackPayload
import dev.feedback.sdk.FeedbackInvocationOptions
import dev.feedback.sdk.FeedbackInvocationException
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

@ReactModule(name = FeedbackSDKModule.NAME)
class FeedbackSDKModule(private val context: ReactApplicationContext) : NativeFeedbackSDKSpec(context) {
    companion object { const val NAME = "FeedbackSDK" }
    private val main = Handler(Looper.getMainLooper())
    private val files = Executors.newSingleThreadExecutor { task -> Thread(task, "FeedbackRNFiles").apply { isDaemon = true } }
    private var client: FeedbackClient? = null
    private var directory: File? = null
    private var invalidated = false
    private data class Attempt(val completion: FeedbackCompletion, var file: File? = null)
    private val pending = mutableMapOf<String, Attempt>()

    override fun initialize(configJson: String, promise: Promise) = onMain(promise) {
        check(client == null) { "Feedback is already initialized. Call shutdown first." }
        val options = JSONObject(configJson)
        val source = options.optJSONObject("remoteConfiguration")?.let {
            val timeout = it.optInt("timeoutMs", 30_000)
            FeedbackDeliveryConfiguration(it.getString("baseUrl"), it.getString("projectId"), it.getString("triggerId"), it.getString("publishableKey"), timeout, timeout)
        }
        client = FeedbackClient(context.applicationContext as Application, FeedbackConfiguration(
            appId = options.stringOrNull("appId"), appVersion = options.stringOrNull("appVersion"),
            appBuild = options.stringOrNull("appBuild"), context = options.optJSONObject("context")?.toMap() ?: emptyMap(),
            screenshotEnabled = options.optBoolean("screenshotEnabled", true),
            shakeEnabled = options.optBoolean("shakeEnabled", false), sdkPlatform = "react-native",
        ), remoteConfiguration = source, onSubmit = ::submit)
        context.currentActivity?.let { client?.setHostActivity(it) }
        val current = requireClient()
        current.refreshConfiguration { result ->
            if (invalidated || client !== current) promise.reject("E_CONFIG", "Feedback initialization was cancelled.")
            else result.fold({ promise.resolve(null) }, {
                destroyClient(); promise.reject("E_CONFIG", "Could not load feedback configuration. Please try again.")
            })
        }
    }

    override fun refreshConfiguration(promise: Promise) = onMain(promise) {
        requireClient().refreshConfiguration { result ->
            result.fold({ promise.resolve(null) }, { promise.reject("E_CONFIG", "Could not load feedback configuration. Please try again.") })
        }
    }

    override fun open(optionsJson: String, promise: Promise) = onMain(promise) {
        val active = requireClient()
        val activity = context.currentActivity ?: error("A foreground Activity is required.")
        val options = JSONObject(optionsJson)
        val wasOpen = active.isOpen
        active.open(activity, FeedbackOpenOptions(
            context = options.optJSONObject("context")?.toMap(),
            screenshotEnabled = options.optBoolean("screenshotEnabled", true),
        )) { result ->
            result.fold({ promise.resolve(if (wasOpen) "alreadyOpen" else "presented") }, { promise.reject("E_PRESENT", it.message, it) })
        }
    }
    override fun invoke(optionsJson: String, promise: Promise) = onMain(promise) {
        require(optionsJson.length <= 128 * 1024) { "Trigger input is too large." }
        val options = JSONObject(optionsJson)
        val current = requireClient()
        current.invokePayload(FeedbackPayload.fromJson(options.getJSONObject("data")), context.currentActivity,
            FeedbackInvocationOptions(options.optJSONObject("context")?.toMap(), options.optBoolean("screenshotEnabled", true), options.stringOrNull("reportId"))) { result ->
            result.fold({ value ->
                promise.resolve(JSONObject().put("status", value.status).apply { value.reportId?.let { put("reportId", it) } }.toString())
            }, { failure ->
                if (failure is FeedbackInvocationException) promise.resolve(JSONObject().put("status", "failed").put("reportId", failure.reportId).put("message", failure.message).toString())
                else promise.reject("E_INVOKE", "Trigger invocation could not complete.")
            })
        }
    }
    override fun close(promise: Promise) = onMain(promise) { client?.close(); cancelAll(); promise.resolve(null) }
    override fun replaceContext(contextJson: String, promise: Promise) = onMain(promise) {
        requireClient().setContext(JSONObject(contextJson).toMap()); promise.resolve(null)
    }
    override fun clearContext(promise: Promise) = onMain(promise) { requireClient().clearContext(); promise.resolve(null) }
    override fun setScreenshotEnabled(enabled: Boolean, promise: Promise) = onMain(promise) {
        requireClient().setScreenshotEnabled(enabled); promise.resolve(null)
    }
    override fun setShakeEnabled(enabled: Boolean, promise: Promise) = onMain(promise) {
        requireClient().setShakeEnabled(enabled); promise.resolve(null)
    }
    override fun shutdown(promise: Promise) = onMain(promise) { destroyClient(); promise.resolve(null) }
    override fun completeSubmit(attemptId: String, success: Boolean, errorMessage: String, promise: Promise) = onMain(promise) {
        pending.remove(attemptId)?.let { attempt ->
            attempt.file?.delete()
            if (success) attempt.completion.success()
            else attempt.completion.failure(errorMessage.ifEmpty { "Unable to submit feedback. Please try again." })
        }
        promise.resolve(null)
    }

    private fun submit(report: FeedbackReport, completion: FeedbackCompletion) {
        val id = UUID.randomUUID().toString()
        val metadata: String
        val png: ByteArray?
        val folder: File?
        try {
            metadata = report.toJson().toString()
            val screenshot = report.screenshot
            folder = if (screenshot != null) temporaryDirectory() else null
            png = screenshot?.data
        } catch (error: Exception) {
            completion.failure("Unable to prepare feedback submission.")
            return
        }
        val attempt = Attempt(completion)
        pending[id] = attempt
        completion.onCancel {
            if (Looper.myLooper() == Looper.getMainLooper()) cancel(id) else main.post { cancel(id) }
        }
        files.execute {
            var file: File? = null
            var failure: Throwable? = null
            try {
                if (png != null && folder != null) {
                    file = File(folder, "$id.png")
                    file.writeBytes(png)
                }
            } catch (error: Exception) { failure = error }
            finally { png?.fill(0) }
            val written = file
            val error = failure
            main.post {
                if (pending[id] !== attempt || invalidated) { written?.delete(); return@post }
                attempt.file = written
                if (error != null || !context.hasActiveReactInstance()) {
                    pending.remove(id); written?.delete()
                    completion.failure("Unable to prepare feedback submission.")
                    return@post
                }
                emitOnSubmitRequested(Arguments.createMap().apply {
                    putString("attemptId", id); putString("reportJson", metadata)
                    putString("screenshotUri", written?.let { Uri.fromFile(it).toString() } ?: "")
                })
            }
        }
    }
    private fun cancel(id: String) {
        val attempt = pending.remove(id) ?: return
        attempt.file?.delete()
        if (context.hasActiveReactInstance()) emitOnSubmitCancelled(Arguments.createMap().apply { putString("attemptId", id) })
    }
    private fun cancelAll() { pending.keys.toList().forEach(::cancel) }
    private fun destroyClient() {
        client?.destroy(); client = null
        cancelAll(); directory?.deleteRecursively(); directory = null
    }
    override fun invalidate() {
        main.post { invalidated = true; destroyClient(); files.shutdown() }
        super.invalidate()
    }
    private fun requireClient() = checkNotNull(client) { "Feedback is not initialized." }
    private fun temporaryDirectory(): File {
        return directory ?: File(context.cacheDir, "feedback-rn-${UUID.randomUUID()}").also {
            check(it.mkdirs() || it.isDirectory) { "Unable to prepare feedback attachment." }
            directory = it
        }
    }
    private fun onMain(promise: Promise, action: () -> Unit) {
        val work = Runnable {
            try { check(!invalidated) { "Feedback module was invalidated." }; action() }
            catch (error: Exception) { promise.reject("E_FEEDBACK", error.message, error) }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) work.run() else main.post(work)
    }
}

private fun JSONObject.stringOrNull(key: String): String? = if (has(key) && !isNull(key)) getString(key) else null
private fun JSONObject.toMap(): Map<String, Any?> = keys().asSequence().associateWith { jsonValue(get(it)) }
private fun jsonValue(value: Any?): Any? = when (value) {
    JSONObject.NULL -> null
    is JSONObject -> value.toMap()
    is JSONArray -> (0 until value.length()).map { jsonValue(value.get(it)) }
    else -> value
}
