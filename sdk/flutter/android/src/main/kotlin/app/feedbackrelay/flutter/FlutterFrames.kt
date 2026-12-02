package app.feedbackrelay.flutter

import android.app.Activity
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import io.flutter.embedding.android.FlutterImageView
import io.flutter.embedding.engine.renderer.FlutterRenderer
import io.flutter.embedding.engine.renderer.RenderSurface
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

/** Reads the existing Flutter render surface without changing its rendering mode. */
class FlutterFrames(private val renderer: FlutterRenderer?) {
    private var cached = WeakReference<View>(null)

    fun dimensions(activity: Activity): Pair<Int, Int>? = source(activity)?.let { it.width to it.height }

    fun capture(activity: Activity, target: Bitmap, done: (Boolean) -> Unit) {
        val view = source(activity)
        if (view == null || secure(activity)) { done(false); return }
        val completed = AtomicBoolean(false)
        val finish = { ok: Boolean ->
            if (completed.compareAndSet(false, true)) {
                val usable = try { ok && !activity.isDestroyed && !activity.isFinishing && !activity.isChangingConfigurations &&
                    activity.hasWindowFocus() && !secure(activity) && valid(view, activity) } catch (_: Exception) { false }
                try { done(usable) } catch (_: Exception) {}
            }
        }
        try {
            when (view) {
                is SurfaceView -> PixelCopy.request(view, target, { finish(it == PixelCopy.SUCCESS) }, main)
                is TextureView -> finish(view.getBitmap(target) != null)
                is FlutterImageView -> PixelCopy.request(view.surface, target, { finish(it == PixelCopy.SUCCESS) }, main)
                else -> finish(false)
            }
        } catch (_: Exception) { finish(false) }
        catch (_: OutOfMemoryError) { finish(false) }
    }

    private fun source(activity: Activity): View? {
        if (Looper.myLooper() != main.looper || renderer?.isDisplayingFlutterUi != true || secure(activity)) return null
        cached.get()?.takeIf { valid(it, activity) }?.let { return it }
        val root = activity.window.peekDecorView() ?: return null
        val queue = ArrayDeque<View>(); queue.add(root)
        var visited = 0
        while (queue.isNotEmpty() && visited++ < 1000) {
            val view = queue.removeFirst()
            if (valid(view, activity)) { cached = WeakReference(view); return view }
            if (view is ViewGroup) for (index in 0 until view.childCount) {
                if (queue.size + visited >= 1000) break
                queue.addLast(view.getChildAt(index))
            }
        }
        cached.clear(); return null
    }

    private fun valid(view: View, activity: Activity) =
        (view is SurfaceView || view is TextureView || view.javaClass === FlutterImageView::class.java) &&
        view is RenderSurface && view.attachedRenderer === renderer &&
        view.isAttachedToWindow && view.isShown && view.width > 0 && view.height > 0 && view.rootView === activity.window.peekDecorView()

    private fun secure(activity: Activity) = (activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0

    companion object { private val main = Handler(Looper.getMainLooper()) }
}
