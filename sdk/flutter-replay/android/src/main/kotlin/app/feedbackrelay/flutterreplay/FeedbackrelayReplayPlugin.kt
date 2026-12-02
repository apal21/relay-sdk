package app.feedbackrelay.flutterreplay

import android.app.Activity
import android.app.Application
import android.net.Uri
import android.os.Handler
import android.os.Looper
import app.feedbackrelay.flutter.FlutterFrames
import app.feedbackrelay.replay.RelayReplayCapture
import app.feedbackrelay.sdk.RelayReplayAttachment
import app.feedbackrelay.sdk.RelayReplayDestination
import app.feedbackrelay.sdk.RelayReplayLease
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import io.flutter.embedding.engine.renderer.FlutterRenderer
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.UUID

/** Optional native capture/encoding only. Dart owns submission and upload. */
class FeedbackrelayReplayPlugin : FlutterPlugin, MethodChannel.MethodCallHandler, ActivityAware {
    private data class Owner(val recorderId: String, val attachment: RelayReplayAttachment)
    private class Lease(val ownerId: String, val value: RelayReplayLease) {
        var result: MethodChannel.Result? = null
        var timeout: Runnable? = null
    }

    private val main = Handler(Looper.getMainLooper())
    private val recorders = mutableMapOf<String, RelayReplayCapture>()
    private val owners = mutableMapOf<String, Owner>()
    private val leases = mutableMapOf<String, Lease>()
    private var application: Application? = null
    private var activity: Activity? = null
    private var frames: FlutterFrames? = null
    private var channel: MethodChannel? = null
    private var invalidated = true

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        application = binding.applicationContext.applicationContext as? Application
        frames = FlutterFrames(binding.textureRegistry as? FlutterRenderer)
        invalidated = false
        channel = MethodChannel(binding.binaryMessenger, "app.feedbackrelay/replay").also { it.setMethodCallHandler(this) }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        invalidated = true
        channel?.setMethodCallHandler(null); channel = null
        reset()
        frames = null; activity = null; application = null
    }

    override fun onAttachedToActivity(binding: ActivityPluginBinding) {
        activity = binding.activity
        recorders.values.forEach { it.observe(binding.activity) }
    }
    override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) = onAttachedToActivity(binding)
    override fun onDetachedFromActivityForConfigChanges() = detachActivity()
    override fun onDetachedFromActivity() = detachActivity()

    private fun detachActivity() {
        activity = null
        recorders.values.forEach { it.invalidateCaptureSource() }
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        try {
            check(!invalidated)
            val args = call.arguments as? Map<*, *> ?: emptyMap<String, Any?>()
            when (call.method) {
                "reset" -> { reset(); success(result, null) }
                "create" -> {
                    val app = checkNotNull(application)
                    val source = checkNotNull(frames)
                    val requested = (args["fps"] as? Number)?.toDouble()
                    val fps = requested?.takeIf { it.isFinite() && it % 1.0 == 0.0 && it in 1.0..10.0 }?.toInt()
                    val id = UUID.randomUUID().toString()
                    recorders[id] = RelayReplayCapture(app, fps, source::dimensions, source::capture, source)
                    success(result, id)
                }
                "attach" -> {
                    val recorderId = args.id("recorderId")
                    val recorder = checkNotNull(recorders[recorderId])
                    val destination = RelayReplayDestination(args.id("baseUrl"), args.id("teamId"), "", "",
                        (args["appId"] as? String)?.takeIf { it.isNotBlank() } ?: checkNotNull(application).packageName,
                        captureEnabled = args["enabled"] == true)
                    val attachment = recorder.attach(destination)
                    activity?.let(recorder::observe)
                    val id = UUID.randomUUID().toString(); owners[id] = Owner(recorderId, attachment)
                    success(result, id)
                }
                "freeze" -> {
                    if (leases.size >= 4) { success(result, ""); return }
                    val ownerId = args.id("attachmentId"); val owner = checkNotNull(owners[ownerId])
                    val recorder = checkNotNull(recorders[owner.recorderId])
                    if (activity == null) recorder.invalidateCaptureSource()
                    val invoked = (args["invokedAtEpochMs"] as? Number)?.toLong() ?: throw IllegalArgumentException()
                    val value = recorder.freezeAt(owner.attachment, args.id("submissionId"), activity,
                        args["allowed"] == true, args["isRetry"] == true, invoked)
                    val id = UUID.randomUUID().toString(); leases[id] = Lease(ownerId, value)
                    success(result, id)
                }
                "preview" -> {
                    if (leases.size >= 4) { success(result, ""); return }
                    val ownerId = args.id("attachmentId"); val owner = checkNotNull(owners[ownerId])
                    val recorder = checkNotNull(recorders[owner.recorderId])
                    if (activity == null) recorder.invalidateCaptureSource()
                    activity?.let(recorder::observe)
                    val id = UUID.randomUUID().toString()
                    leases[id] = Lease(ownerId, recorder.freezePreview(owner.attachment))
                    success(result, id)
                }
                "materialize" -> materialize(args.id("leaseId"), result)
                "getCurrentFPS" -> success(result, recorders[args.id("recorderId")]?.currentFps)
                "release" -> { release(args.id("leaseId")); success(result, null) }
                "detach" -> { detach(args.id("attachmentId")); success(result, null) }
                "clear" -> { clear(args.id("recorderId")); success(result, null) }
                "destroy" -> { destroy(args.id("recorderId")); success(result, null) }
                else -> result.notImplemented()
            }
        } catch (_: Exception) { failure(result, "E_REPLAY", "Relay replay is unavailable or its arguments are invalid.") }
    }

    private fun materialize(id: String, result: MethodChannel.Result) {
        val lease = leases[id]
        val recorder = lease?.let { owners[it.ownerId]?.recorderId }?.let(recorders::get)
        if (lease == null || recorder == null || lease.result != null) {
            failure(result, "E_REPLAY", "Replay lease is unavailable."); return
        }
        lease.result = result
        lease.timeout = Runnable { release(id) }.also { main.postDelayed(it, 30_000) }
        try {
            recorder.materialize(lease.value) { media -> onMain {
                if (invalidated || leases[id] !== lease) return@onMain
                val callback = lease.result ?: return@onMain
                lease.result = null; lease.timeout?.let(main::removeCallbacks); lease.timeout = null
                try {
                    val value = mutableMapOf<String, Any>("byteSize" to 0L, "width" to media.width, "height" to media.height,
                        "durationMs" to media.durationMs, "startedBeforeEventMs" to media.startedBeforeEventMs,
                        "endedBeforeEventMs" to media.endedBeforeEventMs)
                    val file = media.file
                    if (media.omitted != null) value["omitted"] = media.omitted
                    else if (file != null && file.isFile && file.canRead()) {
                        value["uri"] = Uri.fromFile(file).toString(); value["byteSize"] = file.length()
                    } else value["omitted"] = "file-unavailable"
                    success(callback, value)
                } catch (_: Exception) { failure(callback, "E_REPLAY", "Could not prepare replay.") }
            } }
        } catch (_: Exception) {
            lease.result = null; lease.timeout?.let(main::removeCallbacks); lease.timeout = null
            failure(result, "E_REPLAY", "Could not prepare replay.")
        }
    }

    private fun release(id: String) {
        val lease = leases.remove(id) ?: return
        lease.timeout?.let(main::removeCallbacks); lease.timeout = null
        val pending = lease.result; lease.result = null
        quiet { owners[lease.ownerId]?.attachment?.cancel(lease.value) }
        if (pending != null) failure(pending, "E_CANCELLED", "Replay lease was released.")
    }

    private fun detach(id: String) {
        val owner = owners[id] ?: return
        leases.filterValues { it.ownerId == id }.keys.toList().forEach(::release)
        owners.remove(id); quiet { owner.attachment.detach() }
    }

    private fun clear(id: String) {
        leases.filterValues { owners[it.ownerId]?.recorderId == id }.keys.toList().forEach(::release)
        quiet { recorders[id]?.clear() }
    }

    private fun destroy(id: String) {
        owners.filterValues { it.recorderId == id }.keys.toList().forEach(::detach)
        clear(id); quiet { recorders.remove(id)?.destroy() }
    }

    private fun reset() {
        recorders.keys.toList().forEach(::destroy)
        leases.keys.toList().forEach(::release)
    }

    private fun Map<*, *>.id(key: String) = (this[key] as? String)?.takeIf { it.isNotBlank() } ?: throw IllegalArgumentException()
    private fun onMain(action: () -> Unit) { if (Looper.myLooper() == main.looper) action() else main.post(action) }
    private fun success(result: MethodChannel.Result, value: Any?) = quiet { result.success(value) }
    private fun failure(result: MethodChannel.Result, code: String, message: String) = quiet { result.error(code, message, null) }
    private inline fun quiet(action: () -> Unit) { try { action() } catch (_: Exception) {} }
}
