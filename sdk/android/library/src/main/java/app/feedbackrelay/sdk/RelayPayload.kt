package app.feedbackrelay.sdk

import org.json.JSONObject
import java.math.BigDecimal
import java.math.BigInteger
import java.text.SimpleDateFormat
import java.util.Date
import java.util.IdentityHashMap
import java.util.Locale
import java.util.TimeZone

internal class RelayPayload private constructor(val type: String, val value: Any?, val truncated: Boolean) {
    fun toJson(): JSONObject = JSONObject().put("type", type).put("value", JsonSnapshot.toJson(value)).put("truncated", truncated)

    companion object {
        fun snapshot(input: Any?): RelayPayload {
            val snapshot = PayloadSnapshot()
            val value = snapshot.walk(input, "#", 0)
            val type = if (input === JSONObject.NULL) "null" else when (input) {
                null -> "null"
                is Throwable -> "error"
                is CharSequence, is Char -> "string"
                is Boolean -> "boolean"
                is Number -> "number"
                is List<*>, is org.json.JSONArray -> "array"
                else -> if (input.javaClass.isArray) "array" else "object"
            }
            val detached = JsonSnapshot.copyMap(mapOf("value" to value))["value"]
            val result = RelayPayload(type, detached, snapshot.truncated)
            return if (JsonSnapshot.utf8(result.toJson().toString()).size <= 32 * 1024) result
                else RelayPayload(type, mapOf("\$type" to "truncated", "reason" to "byte-limit"), true)
        }
    }
}

private class PayloadSnapshot {
    var truncated = false
    private var remaining = 24 * 1024
    private var nodes = 0
    private val started = System.nanoTime()
    private val seen = IdentityHashMap<Any, String>()
    private fun full() = remaining < 256 || nodes >= 500 || System.nanoTime() - started > 25_000_000
    private fun marker(type: String) = leaf(mapOf("\$type" to type))
    private fun leaf(value: Any?): Any? {
        val size = JsonSnapshot.utf8(if (value is String) JSONObject.quote(value) else JsonSnapshot.toJson(value).toString()).size
        if (size > remaining) { truncated = true; remaining = 0; return mapOf("\$type" to "truncated") }
        remaining -= size
        return value
    }
    private fun text(value: String, limit: Int = 8192): String {
        var result = value.take(limit)
        while (JsonSnapshot.utf8(result).size > limit) result = result.take(result.length * 3 / 4)
        if (result.length < value.length && result.lastOrNull()?.isHighSurrogate() == true && value[result.length].isLowSurrogate()) result = result.dropLast(1)
        if (result.length < value.length) truncated = true
        return result
    }
    private fun secret(key: String): Boolean {
        val name = key.lowercase(Locale.ROOT).replace("_", "").replace("-", "")
        return name.endsWith("token") || listOf("password", "passwd", "secret", "authorization", "cookie", "apikey", "privatekey").any(name::contains)
    }
    fun walk(value: Any?, path: String, depth: Int): Any? {
        if (++nodes > 500 || depth > 8 || full()) { truncated = true; return marker("truncated") }
        if (value === JSONObject.NULL) return leaf(null)
        when (value) {
            null -> return leaf(null)
            is String -> return leaf(text(value))
            is CharSequence -> return try {
                val length = value.length
                if (length > 8192) truncated = true
                var end = minOf(length, 8192)
                if (end < length && end > 0 && value[end - 1].isHighSurrogate() && value[end].isLowSurrogate()) end--
                leaf(text(value.subSequence(0, end).toString()))
            } catch (_: Exception) { marker("unavailable") }
            is Char -> return leaf(value.toString())
            is Boolean -> return leaf(value)
            is Byte, is Short, is Int -> return leaf(value)
            is Long -> return if (value in -9_007_199_254_740_991L..9_007_199_254_740_991L) leaf(value) else leaf(mapOf("\$type" to "number", "value" to value.toString()))
            is Float -> return if (value.isFinite()) leaf(value) else leaf(mapOf("\$type" to "number", "value" to value.toString()))
            is Double -> return if (value.isFinite()) leaf(value) else leaf(mapOf("\$type" to "number", "value" to value.toString()))
            is BigInteger -> { if (value.bitLength() > 4096) { truncated = true; return marker("bigint-too-large") }; return leaf(mapOf("\$type" to "bigint", "value" to value.toString())) }
            is BigDecimal -> { if (value.unscaledValue().bitLength() > 4096) { truncated = true; return marker("decimal-too-large") }; return leaf(mapOf("\$type" to "decimal", "value" to value.toString())) }
            is ByteArray -> return leaf(mapOf("\$type" to "bytes", "byteLength" to value.size))
            is Date -> return leaf(mapOf("\$type" to "date", "value" to SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(value)))
            is Enum<*> -> return leaf(mapOf("\$type" to value.javaClass.name, "value" to value.name))
        }
        value ?: return null
        seen[value]?.let { return leaf(mapOf("\$ref" to it)) }
        seen[value] = path
        return try {
            when (value) {
                is JSONObject -> walk(value.keys().asSequence().take(51).associateWith { value.opt(it) }, path, depth)
                is org.json.JSONArray -> walk((0 until minOf(value.length(), 51)).map { value.opt(it) }, path, depth)
                is Throwable -> {
                    val result = linkedMapOf<String, Any?>("\$type" to "error")
                    fun add(key: String, item: Any?) { if (!full()) result[key] = walk(item, "$path/$key", depth + 1) else truncated = true }
                    add("name", value.javaClass.name); add("message", value.message)
                    val stack = value.stackTrace
                    if (stack.size > 50) truncated = true
                    add("stack", stack.take(50).map { "${text(it.className, 512)}.${text(it.methodName, 256)}(${text(it.fileName ?: "Unknown", 512)}:${it.lineNumber})" })
                    value.cause?.let { add("cause", it) }
                    val suppressed = value.suppressed
                    if (suppressed.isNotEmpty()) add("suppressed", suppressed)
                    result
                }
                is Map<*, *> -> {
                    val entries = value.entries.take(51)
                    if (entries.size > 50) truncated = true
                    if (entries.take(50).all { it.key is String }) {
                        val result = linkedMapOf<String, Any?>()
                        for (entry in entries.take(50)) {
                            if (full()) { truncated = true; result["\$truncated"] = true; break }
                            val key = entry.key as String
                            if (key.length > 128) { truncated = true; continue }
                            remaining -= JsonSnapshot.utf8(JSONObject.quote(key)).size + 2
                            result[key] = if (secret(key)) marker("redacted") else walk(entry.value, "$path/${key.replace("~", "~0").replace("/", "~1")}", depth + 1)
                        }
                        result
                    } else mapOf("\$type" to "map", "values" to entries.take(50).mapIndexed { index, entry ->
                        listOf(walk(entry.key, "$path/values/$index/0", depth + 1),
                            if (entry.key is String && secret(entry.key as String)) marker("redacted") else walk(entry.value, "$path/values/$index/1", depth + 1))
                    })
                }
                is Iterable<*> -> {
                    val result = mutableListOf<Any?>()
                    val itemsPath = if (value is Set<*>) "$path/values" else path
                    for (item in value) {
                        if (result.size >= 50 || full()) { truncated = true; result.add(marker("truncated")); break }
                        result.add(walk(item, "$itemsPath/${result.size}", depth + 1)); remaining--
                    }
                    if (value is Set<*>) mapOf("\$type" to "set", "values" to result) else result
                }
                else -> if (value.javaClass.isArray) {
                    val result = mutableListOf<Any?>()
                    val size = java.lang.reflect.Array.getLength(value)
                    for (index in 0 until minOf(size, 50)) {
                        if (full()) { truncated = true; break }
                        result.add(walk(java.lang.reflect.Array.get(value, index), "$path/$index", depth + 1))
                    }
                    if (size > result.size) truncated = true
                    result
                } else {
                    val result = linkedMapOf<String, Any?>("\$type" to value.javaClass.name)
                    var count = 0
                    val declared = if (appDefined(value.javaClass)) value.javaClass.declaredFields.toList() else emptyList()
                    for (field in (declared + value.javaClass.fields).distinctBy { it.name }) {
                        if (java.lang.reflect.Modifier.isStatic(field.modifiers) || java.lang.reflect.Modifier.isTransient(field.modifiers) || field.isSynthetic || field.name.endsWith("\$delegate")) continue
                        if (count++ >= 50 || full()) { truncated = true; result["\$truncated"] = true; break }
                        remaining -= field.name.length + 3
                        result[field.name] = if (secret(field.name)) marker("redacted")
                            else try {
                                if (appDefined(field.declaringClass)) field.isAccessible = true
                                walk(field.get(value), "$path/${field.name.replace("~", "~0").replace("/", "~1")}", depth + 1)
                            } catch (_: Exception) { marker("unavailable") }
                    }
                    result // Stored application fields only; getters/toString and private platform fields are never invoked.
                }
            }
        } catch (_: Exception) { marker("unavailable") }
    }
    private fun appDefined(type: Class<*>): Boolean {
        if (type.classLoader === Any::class.java.classLoader) return false
        val name = type.name
        return !name.startsWith("java.") && !name.startsWith("javax.") && !name.startsWith("android.") && !name.startsWith("androidx.") &&
            !name.startsWith("kotlin.") && !name.startsWith("sun.") && !name.startsWith("dalvik.") && !name.startsWith("com.android.")
    }
}
