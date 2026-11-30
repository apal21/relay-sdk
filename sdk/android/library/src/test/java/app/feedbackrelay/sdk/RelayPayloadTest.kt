package app.feedbackrelay.sdk

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.math.BigDecimal
import java.math.BigInteger
import java.util.Date

class RelayPayloadTest {
    @Test fun scalarTypesAndLargeNumbersRemainJsonSafe() {
        assertEquals("hello", RelayPayload.snapshot("hello").value)
        assertEquals("hello", RelayPayload.snapshot(StringBuilder("hello")).value)
        assertEquals("\uD800", RelayPayload.snapshot("\uD800").value)
        val mixed = RelayPayload.snapshot(mapOf("text" to StringBuffer("kept text"), "error" to IllegalStateException("example"))).toJson()
        assertEquals("kept text", mixed.getJSONObject("value").getString("text"))
        assertEquals("null", RelayPayload.snapshot(null).type)
        assertEquals("NaN", RelayPayload.snapshot(Double.NaN).toJson().getJSONObject("value").getString("value"))
        assertEquals(Long.MAX_VALUE.toString(), RelayPayload.snapshot(Long.MAX_VALUE).toJson().getJSONObject("value").getString("value"))
        assertEquals("123", RelayPayload.snapshot(BigInteger("123")).toJson().getJSONObject("value").getString("value"))
        assertEquals("array", RelayPayload.snapshot(intArrayOf(1, 2)).type)
        val json = RelayPayload.snapshot(org.json.JSONArray().put(42).put(JSONObject.NULL))
        assertEquals("array", json.type)
        assertEquals(42, json.toJson().getJSONArray("value").getInt(0))
        assertTrue(json.toJson().getJSONArray("value").isNull(1))
    }

    @Test fun cyclesAndSharedReferencesDoNotRecurse() {
        val shared = mapOf("value" to 42)
        val root = linkedMapOf<String, Any?>("shared" to shared, "again" to shared)
        root["self"] = root
        val value = RelayPayload.snapshot(root).toJson().getJSONObject("value")
        assertEquals("#/shared", value.getJSONObject("again").getString("\$ref"))
        assertEquals("#", value.getJSONObject("self").getString("\$ref"))
        val member = PublicData().apply { self = this }
        val set = RelayPayload.snapshot(setOf(member)).toJson().getJSONObject("value").getJSONArray("values")
        assertEquals("#/values/0", set.getJSONObject(0).getJSONObject("self").getString("\$ref"))
        val json = JSONObject().put("value", 42).put("password", "private")
        json.put("self", json)
        val copied = RelayPayload.snapshot(json).toJson().getJSONObject("value")
        assertEquals(42, copied.getInt("value"))
        assertEquals("#", copied.getJSONObject("self").getString("\$ref"))
        assertEquals("redacted", copied.getJSONObject("password").getString("\$type"))
    }

    @Test fun errorsIncludeCausesStacksAndSuppressedExceptions() {
        val error = IllegalStateException("outer", IllegalArgumentException("inner"))
        error.addSuppressed(IllegalStateException("suppressed"))
        val payload = RelayPayload.snapshot(error)
        assertEquals("error", payload.type)
        val value = payload.toJson().getJSONObject("value")
        assertEquals("outer", value.getString("message"))
        assertEquals("inner", value.getJSONObject("cause").getString("message"))
        assertTrue(value.getJSONArray("stack").length() > 0)
        assertEquals("suppressed", value.getJSONArray("suppressed").getJSONObject(0).getString("message"))
    }

    @Test fun credentialsAreRedactedInObjectsAndMixedKeyMaps() {
        val value = RelayPayload.snapshot(mapOf("access_token" to "private", "tokenCount" to 42, "child" to mapOf<Any, Any>(1 to true, "password" to "private"))).toJson()
        assertFalse(value.toString().contains("private"))
        assertEquals(42, value.getJSONObject("value").getInt("tokenCount"))
        assertEquals("redacted", value.getJSONObject("value").getJSONObject("access_token").getString("\$type"))
    }

    @Test fun unsupportedJsonScalarsReceiveBoundedDiagnosticRepresentations() {
        val decimal = RelayPayload.snapshot(BigDecimal("123.456")).toJson().getJSONObject("value")
        assertEquals("decimal", decimal.getString("\$type"))
        assertEquals("123.456", decimal.getString("value"))
        val date = RelayPayload.snapshot(Date(0)).toJson().getJSONObject("value")
        assertEquals("date", date.getString("\$type"))
        assertEquals("1970-01-01T00:00:00.000Z", date.getString("value"))
    }

    @Test fun publicFieldsAreCapturedWithoutInvokingPrivateGettersOrToString() {
        val input = PublicData(); input.self = input
        input.`a~b` = PublicData().apply { self = this }
        val value = RelayPayload.snapshot(input).toJson().getJSONObject("value")
        assertEquals(42, value.getInt("count"))
        assertEquals("#", value.getJSONObject("self").getString("\$ref"))
        assertFalse(value.has("hidden")); assertFalse(value.toString().contains("private"))
        assertEquals("#/a~0b", value.getJSONObject("a~b").getJSONObject("self").getString("\$ref"))
    }

    @Test fun ordinaryKotlinStoredPropertiesAreCapturedWithoutGettersOrDelegates() {
        val value = RelayPayload.snapshot(StoredData(42, "captured", "must-be-skipped")).toJson().getJSONObject("value")
        assertEquals(42, value.getInt("count"))
        assertEquals("captured", value.getString("label"))
        assertEquals(7, value.getInt("inherited"))
        assertFalse(value.has("temporary"))
        assertFalse(value.has("getterOnly"))
        assertFalse(value.has("delegated"))
        assertFalse(value.has("delegated\$delegate"))
        assertFalse(value.toString().contains("must-be-skipped"))
    }

    @Test fun privatePlatformFieldsAreNotOpenedForDiagnostics() {
        val value = RelayPayload.snapshot(File("/private/relay-caller-file.txt")).toJson().getJSONObject("value")
        assertEquals("java.io.File", value.getString("\$type"))
        assertFalse(value.has("path"))
        assertFalse(value.has("prefixLength"))
        assertFalse(value.toString().contains("relay-caller-file.txt"))
    }

    @Test fun byteSizeDepthAndBreadthAreBoundedAndPayloadsAreDetached() {
        var deep: Any = 1
        repeat(100) { deep = mapOf("child" to deep) }
        for (input in listOf(deep, (0..10000).toList(), "🙂".repeat(100000), StringBuilder("x".repeat(100000)), BigInteger.TEN.pow(10000))) {
            val value = RelayPayload.snapshot(input)
            assertTrue(value.truncated); assertTrue(JsonSnapshot.utf8(value.toJson().toString()).size <= 32 * 1024)
        }
        val original = JSONObject("""{"count":42}""")
        val copied = RelayPayload.snapshot(original)
        original.put("count", 0)
        assertEquals(42, copied.toJson().getJSONObject("value").getInt("count"))
        assertEquals(1024, RelayPayload.snapshot(ByteArray(1024)).toJson().getJSONObject("value").getInt("byteLength"))
    }

    class PublicData {
        @JvmField var count = 42
        @JvmField var self: Any? = null
        @JvmField var password = "private"
        @JvmField var `a~b`: Any? = null
        val hidden: String get() = error("Getter must not run")
        override fun toString(): String = error("toString must not run")
    }

    open class StoredParent { @JvmField val inherited = 7 }
    data class StoredData(val count: Int, val label: String, @Transient val temporary: String) : StoredParent() {
        val getterOnly: String get() = error("Computed getters must not run")
        val delegated: String by lazy { error("Delegates must not run") }
        override fun toString(): String = error("toString must not run")
    }
}
