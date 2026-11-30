package app.feedbackrelay.sdk

import org.json.JSONObject
import java.util.concurrent.atomic.AtomicReference

internal data class RelaySdk(val name: String = "relay-android", val version: String = "0.1.0", val platform: String = "android")

data class RelayConfiguration(
    val teamId: String,
    val relayId: String,
    val publishableKey: String,
    val baseUrl: String = "https://api.feedbackrelay.app",
    val context: Map<String, Any?> = emptyMap(),
    val screenshotEnabled: Boolean = true,
    val appId: String? = null,
    val appVersion: String? = null,
    val appBuild: String? = null,
    val connectTimeoutMillis: Int = 15_000,
    val readTimeoutMillis: Int = 30_000,
)

data class RelaySendOptions(val submissionId: String? = null, val context: Map<String, Any?>? = null, val screenshotEnabled: Boolean? = null)
data class RelayReceipt(val id: String, val submissionId: String, val receivedAt: String)
class RelaySendException(val submissionId: String, val code: String, message: String) : Exception(message)

class RelayOperation internal constructor(val submissionId: String, cancel: () -> Unit) {
    private val action = AtomicReference<(() -> Unit)?>(cancel)
    fun cancel() { action.getAndSet(null)?.invoke() }
    internal fun release() { action.set(null) }
}

internal data class RelayUploadLimits(val maxFiles: Long = 10, val maxFileBytes: Long = 3_145_728, val maxTotalFileBytes: Long = 3_145_728)
internal data class RelayRuntimeConfiguration(val enabled: Boolean, val screenshotEnabled: Boolean, val uploadLimits: RelayUploadLimits = RelayUploadLimits()) {
    companion object {
        fun fromJson(value: JSONObject): RelayRuntimeConfiguration {
            require((value.opt("schemaVersion") as? Number)?.toDouble() == 2.0) { "Unsupported relay configuration." }
            val enabled = value.opt("enabled") as? Boolean ?: throw IllegalArgumentException("Invalid relay configuration.")
            val screenshot = value.opt("screenshotEnabled") as? Boolean ?: throw IllegalArgumentException("Invalid relay configuration.")
            val limits = if (value.has("uploadLimits")) {
                val source = value.opt("uploadLimits") as? JSONObject ?: throw IllegalArgumentException("Invalid upload limits.")
                fun limit(key: String): Long {
                    val number = (source.opt(key) as? Number)?.toDouble() ?: throw IllegalArgumentException("Invalid upload limit.")
                    require(number.isFinite() && number in 0.0..9_007_199_254_740_991.0 && number % 1.0 == 0.0) { "Invalid upload limit." }
                    return number.toLong()
                }
                RelayUploadLimits(limit("maxFiles"), limit("maxFileBytes"), limit("maxTotalFileBytes"))
            } else RelayUploadLimits()
            return RelayRuntimeConfiguration(enabled, screenshot, limits)
        }
    }
}

internal data class RelayEnvelope(
    val submissionId: String, val invokedAt: String, val kind: String, val data: Any?,
    val app: RelayApp, val sdk: RelaySdk, val device: Map<String, Any?>, val context: Map<String, Any?>,
    val screenshot: RelayScreenshot?,
    val multipart: RelayMultipart? = null,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("schemaVersion", 2); put("submissionId", submissionId); put("invokedAt", invokedAt); put("kind", kind)
        if (multipart == null) put("data", JsonSnapshot.toJson(data))
        put("context", JsonSnapshot.toJson(context)); put("device", JsonSnapshot.toJson(device))
        put("app", JSONObject().put("id", app.id).apply { app.version?.let { put("version", it) }; app.build?.let { put("build", it) } })
        put("sdk", JSONObject().put("name", sdk.name).put("version", sdk.version).put("platform", sdk.platform))
        screenshot?.let { put("screenshot", JSONObject().put("mimeType", it.mimeType).put("width", it.width).put("height", it.height).put("byteSize", it.byteSize)) }
    }
}
