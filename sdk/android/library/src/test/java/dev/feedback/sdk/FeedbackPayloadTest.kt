package dev.feedback.sdk

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.math.BigInteger

class FeedbackPayloadTest {
    @Test fun scalarTypesAndLargeNumbersRemainJsonSafe() {
        assertEquals("hello", FeedbackPayload.snapshot("hello").value)
        assertEquals("null", FeedbackPayload.snapshot(null).type)
        assertEquals("NaN", FeedbackPayload.snapshot(Double.NaN).toJson().getJSONObject("value").getString("value"))
        assertEquals(Long.MAX_VALUE.toString(), FeedbackPayload.snapshot(Long.MAX_VALUE).toJson().getJSONObject("value").getString("value"))
        assertEquals("123", FeedbackPayload.snapshot(BigInteger("123")).toJson().getJSONObject("value").getString("value"))
        assertEquals("array", FeedbackPayload.snapshot(intArrayOf(1, 2)).type)
        val json = FeedbackPayload.snapshot(org.json.JSONArray().put(42).put(JSONObject.NULL))
        assertEquals("array", json.type)
        assertEquals(42, json.toJson().getJSONArray("value").getInt(0))
        assertTrue(json.toJson().getJSONArray("value").isNull(1))
    }

    @Test fun cyclesAndSharedReferencesDoNotRecurse() {
        val shared = mapOf("value" to 42)
        val root = linkedMapOf<String, Any?>("shared" to shared, "again" to shared)
        root["self"] = root
        val value = FeedbackPayload.snapshot(root).toJson().getJSONObject("value")
        assertEquals("#/shared", value.getJSONObject("again").getString("\$ref"))
        assertEquals("#", value.getJSONObject("self").getString("\$ref"))
        val member = PublicData().apply { self = this }
        val set = FeedbackPayload.snapshot(setOf(member)).toJson().getJSONObject("value").getJSONArray("values")
        assertEquals("#/values/0", set.getJSONObject(0).getJSONObject("self").getString("\$ref"))
        val json = JSONObject().put("value", 42).put("password", "private")
        json.put("self", json)
        val copied = FeedbackPayload.snapshot(json).toJson().getJSONObject("value")
        assertEquals(42, copied.getInt("value"))
        assertEquals("#", copied.getJSONObject("self").getString("\$ref"))
        assertEquals("redacted", copied.getJSONObject("password").getString("\$type"))
    }

    @Test fun errorsIncludeCausesStacksAndSuppressedExceptions() {
        val error = IllegalStateException("outer", IllegalArgumentException("inner"))
        error.addSuppressed(IllegalStateException("suppressed"))
        val payload = FeedbackPayload.snapshot(error)
        assertEquals("error", payload.type)
        val value = payload.toJson().getJSONObject("value")
        assertEquals("outer", value.getString("message"))
        assertEquals("inner", value.getJSONObject("cause").getString("message"))
        assertTrue(value.getJSONArray("stack").length() > 0)
        assertEquals("suppressed", value.getJSONArray("suppressed").getJSONObject(0).getString("message"))
    }

    @Test fun credentialsAreRedactedInObjectsAndMixedKeyMaps() {
        val value = FeedbackPayload.snapshot(mapOf("access_token" to "private", "tokenCount" to 42, "child" to mapOf<Any, Any>(1 to true, "password" to "private"))).toJson()
        assertFalse(value.toString().contains("private"))
        assertEquals(42, value.getJSONObject("value").getInt("tokenCount"))
        assertEquals("redacted", value.getJSONObject("value").getJSONObject("access_token").getString("\$type"))
    }

    @Test fun publicFieldsAreCapturedWithoutInvokingPrivateGettersOrToString() {
        val input = PublicData(); input.self = input
        input.`a~b` = PublicData().apply { self = this }
        val value = FeedbackPayload.snapshot(input).toJson().getJSONObject("value")
        assertEquals(42, value.getInt("count"))
        assertEquals("#", value.getJSONObject("self").getString("\$ref"))
        assertFalse(value.has("hidden")); assertFalse(value.toString().contains("private"))
        assertEquals("#/a~0b", value.getJSONObject("a~b").getJSONObject("self").getString("\$ref"))
    }

    @Test fun byteSizeDepthAndBreadthAreBoundedAndBridgePayloadsAreDetached() {
        var deep: Any = 1
        repeat(100) { deep = mapOf("child" to deep) }
        for (input in listOf(deep, (0..10000).toList(), "🙂".repeat(100000), BigInteger.TEN.pow(10000))) {
            val value = FeedbackPayload.snapshot(input)
            assertTrue(value.truncated); assertTrue(value.toJson().toString().toByteArray(Charsets.UTF_8).size <= 32 * 1024)
        }
        val original = JSONObject("""{"type":"object","value":{"count":42},"truncated":false}""")
        val copied = FeedbackPayload.fromJson(original)
        original.getJSONObject("value").put("count", 0)
        assertEquals(42, copied.toJson().getJSONObject("value").getInt("count"))
        assertEquals(1024, FeedbackPayload.snapshot(ByteArray(1024)).toJson().getJSONObject("value").getInt("byteLength"))
    }

    class PublicData {
        @JvmField var count = 42
        @JvmField var self: Any? = null
        @JvmField var password = "private"
        @JvmField var `a~b`: Any? = null
        val hidden: String get() = error("Getter must not run")
        override fun toString(): String = error("toString must not run")
    }
}
