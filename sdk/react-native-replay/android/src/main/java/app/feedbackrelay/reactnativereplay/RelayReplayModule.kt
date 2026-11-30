package app.feedbackrelay.reactnativereplay

import android.app.Application
import android.os.Handler
import android.os.Looper
import android.net.Uri
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import app.feedbackrelay.sdk.RelayReplayAttachment
import app.feedbackrelay.sdk.RelayReplayDestination
import app.feedbackrelay.sdk.RelayReplayLease
import app.feedbackrelay.replay.RelayReplayCapture
import org.json.JSONObject
import java.util.UUID

@ReactModule(name = RelayReplayModule.NAME)
class RelayReplayModule(private val context: ReactApplicationContext) : NativeRelayReplaySpec(context) {
    companion object { const val NAME = "RelayReplay" }
    private data class Owner(val recorder: String, val value: RelayReplayAttachment)
    private class Lease(val recorder: String, val owner: String, val value: RelayReplayLease) {
        var promise: Promise? = null
        var timeout: Runnable? = null
    }
    private val main = Handler(Looper.getMainLooper())
    private val recorders = mutableMapOf<String, RelayReplayCapture>()
    private val owners = mutableMapOf<String, Owner>()
    private val leases = mutableMapOf<String, Lease>()
    private var invalidated = false
    @Synchronized override fun create(optionsJson: String): String = safely("") {
        check(!invalidated)
        val options = JSONObject(optionsJson)
        val fps = (options.opt("fps") as? Number)?.toInt()?.takeIf { it in 1..10 }
        val id = UUID.randomUUID().toString()
        recorders[id] = RelayReplayCapture(context.applicationContext as Application, fps)
        id
    }
    @Synchronized override fun getCurrentFPS(recorderId: String): Double = safely(0.0) {
        if (invalidated) 0.0 else recorders[recorderId]?.currentFps?.toDouble() ?: 0.0
    }
    @Synchronized override fun attach(optionsJson: String): String = safely("") {
        check(!invalidated)
        val options = JSONObject(optionsJson); val recorderID = options.getString("recorderId")
        val recorder = checkNotNull(recorders[recorderID])
        val destination = RelayReplayDestination(options.getString("baseUrl"), options.getString("teamId"), options.getString("relayId"),
            options.getString("publishableKey"), options.getString("appId"), captureEnabled = options.optBoolean("enabled", false))
        val value = recorder.attach(destination)
        context.currentActivity?.let(recorder::observe)
        val id = UUID.randomUUID().toString(); owners[id] = Owner(recorderID, value); id
    }
    @Synchronized override fun freeze(optionsJson: String): String = safely("") {
        check(!invalidated)
        val options = JSONObject(optionsJson); val ownerID = options.getString("attachmentId"); val owner = checkNotNull(owners[ownerID])
        val value = owner.value.freeze(options.getString("submissionId"), context.currentActivity,
            options.optBoolean("allowed", false), options.optBoolean("isRetry", false))
        val id = UUID.randomUUID().toString(); leases[id] = Lease(owner.recorder, ownerID, value); id
    }
    @Synchronized override fun preview(optionsJson: String): String = safely("") {
        check(!invalidated)
        val ownerID = JSONObject(optionsJson).getString("attachmentId"); val owner = checkNotNull(owners[ownerID])
        val recorder = checkNotNull(recorders[owner.recorder])
        context.currentActivity?.let(recorder::observe)
        val value = recorder.freezePreview(owner.value)
        val id = UUID.randomUUID().toString(); leases[id] = Lease(owner.recorder, ownerID, value); id
    }
    @Synchronized override fun materialize(leaseId: String, promise: Promise) {
        val lease = leases[leaseId]
        val recorder = lease?.let { recorders[it.recorder] }
        if (invalidated || lease == null || recorder == null || lease.promise != null) {
            quietly { promise.reject("E_REPLAY", "Replay lease is unavailable.") }; return
        }
        lease.promise = promise
        val timeout = Runnable { release(leaseId) }; lease.timeout = timeout; main.postDelayed(timeout, 30_000)
        try {
            recorder.materialize(lease.value) { video ->
                synchronized(this) {
                    if (leases[leaseId] !== lease || invalidated) return@synchronized
                    val callback = lease.promise ?: return@synchronized
                    lease.promise = null; lease.timeout?.let(main::removeCallbacks); lease.timeout = null
                    try {
                        val value = JSONObject().put("width", video.width).put("height", video.height).put("durationMs", video.durationMs)
                            .put("startedBeforeEventMs", video.startedBeforeEventMs).put("endedBeforeEventMs", video.endedBeforeEventMs)
                        if (video.omitted != null) value.put("omitted", video.omitted)
                        val file = video.file
                        if (file != null && file.isFile) value.put("uri", Uri.fromFile(file).toString()).put("byteSize", file.length())
                        quietly { callback.resolve(value.toString()) }
                    } catch (_: Exception) { quietly { callback.reject("E_REPLAY", "Could not materialize replay.") } }
                }
            }
        } catch (_: Exception) {
            lease.promise = null; main.removeCallbacks(timeout); lease.timeout = null
            quietly { promise.reject("E_REPLAY", "Could not materialize replay.") }
        }
    }
    @Synchronized override fun release(leaseId: String): Boolean {
        val lease = leases.remove(leaseId) ?: return true
        lease.timeout?.let(main::removeCallbacks); lease.timeout = null
        val promise = lease.promise; lease.promise = null
        quietly { owners[lease.owner]?.value?.cancel(lease.value) }
        if (promise != null) quietly { promise.reject("E_CANCELLED", "Replay lease was released.") }
        return true
    }
    @Synchronized override fun detach(attachmentId: String): Boolean {
        val owner = owners[attachmentId] ?: return true
        leases.filterValues { it.owner == attachmentId }.keys.toList().forEach(::release)
        owners.remove(attachmentId); quietly { owner.value.detach() }; return true
    }
    @Synchronized override fun clear(recorderId: String): Boolean {
        leases.filterValues { it.recorder == recorderId }.keys.toList().forEach(::release)
        quietly { recorders[recorderId]?.clear() }; return true
    }
    @Synchronized override fun destroy(recorderId: String): Boolean {
        owners.filterValues { it.recorder == recorderId }.keys.toList().forEach(::detach)
        clear(recorderId); val recorder = recorders.remove(recorderId); quietly { recorder?.destroy() }; return true
    }
    @Synchronized override fun invalidate() {
        invalidated = true; recorders.keys.toList().forEach(::destroy); quietly { super.invalidate() }
    }
    private inline fun <T> safely(fallback: T, action: () -> T): T = try { action() } catch (_: Exception) { fallback }
    private inline fun quietly(action: () -> Unit) { try { action() } catch (_: Exception) {} }
}
