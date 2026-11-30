package app.feedbackrelay.sdk

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.view.View
import android.view.WindowInsets
import java.util.Collections

internal object AndroidDiagnostics {
    fun app(application: Application, appId: String? = null, appVersion: String? = null, appBuild: String? = null): RelayApp {
        val info = runCatching { application.packageManager.getPackageInfo(application.packageName, 0) }.getOrNull()
        val build = info?.let { if (Build.VERSION.SDK_INT >= 28) it.longVersionCode.toString() else @Suppress("DEPRECATION") it.versionCode.toString() }
        return RelayApp(appId ?: application.packageName, appVersion ?: info?.versionName, appBuild ?: build)
    }

    fun collect(context: Context): Map<String, Any?> {
        val activity = context as? Activity
        val result = linkedMapOf<String, Any?>(
            "osName" to "Android", "osVersion" to Build.VERSION.RELEASE,
            "model" to Build.MODEL, "manufacturer" to Build.MANUFACTURER,
            "osApiLevel" to Build.VERSION.SDK_INT,
        )
        runCatching {
            val config = context.resources.configuration
            config.locales.get(0)?.let { result["language"] = it.toLanguageTag() }
            when (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) {
                Configuration.UI_MODE_NIGHT_NO -> result["appearance"] = "light"
                Configuration.UI_MODE_NIGHT_YES -> result["appearance"] = "dark"
            }
            if (config.fontScale.isFinite() && config.fontScale > 0) result["fontScale"] = config.fontScale.toDouble()
        }
        runCatching {
            val density = context.resources.displayMetrics.density.toDouble()
            val view = activity?.window?.decorView ?: return@runCatching
            when (view.layoutDirection) {
                View.LAYOUT_DIRECTION_LTR -> result["layoutDirection"] = "ltr"
                View.LAYOUT_DIRECTION_RTL -> result["layoutDirection"] = "rtl"
            }
            if (density.isFinite() && density > 0) {
                result["viewport"] = mapOf(
                    "width" to view.width / density,
                    "height" to view.height / density,
                    "scale" to density,
                    "orientation" to if (context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) "landscape" else "portrait",
                )
                view.rootWindowInsets?.let { insets ->
                    val edges = if (Build.VERSION.SDK_INT >= 30) {
                        insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()).let {
                            intArrayOf(it.top, it.right, it.bottom, it.left)
                        }
                    } else {
                        @Suppress("DEPRECATION")
                        val stable = intArrayOf(insets.stableInsetTop, insets.stableInsetRight, insets.stableInsetBottom, insets.stableInsetLeft)
                        if (Build.VERSION.SDK_INT >= 28) insets.displayCutout?.let {
                            stable[0] = maxOf(stable[0], it.safeInsetTop)
                            stable[1] = maxOf(stable[1], it.safeInsetRight)
                            stable[2] = maxOf(stable[2], it.safeInsetBottom)
                            stable[3] = maxOf(stable[3], it.safeInsetLeft)
                        }
                        stable
                    }
                    if (edges.all { it >= 0 }) result["safeAreaInsets"] = mapOf(
                        "top" to edges[0] / density, "right" to edges[1] / density,
                        "bottom" to edges[2] / density, "left" to edges[3] / density,
                    )
                }
            }
        }
        runCatching {
            activity?.window?.decorView?.display?.mode?.let { mode ->
                if (mode.physicalWidth > 0) result["displayWidthPixels"] = mode.physicalWidth
                if (mode.physicalHeight > 0) result["displayHeightPixels"] = mode.physicalHeight
                if (mode.refreshRate.isFinite() && mode.refreshRate > 0) result["displayRefreshRateHz"] = mode.refreshRate.toDouble()
            }
        }
        runCatching { activity?.let { result["isInMultiWindowMode"] = it.isInMultiWindowMode } }
        runCatching { activity?.let { result["isInPictureInPictureMode"] = it.isInPictureInPictureMode } }
        runCatching {
            val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val memory = ActivityManager.MemoryInfo()
            manager?.getMemoryInfo(memory)
            if (manager != null && memory.totalMem > 0 && memory.availMem >= 0 && memory.availMem <= memory.totalMem) {
                result["memoryTotalBytes"] = memory.totalMem
                result["memoryAvailableSystemBytes"] = memory.availMem
                result["memoryLow"] = memory.lowMemory
            }
        }
        runCatching { Runtime.getRuntime().availableProcessors().takeIf { it > 0 }?.let { result["processorCount"] = it } }
        runCatching {
            (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.let { result["lowPowerMode"] = it.isPowerSaveMode }
        }
        if (Build.VERSION.SDK_INT >= 29) runCatching {
            val manager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val state = when (manager?.currentThermalStatus) {
                PowerManager.THERMAL_STATUS_NONE -> "none"
                PowerManager.THERMAL_STATUS_LIGHT -> "light"
                PowerManager.THERMAL_STATUS_MODERATE -> "moderate"
                PowerManager.THERMAL_STATUS_SEVERE -> "severe"
                PowerManager.THERMAL_STATUS_CRITICAL -> "critical"
                PowerManager.THERMAL_STATUS_EMERGENCY -> "emergency"
                PowerManager.THERMAL_STATUS_SHUTDOWN -> "shutdown"
                else -> null
            }
            state?.let { result["thermalState"] = it }
        }
        runCatching {
            val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            battery?.let {
                val level = it.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                val scale = it.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
                if (level >= 0 && scale > 0) result["batteryLevel"] = (level.toDouble() / scale).coerceIn(0.0, 1.0)
                result["batteryState"] = when (it.getIntExtra(BatteryManager.EXTRA_STATUS, -1)) {
                    BatteryManager.BATTERY_STATUS_CHARGING -> "charging"
                    BatteryManager.BATTERY_STATUS_FULL -> "full"
                    BatteryManager.BATTERY_STATUS_DISCHARGING, BatteryManager.BATTERY_STATUS_NOT_CHARGING -> "unplugged"
                    else -> "unknown"
                }
            }
        }
        runCatching {
            if (context.checkSelfPermission(Manifest.permission.ACCESS_NETWORK_STATE) == PackageManager.PERMISSION_GRANTED) {
                val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                val active = manager.activeNetwork
                val capabilities = active?.let { manager.getNetworkCapabilities(it) }
                result["networkType"] = when {
                    active == null -> "none"
                    capabilities == null -> "other"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                    else -> "other"
                }
                if (capabilities != null) {
                    result["networkMetered"] = !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
                    result["networkValidated"] = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                }
                when (manager.restrictBackgroundStatus) {
                    ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
                    ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED -> result["dataSaverEnabled"] = true
                    ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED -> result["dataSaverEnabled"] = false
                }
            }
        }
        return Collections.unmodifiableMap(result)
    }
}
