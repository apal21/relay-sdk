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
        if (done != null && !cancelled.get()) done(screenshot) else screenshot?.clear()
    }
}

internal class ScreenshotCapturer(private val main: Handler, private val worker: ExecutorService) {
    private val busy = AtomicBoolean(false)
    fun capture(activity: Activity, done: (RelayScreenshot?) -> Unit): CaptureHandle {
        val handle = CaptureHandle(done)
        // A cancelled PixelCopy/PNG job still owns its bitmap until that job returns.
        if (!busy.compareAndSet(false, true)) { handle.finish(null); return handle }
        val window = activity.window
        val sourceWindow = WeakReference(window)
        if ((window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0) {
            busy.set(false); handle.finish(null); return handle
        }
        val view = window.peekDecorView()
        if (view == null || !view.isAttachedToWindow || view.width <= 0 || view.height <= 0) {
            busy.set(false); handle.finish(null); return handle
        }
        val scale = minOf(1.0, 1600.0 / max(view.width, view.height))
        val width = max(1, (view.width * scale).roundToInt())
        val height = max(1, (view.height * scale).roundToInt())
        val bitmap = runCatching { Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888) }.getOrNull()
        if (bitmap == null) { busy.set(false); handle.finish(null); return handle }

        fun finishCapture(ok: Boolean) {
            if (!ok || handle.cancelled.get()) {
                bitmap.recycle()
                busy.set(false)
                handle.finish(null)
                return
            }
            try {
                worker.execute {
                    val screenshot = runCatching {
                        if (handle.cancelled.get()) null else ByteArrayOutputStream().use { stream ->
                            if (bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) RelayScreenshot(stream.toByteArray(), width, height) else null
                        }
                    }.getOrNull()
                    bitmap.recycle()
                    busy.set(false)
                    main.post {
                        val source = sourceWindow.get()
                        if (source == null || (source.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0) {
                            screenshot?.clear(); handle.finish(null)
                        } else handle.finish(screenshot)
                    }
                }
            } catch (_: java.util.concurrent.RejectedExecutionException) {
                bitmap.recycle()
                busy.set(false)
                handle.finish(null)
            }
        }

        if (Build.VERSION.SDK_INT >= 26) {
            try {
                PixelCopy.request(window, bitmap, { status -> finishCapture(status == PixelCopy.SUCCESS) }, main)
            } catch (_: Exception) {
                finishCapture(false)
            }
        } else {
            // Only Android 7: ordinary views; separate hardware surfaces may be absent.
            val ok = runCatching {
                val canvas = Canvas(bitmap)
                canvas.scale(scale.toFloat(), scale.toFloat())
                view.draw(canvas)
            }.isSuccess
            finishCapture(ok)
        }
        return handle
    }
}
