package app.feedbackrelay.example

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ApplicationInfo
import android.content.res.Resources
import android.os.Build
import android.os.StrictMode
import android.view.View
import android.view.Window
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executor

@RunWith(AndroidJUnit4::class)
class RelayDiagnosticsTest {
    // Keep the diagnostics collector internal; exercise its real Android calls without
    // adding test hooks or a second instrumentation dependency to the library.
    private val collector = Class.forName("app.feedbackrelay.sdk.AndroidDiagnostics")
    private val instance = collector.getField("INSTANCE").get(null)
    private val collect = collector.getMethod("collect", android.content.Context::class.java)
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    @Suppress("UNCHECKED_CAST")
    private fun snapshot(activity: Activity) = collect.invoke(instance, activity) as Map<String, Any?>

    @Test fun snapshotUsesValidUnitsAndDoesNotReadOrWriteDiskOnTheUiThread() {
        val violations = CopyOnWriteArrayList<Throwable>()
        lateinit var result: Map<String, Any?>
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                snapshot(activity) // Warm class loading before measuring the collector's disk access.
                val previous = StrictMode.getThreadPolicy()
                try {
                    if (Build.VERSION.SDK_INT >= 28) StrictMode.setThreadPolicy(
                        StrictMode.ThreadPolicy.Builder().detectDiskReads().detectDiskWrites()
                            .penaltyListener(Executor { it.run() }) { violations.add(it) }.build(),
                    )
                    result = snapshot(activity)
                } finally { StrictMode.setThreadPolicy(previous) }
            }
            instrumentation.waitForIdleSync()
        }
        assertTrue("Diagnostics must not introduce UI-thread filesystem access: $violations", violations.isEmpty())
        assertEquals(Build.VERSION.SDK_INT, result["osApiLevel"])
        assertTrue((result["memoryTotalBytes"] as Number).toLong() > 0)
        assertTrue((result["memoryAvailableSystemBytes"] as Number).toLong() in 0..(result["memoryTotalBytes"] as Number).toLong())
        assertTrue(result["memoryLow"] is Boolean)
        assertTrue((result["processorCount"] as Number).toInt() > 0)
        assertTrue(result["lowPowerMode"] is Boolean)
        assertTrue(result["appearance"] in listOf("light", "dark"))
        assertTrue(result["layoutDirection"] in listOf("ltr", "rtl"))
        assertTrue((result["fontScale"] as Number).toDouble() > 0)
        assertTrue((result["displayWidthPixels"] as Number).toInt() > 0)
        assertTrue((result["displayHeightPixels"] as Number).toInt() > 0)
        assertTrue((result["displayRefreshRateHz"] as Number).toDouble() > 0)
        if (Build.VERSION.SDK_INT >= 29) assertTrue(result["thermalState"] in listOf("none", "light", "moderate", "severe", "critical", "emergency", "shutdown"))
        val insets = result["safeAreaInsets"] as? Map<*, *>
        insets?.let {
            assertEquals(setOf("top", "right", "bottom", "left"), it.keys)
            it.values.forEach { value -> assertTrue((value as Number).toDouble() >= 0) }
        }
        for (key in listOf("storageTotalBytes", "storageAvailableBytes", "locale", "ssid", "ipAddress", "securityPatch", "permissions")) assertFalse(result.containsKey(key))
        // JSONObject rejects non-finite numbers anywhere in the captured report.
        JSONObject(result).toString()
        try { (result as MutableMap<String, Any?>)["extra"] = true; fail("Expected detached read-only diagnostics") } catch (_: UnsupportedOperationException) { }
    }

    @Test fun deniedServicesAndInvalidUiMetricsDoNotDropOtherDiagnosticsOrLeakSentinels() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { host ->
                val initial = snapshot(host)
                val resources = host.resources
                val fontScale = resources.configuration.fontScale
                val density = resources.displayMetrics.density
                val direction = host.window.decorView.layoutDirection
                val flags = host.applicationInfo.flags
                try {
                    host.applicationInfo.flags = flags or ApplicationInfo.FLAG_SUPPORTS_RTL
                    val overrideDirection = if (resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_LTR) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
                    host.window.decorView.layoutDirection = overrideDirection
                    assertEquals("Fixture must resolve the explicit host direction", overrideDirection, host.window.decorView.layoutDirection)
                    assertEquals(if (overrideDirection == View.LAYOUT_DIRECTION_RTL) "rtl" else "ltr", snapshot(host)["layoutDirection"])
                    resources.configuration.fontScale = Float.NaN
                    resources.displayMetrics.density = Float.NaN
                    val activity = object : Activity() {
                        override fun getResources(): Resources = resources
                        override fun getWindow(): Window = host.window
                        override fun getSystemService(name: String): Any? = throw SecurityException("Unavailable service")
                        override fun checkSelfPermission(permission: String): Int = PackageManager.PERMISSION_DENIED
                        override fun registerReceiver(receiver: BroadcastReceiver?, filter: IntentFilter): Intent? = throw SecurityException("Unavailable battery state")
                    }
                    val result = snapshot(activity)
                    assertEquals(Build.VERSION.SDK_INT, result["osApiLevel"])
                    assertTrue((result["processorCount"] as Number).toInt() > 0)
                    for (key in listOf("memoryTotalBytes", "memoryAvailableSystemBytes", "memoryLow", "fontScale", "viewport", "safeAreaInsets", "lowPowerMode", "thermalState", "networkType", "networkMetered", "networkValidated", "dataSaverEnabled", "batteryLevel", "batteryState")) assertFalse("Unavailable $key must be absent", result.containsKey(key))
                    assertEquals(fontScale.toDouble(), initial["fontScale"])
                    JSONObject(result).toString()
                } finally {
                    resources.configuration.fontScale = fontScale
                    resources.displayMetrics.density = density
                    host.applicationInfo.flags = flags
                    host.window.decorView.layoutDirection = direction
                }
            }
        }
    }
}
