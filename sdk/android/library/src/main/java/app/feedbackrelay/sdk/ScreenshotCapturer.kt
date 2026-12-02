package app.feedbackrelay.sdk

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Build
import android.os.Handler
import android.view.PixelCopy
import android.view.WindowManager
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference
import java.util.concurrent.ExecutorService
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import kotlin.math.roundToInt

internal class CaptureHandle(done: (RelayScreenshot?) -> Unit) {
    val cancelled = AtomicBoolean(false)
    private val callback = AtomicReference<((RelayScreenshot?) -> Unit)?>(done)
    fun cancel() { cancelled.set(true); callback.set(null) }
    fun finish(screenshot: RelayScreenshot?) {
        val done = callback.getAndSet(null)
        if (done != null && !cancelled.get()) {
            var delivered = false
            try { done(screenshot); delivered = true }
            finally { if (!delivered) screenshot?.clear() }
        } else screenshot?.clear()
    }
}

internal class ScreenshotCapturer(
    private val main: Handler,
    private val worker: ExecutorService,
    private val sourceSize: ((Activity) -> Pair<Int, Int>?)? = null,
    private val sourceCapture: ((Activity, Bitmap, (Boolean) -> Unit) -> Unit)? = null,
) {
    private val busy = AtomicBoolean(false)
    fun capture(activity: Activity, done: (RelayScreenshot?) -> Unit): CaptureHandle {
        val handle = CaptureHandle(done)
        val window = activity.window
        val sourceWindow = WeakReference(window)
        if ((window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0) {
            handle.finish(null); return handle
        }
        val view = window.peekDecorView()
        if (view == null || !view.isAttachedToWindow || view.width <= 0 || view.height <= 0) {
            handle.finish(null); return handle
        }
        val dimensions = if (sourceSize == null) view.width to view.height else runCatching { sourceSize?.invoke(activity) }.getOrNull()
        if (dimensions == null || dimensions.first <= 0 || dimensions.second <= 0) { handle.finish(null); return handle }
        val scale = minOf(1.0, 1600.0 / max(dimensions.first, dimensions.second))
        val width = max(1, (dimensions.first * scale).roundToInt())
        val height = max(1, (dimensions.second * scale).roundToInt())
        // A cancelled PixelCopy/PNG job still owns its bitmap until that job returns.
        if (!busy.compareAndSet(false, true)) { handle.finish(null); return handle }
        var allocated = false
        val bitmap = try { Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { allocated = true } }
        catch (_: Exception) { null }
        catch (_: OutOfMemoryError) { null }
        finally { if (!allocated) busy.set(false) }
        if (bitmap == null) { handle.finish(null); return handle }

        fun releaseBitmap() {
            try { bitmap.recycle() } catch (_: Exception) { }
            finally { busy.set(false) }
        }

        fun finishCapture(ok: Boolean) {
            if (!ok || handle.cancelled.get()) {
                releaseBitmap()
                handle.finish(null)
                return
            }
            var queued = false
            try {
                worker.execute {
                    val screenshot = try {
                        if (handle.cancelled.get()) null else ByteArrayOutputStream().use { stream ->
                            if (bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) RelayScreenshot(stream.toByteArray(), width, height) else null
                        }
                    } catch (_: Exception) { null }
                    catch (_: OutOfMemoryError) { null }
                    finally { releaseBitmap() }
                    var posted = false
                    try {
                        posted = main.post {
                            var usable = false
                            try {
                                val source = sourceWindow.get()
                                usable = source != null && (source.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) == 0
                            } catch (_: Exception) { }
                            finally { if (!usable) screenshot?.clear() }
                            handle.finish(if (usable) screenshot else null)
                        }
                    } catch (_: Exception) { }
                    finally { if (!posted) screenshot?.clear() }
                }
                queued = true
            } catch (_: Exception) { }
            finally { if (!queued) releaseBitmap() }
            if (!queued) handle.finish(null)
        }

        if (sourceCapture != null) {
            val completed = AtomicBoolean(false)
            try { sourceCapture.invoke(activity, bitmap) { ok -> if (completed.compareAndSet(false, true)) finishCapture(ok) } }
            catch (_: Exception) { if (completed.compareAndSet(false, true)) finishCapture(false) }
            catch (_: OutOfMemoryError) { if (completed.compareAndSet(false, true)) finishCapture(false) }
        } else if (Build.VERSION.SDK_INT >= 26) {
            var requested = false
            try {
                PixelCopy.request(window, bitmap, { status -> finishCapture(status == PixelCopy.SUCCESS) }, main)
                requested = true
            } catch (_: Exception) { }
            finally { if (!requested) releaseBitmap() }
            if (!requested) handle.finish(null)
        } else {
            // Only Android 7: ordinary views; separate hardware surfaces may be absent.
            var ok = false
            try {
                val canvas = Canvas(bitmap)
                canvas.scale(scale.toFloat(), scale.toFloat())
                view.draw(canvas)
                ok = true
            } catch (_: Exception) { }
            finally { if (!ok) releaseBitmap() }
            if (ok) finishCapture(true) else handle.finish(null)
        }
        return handle
    }
}
