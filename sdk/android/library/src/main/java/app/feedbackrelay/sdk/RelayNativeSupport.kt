package app.feedbackrelay.sdk

import android.app.Activity
import android.app.Application
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.Bundle
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

class RelayCapture internal constructor(cancelAction: () -> Unit) {
    private val action = AtomicReference<(() -> Unit)?>(cancelAction)
    fun cancel() { action.getAndSet(null)?.invoke() }
    internal fun release() { action.set(null) }
}

/** Shared platform support for the native client and the thin React Native bridge. */
class RelayNativeSupport(
    sourceSize: ((Activity) -> Pair<Int, Int>?)?,
    sourceCapture: ((Activity, Bitmap, (Boolean) -> Unit) -> Unit)?,
) {
    constructor() : this(null, null)
    init { require((sourceSize == null) == (sourceCapture == null)) }
    private class Pending(activity: Activity, waitMillis: Long, var done: ((RelayScreenshot?) -> Unit)?) {
        val source = WeakReference(activity)
        val deadline = SystemClock.uptimeMillis() + waitMillis.coerceIn(0, 5_000)
        var capture: CaptureHandle? = null
        var timeout: Runnable? = null
        lateinit var handle: RelayCapture
    }
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { task -> Thread(task, "RelayScreenshot").apply { isDaemon = true } }
    private val capturer = ScreenshotCapturer(main, worker, sourceSize, sourceCapture)
    private val queue = ArrayDeque<Pending>()
    private var active: Pending? = null
    private var destroyed = false
    private var observedApplication: Application? = null
    private val lifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityPaused(activity: Activity) = lostHost(activity)
        override fun onActivityDestroyed(activity: Activity) = lostHost(activity)
        override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
        override fun onActivityStarted(activity: Activity) = Unit
        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityStopped(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    }

    fun capture(activity: Activity, maxWaitMillis: Long = 5_000, done: (RelayScreenshot?) -> Unit): RelayCapture {
        val pending = Pending(activity, maxWaitMillis, done)
        pending.handle = RelayCapture { onMain { cancel(pending) } }
        onMain {
            if (destroyed || queue.size + (if (active == null) 0 else 1) >= 4) {
                pending.done = null; pending.source.clear(); pending.handle.release()
                runCatching { done(null) }
                return@onMain
            }
            queue.addLast(pending)
            pending.timeout = Runnable { finish(pending, null) }.also { main.postAtTime(it, pending.deadline) }
            next()
        }
        return pending.handle
    }

    fun destroy() = onMain {
        if (!destroyed) {
            destroyed = true
            active?.let(::cancel)
            queue.toList().forEach(::cancel)
            stopObserving()
            worker.shutdown()
        }
    }

    private fun next() {
        if (destroyed || active != null) return
        if (queue.isEmpty()) { stopObserving(); return }
        val current = queue.removeFirst(); active = current
        try {
            val host = current.source.get()
            if (host == null || !canCapture(host) || SystemClock.uptimeMillis() >= current.deadline) { finish(current, null); return }
            val application = host.application
            if (observedApplication !== application) {
                stopObserving(); observedApplication = application
                application.registerActivityLifecycleCallbacks(lifecycle)
            }
            val capture = capturer.capture(host) { image ->
                var usable = false
                try { usable = active === current && current.source.get()?.let(::canCapture) == true }
                catch (_: Exception) { }
                finally { if (!usable) image?.clear() }
                finish(current, if (usable) image else null)
            }
            if (active === current) current.capture = capture else capture.cancel()
        } catch (_: Exception) { finish(current, null) }
    }

    private fun cancel(current: Pending) {
        if (active !== current && !queue.remove(current)) return
        current.timeout?.let(main::removeCallbacks); current.timeout = null
        current.capture?.cancel(); current.capture = null; current.source.clear()
        current.done = null; current.handle.release()
        if (active === current) active = null
        next()
    }

    private fun finish(current: Pending, image: RelayScreenshot?) {
        if (active !== current && !queue.contains(current)) { image?.clear(); return }
        val callback = current.done
        var delivered = false
        try {
            cancel(current)
            if (callback != null) delivered = runCatching { callback(image) }.isSuccess
        } catch (_: Exception) { }
        finally { if (!delivered) image?.clear() }
    }

    private fun lostHost(activity: Activity) {
        val affected = queue.filter { it.source.get() === activity } + listOfNotNull(active?.takeIf { it.source.get() === activity })
        affected.forEach { finish(it, null) }
    }

    private fun stopObserving() {
        val application = observedApplication; observedApplication = null
        try { application?.unregisterActivityLifecycleCallbacks(lifecycle) } catch (_: Exception) { }
    }

    private fun onMain(action: () -> Unit) { if (Looper.myLooper() == Looper.getMainLooper()) action() else main.post(action) }

    companion object {
        @JvmStatic fun snapshot(application: Application, activity: Activity?, appId: String? = null, appVersion: String? = null, appBuild: String? = null): JSONObject {
            val app = AndroidDiagnostics.app(application, appId, appVersion, appBuild)
            return JSONObject().put("app", JSONObject().put("id", app.id).apply {
                app.version?.let { put("version", it) }; app.build?.let { put("build", it) }
            }).put("device", JSONObject(AndroidDiagnostics.collect(activity ?: application)))
        }
        private fun canCapture(activity: Activity): Boolean = !activity.isFinishing && !activity.isDestroyed && !activity.isChangingConfigurations && activity.hasWindowFocus() && activity.window.decorView.isAttachedToWindow
    }
}
