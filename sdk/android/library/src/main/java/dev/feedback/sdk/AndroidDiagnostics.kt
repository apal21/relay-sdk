package dev.feedback.sdk

import android.Manifest
import android.app.Activity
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

internal object AndroidDiagnostics {
    fun app(application: Application, config: FeedbackConfiguration): FeedbackApp {
        val info = runCatching { application.packageManager.getPackageInfo(application.packageName, 0) }.getOrNull()
        val build = info?.let { if (Build.VERSION.SDK_INT >= 28) it.longVersionCode.toString() else @Suppress("DEPRECATION") it.versionCode.toString() }
        return FeedbackApp(config.appId ?: application.packageName, config.appVersion ?: info?.versionName, config.appBuild ?: build)
    }

    fun collect(activity: Activity): Map<String, Any?> {
        val result = linkedMapOf<String, Any?>(
            "osName" to "Android", "osVersion" to Build.VERSION.RELEASE,
            "model" to Build.MODEL, "manufacturer" to Build.MANUFACTURER,
        )
        val metrics = activity.resources.displayMetrics
        val view = activity.window.decorView
        result["viewport"] = mapOf(
            "width" to view.width / metrics.density.toDouble(),
            "height" to view.height / metrics.density.toDouble(),
            "scale" to metrics.density.toDouble(),
            "orientation" to if (activity.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) "landscape" else "portrait",
        )
        activity.resources.configuration.locales.get(0)?.let { result["language"] = it.toLanguageTag() }
        runCatching {
            val battery = activity.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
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
        if (activity.checkSelfPermission(Manifest.permission.ACCESS_NETWORK_STATE) == PackageManager.PERMISSION_GRANTED) {
            runCatching {
                val manager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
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
            }
        }
        return JsonSnapshot.copyMap(result)
    }
}
