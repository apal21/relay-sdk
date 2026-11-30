package app.feedbackrelay.sdk

import org.json.JSONArray
import org.json.JSONObject
import java.util.Collections
import java.util.IdentityHashMap

internal object JsonSnapshot {
    class UnsupportedValue(message: String) : IllegalArgumentException(message)
    fun copyMap(input: Map<String, Any?>): Map<String, Any?> = copy(input) as Map<String, Any?>

    fun copy(input: Any?): Any? {
        val parents = IdentityHashMap<Any, Boolean>()
        var remaining = 64 * 1024
        var nodes = 0
        fun spend(size: Int) { remaining -= size; require(remaining >= 0) { "JSON exceeds 64 KiB." } }
        fun text(value: String): String {
            require(value.length <= remaining) { "JSON exceeds 64 KiB." }
            spend(utf8(JSONObject.quote(value)).size)
            return value
        }
        fun visit(value: Any?, depth: Int): Any? {
            require(depth <= 32) { "JSON nesting cannot exceed 32 levels." }
            require(++nodes <= 10_000) { "JSON cannot contain more than 10,000 values." }
            if (value == null || value === JSONObject.NULL) { spend(4); return null }
            return when (value) {
                is String -> text(value)
                is CharSequence -> {
                    require(value.length <= 64 * 1024) { "JSON exceeds 64 KiB." }
                    text(value.toString())
                }
                is Char -> text(value.toString())
                is Boolean -> { spend(if (value) 4 else 5); value }
                is Number -> {
                    if (value !is Byte && value !is Short && value !is Int && value !is Long && value !is Float && value !is Double) throw UnsupportedValue("Use standard finite JSON numbers.")
                    if (!value.toDouble().isFinite()) throw UnsupportedValue("JSON numbers must be finite.")
                    spend(JSONObject.numberToString(value).length); value
                }
                else -> {
                    if (parents.put(value, true) != null) throw UnsupportedValue("JSON cannot contain circular references.")
                    try {
                        spend(2)
                        when (value) {
                            is Map<*, *> -> {
                                val result = LinkedHashMap<String, Any?>()
                                value.forEach { (key, child) ->
                                    if (key !is String) throw UnsupportedValue("JSON object keys must be strings.")
                                    spend(if (result.isEmpty()) 1 else 2)
                                    result[text(key)] = visit(child, depth + 1)
                                }
                                Collections.unmodifiableMap(result)
                            }
                            is List<*> -> {
                                require(value.size in 0..(10_000 - nodes)) { "JSON cannot contain more than 10,000 values." }
                                Collections.unmodifiableList(value.mapIndexed { index, child -> if (index > 0) spend(1); visit(child, depth + 1) })
                            }
                            is JSONObject -> {
                                val result = LinkedHashMap<String, Any?>()
                                value.keys().forEach { key -> spend(if (result.isEmpty()) 1 else 2); result[text(key)] = visit(value.get(key), depth + 1) }
                                Collections.unmodifiableMap(result)
                            }
                            is JSONArray -> {
                                require(value.length() in 0..(10_000 - nodes)) { "JSON cannot contain more than 10,000 values." }
                                Collections.unmodifiableList((0 until value.length()).map { index -> if (index > 0) spend(1); visit(value.get(index), depth + 1) })
                            }
                            else -> if (value.javaClass.isArray) {
                                val length = java.lang.reflect.Array.getLength(value)
                                require(length in 0..(10_000 - nodes)) { "JSON cannot contain more than 10,000 values." }
                                Collections.unmodifiableList((0 until length).map { index ->
                                    if (index > 0) spend(1)
                                    visit(java.lang.reflect.Array.get(value, index), depth + 1)
                                })
                            } else throw UnsupportedValue("Use JSON scalars, arrays, lists and string-keyed maps.")
                        }
                    } finally { parents.remove(value) }
                }
            }
        }
        return visit(input, 0)
    }

    fun toJson(value: Any?): Any = when (value) {
        null -> JSONObject.NULL
        is Map<*, *> -> JSONObject().apply { value.forEach { (key, child) -> put(key as String, toJson(child)) } }
        is List<*> -> JSONArray().apply { value.forEach { put(toJson(it)) } }
        else -> value
    }

    fun validUnicode(value: String): Boolean = firstUnpairedSurrogate(value) < 0

    /** JSON permits escaped lone UTF-16 code units; Charset's replacement byte would lose them. */
    fun utf8(json: String): ByteArray {
        val first = firstUnpairedSurrogate(json)
        if (first < 0) return json.toByteArray(Charsets.UTF_8)
        val escaped = StringBuilder(json.length).append(json, 0, first)
        var index = first
        val hex = "0123456789abcdef"
        while (index < json.length) {
            val char = json[index++]
            if (char.isHighSurrogate() && index < json.length && json[index].isLowSurrogate()) {
                escaped.append(char).append(json[index++])
            } else if (char.isSurrogate()) {
                escaped.append("\\u").append(hex[char.code shr 12]).append(hex[(char.code shr 8) and 15])
                    .append(hex[(char.code shr 4) and 15]).append(hex[char.code and 15])
            } else escaped.append(char)
        }
        return escaped.toString().toByteArray(Charsets.UTF_8)
    }

    private fun firstUnpairedSurrogate(value: String): Int {
        var index = 0
        while (index < value.length) {
            val char = value[index++]
            if (char.isHighSurrogate()) {
                if (index == value.length || !value[index].isLowSurrogate()) return index - 1
                index++
            } else if (char.isLowSurrogate()) return index - 1
        }
        return -1
    }
}
