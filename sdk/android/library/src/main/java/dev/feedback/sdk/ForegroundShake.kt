package dev.feedback.sdk

import android.app.Activity
import android.app.Application
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Bundle
import android.os.SystemClock
import java.lang.ref.WeakReference
import java.util.Collections
import java.util.WeakHashMap
import kotlin.math.sqrt

internal class ShakeFilter(private val cooldownMillis: Long = 2_000) {
    private var lastPeak = Long.MIN_VALUE
    private var lastTrigger = Long.MIN_VALUE
    fun sample(gForce: Double, now: Long): Boolean {
        if (gForce < 2.7) return false
        if (lastTrigger != Long.MIN_VALUE && now - lastTrigger < cooldownMillis) return false
        if (lastPeak != Long.MIN_VALUE && now - lastPeak in 100..700) {
            lastPeak = Long.MIN_VALUE; lastTrigger = now; return true
        }
        if (lastPeak == Long.MIN_VALUE || now - lastPeak > 700) lastPeak = now
        return false
    }
    fun reset() { lastPeak = Long.MIN_VALUE }
}

internal class ForegroundShake(
    private val application: Application,
    private val onShake: (Activity) -> Unit,
    private val onResumed: (Activity) -> Unit,
    private val onPaused: (Activity) -> Unit,
    private val onDestroyed: (Activity) -> Unit,
) : Application.ActivityLifecycleCallbacks, SensorEventListener {
    private val manager = application.getSystemService(SensorManager::class.java)
    private val accelerometer = manager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
    private val filter = ShakeFilter()
    private var host = WeakReference<Activity>(null)
    private var registered = false
    private val paused = Collections.newSetFromMap(WeakHashMap<Activity, Boolean>())
    var enabled = false
        set(value) { field = value; update() }
    var suppressed = false
        set(value) { field = value; update() }

    init { application.registerActivityLifecycleCallbacks(this) }

    fun attach(activity: Activity) {
        if (canPresent(activity)) {
            host = WeakReference(activity); update()
        }
    }

    fun isResumed(activity: Activity): Boolean = host.get() === activity
    fun canPresent(activity: Activity): Boolean = !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus() && !paused.contains(activity)

    private fun update() {
        val shouldRegister = enabled && !suppressed && host.get() != null && accelerometer != null
        if (shouldRegister && !registered) registered = manager?.registerListener(this, accelerometer, SensorManager.SENSOR_DELAY_UI) == true
        if (!shouldRegister && registered) { manager?.unregisterListener(this); registered = false; filter.reset() }
    }

    fun destroy() {
        enabled = false; host.clear(); manager?.unregisterListener(this)
        paused.clear()
        application.unregisterActivityLifecycleCallbacks(this)
    }

    override fun onSensorChanged(event: SensorEvent) {
        if (!registered || event.values.size < 3) return
        val activity = host.get() ?: return
        if (activity.isFinishing || activity.isDestroyed || !activity.hasWindowFocus()) return
        val x = event.values[0] / SensorManager.GRAVITY_EARTH
        val y = event.values[1] / SensorManager.GRAVITY_EARTH
        val z = event.values[2] / SensorManager.GRAVITY_EARTH
        if (filter.sample(sqrt((x*x + y*y + z*z).toDouble()), SystemClock.elapsedRealtime())) onShake(activity)
    }
    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    override fun onActivityResumed(activity: Activity) {
        paused.remove(activity); host = WeakReference(activity); update(); onResumed(activity)
    }
    override fun onActivityPaused(activity: Activity) {
        paused.add(activity)
        if (host.get() === activity) { host.clear(); update() }
        onPaused(activity)
    }
    override fun onActivityDestroyed(activity: Activity) { if (host.get() === activity) { host.clear(); update() }; paused.remove(activity); onDestroyed(activity) }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
}
