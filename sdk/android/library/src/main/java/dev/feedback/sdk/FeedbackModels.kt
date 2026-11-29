package dev.feedback.sdk

import org.json.JSONArray
import org.json.JSONObject
import java.util.Collections

data class FeedbackConfiguration(
    val appId: String? = null,
    val appVersion: String? = null,
    val appBuild: String? = null,
    val context: Map<String, Any?> = emptyMap(),
    /** Host privacy restriction; true never overrides backend capture disabling. */
    val screenshotEnabled: Boolean = true,
    /** Local-mode preference; connected clients use the backend shake setting. */
    val shakeEnabled: Boolean = false,
    val sdkPlatform: String = "android",
)

data class FeedbackOpenOptions(
    val context: Map<String, Any?>? = null,
    val screenshotEnabled: Boolean = true,
)

/** Built-in delivery uses only these request timeouts; custom callbacks keep their own policy. */
data class FeedbackDeliveryConfiguration(
    val baseUrl: String,
    val projectId: String,
    val triggerId: String,
    val publishableKey: String,
    val connectTimeoutMillis: Int = 15_000,
    val readTimeoutMillis: Int = 30_000,
)

internal data class FeedbackRuntimeConfiguration(val enabled: Boolean, val screenshotEnabled: Boolean, val shakeEnabled: Boolean, val type: String) {
    companion object {
        fun fromJson(value: JSONObject): FeedbackRuntimeConfiguration {
            require((value.opt("schemaVersion") as? Number)?.toDouble() == 1.0) { "Unsupported feedback configuration." }
            fun boolean(name: String) = value.opt(name) as? Boolean ?: throw IllegalArgumentException("Invalid feedback configuration.")
            val type = value.opt("type") as? String
            require(type == "form" || type == "event") { "Unsupported trigger type." }
            return FeedbackRuntimeConfiguration(boolean("enabled"), boolean("screenshotEnabled"), boolean("shakeEnabled"), type)
        }
    }
}

data class FeedbackInvocationOptions(val context: Map<String, Any?>? = null, val screenshotEnabled: Boolean = true, val reportId: String? = null)
data class FeedbackInvocationResult(val status: String, val reportId: String? = null)
class FeedbackInvocationException(val reportId: String, message: String = "Could not submit the event. Retry using the same reportId.") : Exception(message)

data class FeedbackApp(val id: String, val version: String?, val build: String?)
data class FeedbackSdk(val name: String = "feedback-android", val version: String = "0.1.0", val platform: String = "android")

/** Owns a detached PNG. [data] returns a copy so callers cannot mutate the active draft. */
class FeedbackScreenshot(data: ByteArray, val width: Int, val height: Int) {
    private val bytes = data.copyOf()
    val data: ByteArray get() = bytes.copyOf()
    val mimeType: String get() = "image/png"
    val byteSize: Int get() = bytes.size
    internal fun clear() { bytes.fill(0) }
}

data class FeedbackReport(
    val id: String,
    val invokedAt: String,
    val trigger: String,
    val message: String,
    val app: FeedbackApp,
    val sdk: FeedbackSdk,
    val device: Map<String, Any?>,
    val context: Map<String, Any?>,
    val screenshot: FeedbackScreenshot?,
    val type: String = "form",
    val data: FeedbackPayload? = null,
) {
    /** Metadata plus the screenshot descriptor. Binary image data is deliberately omitted. */
    fun toJson(): JSONObject = JSONObject().apply {
        put("type", type); data?.let { put("data", it.toJson()) }
        put("id", id); put("invokedAt", invokedAt); put("trigger", trigger); put("message", message)
        put("app", JSONObject().apply {
            put("id", app.id)
            app.version?.let { put("version", it) }; app.build?.let { put("build", it) }
        })
        put("sdk", JSONObject().put("name", sdk.name).put("version", sdk.version).put("platform", sdk.platform))
        put("device", JsonSnapshot.toJson(device)); put("context", JsonSnapshot.toJson(context))
        screenshot?.let {
            put("screenshot", JSONObject().put("mimeType", it.mimeType).put("width", it.width).put("height", it.height).put("byteSize", it.byteSize))
        }
    }
}

internal object JsonSnapshot {
    fun copyMap(input: Map<String, Any?>): Map<String, Any?> = copy(input, 0) as Map<String, Any?>

    private fun copy(value: Any?, depth: Int): Any? {
        require(depth <= 32) { "Context nesting cannot exceed 32 levels." }
        return when (value) {
            null, is String, is Boolean -> value
            is Number -> {
                require(value is Byte || value is Short || value is Int || value is Long || value is Float || value is Double) {
                    "Context numbers must be standard finite JSON numbers."
                }
                require(value.toDouble().isFinite()) { "Context numbers must be finite." }
                value
            }
            is Map<*, *> -> {
                val result = LinkedHashMap<String, Any?>()
                value.forEach { (key, child) ->
                    require(key is String) { "Context object keys must be strings." }
                    result[key] = copy(child, depth + 1)
                }
                Collections.unmodifiableMap(result)
            }
            is List<*> -> Collections.unmodifiableList(value.map { copy(it, depth + 1) })
            else -> throw IllegalArgumentException("Context accepts only JSON scalars, lists and string-keyed maps.")
        }
    }

    fun toJson(value: Any?): Any = when (value) {
        null -> JSONObject.NULL
        is Map<*, *> -> JSONObject().apply { value.forEach { (key, child) -> put(key as String, toJson(child)) } }
        is List<*> -> JSONArray().apply { value.forEach { put(toJson(it)) } }
        else -> value
    }
}
