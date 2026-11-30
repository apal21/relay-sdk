package app.feedbackrelay.sdk

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.math.BigInteger

class RelayModelsTest {
    @Test fun localUploadSettingsKeepDefaultsAndAllowExplicitSafeLimits() {
        val configuration = RelayConfiguration("team", "relay", "key")
        assertEquals(RelayUploadLimits(10, 3 * 1024 * 1024L, 3 * 1024 * 1024L), configuration.uploadLimits)
        assertNull(configuration.replay)
        assertNull(RelaySendOptions().onCollected)
        for (limits in listOf(RelayUploadLimits(0, 0, 0), RelayUploadLimits(11, 8 * 1024 * 1024L, 16 * 1024 * 1024L),
            RelayUploadLimits(9_007_199_254_740_991L, 9_007_199_254_740_991L, 9_007_199_254_740_991L))) {
            assertEquals(limits, configuration.copy(uploadLimits = limits).uploadLimits)
        }
    }

    @Test fun localUploadSettingsRejectNegativeAndUnsafeValuesAtInitialization() {
        for (value in listOf(-1L, Long.MIN_VALUE, 9_007_199_254_740_992L, Long.MAX_VALUE)) {
            for (create in listOf<() -> RelayUploadLimits>(
                { RelayUploadLimits(maxFiles = value) }, { RelayUploadLimits(maxFileBytes = value) }, { RelayUploadLimits(maxTotalFileBytes = value) },
            )) {
                try { create(); fail("Invalid local upload limit was accepted") } catch (_: IllegalArgumentException) { }
            }
        }
    }

    @Test fun finiteJsonPreservesScalarTypesAndExplicitNulls() {
        val input = linkedMapOf<String, Any?>(
            "string" to "hello", "integer" to 42, "long" to Long.MAX_VALUE,
            "decimal" to 1.25, "boolean" to false, "nullable" to null,
            "list" to listOf(null, true, 3),
            "password" to "provided-value",
        )
        val copied = JsonSnapshot.copy(input) as Map<*, *>
        assertEquals(input, copied)
        assertTrue(copied["integer"] is Int)
        assertTrue(copied["long"] is Long)
        assertTrue(copied["decimal"] is Double)
        assertTrue(copied.containsKey("nullable"))
        assertNull(copied["nullable"])
        assertEquals("hello", JsonSnapshot.copy("hello"))
        assertEquals("hello", JsonSnapshot.copy(StringBuilder("hello")))
        assertEquals("hello", JsonSnapshot.copy(StringBuffer("hello")))
        val unicode = "high:\uD800 low:\uDFFF pair:🙂"
        val unicodeMap = JsonSnapshot.copyMap(mapOf("\uD800" to unicode))
        val wire = String(JsonSnapshot.utf8((JsonSnapshot.toJson(unicodeMap) as JSONObject).toString()), Charsets.UTF_8)
        assertTrue(wire.contains("\\ud800")); assertTrue(wire.contains("\\udfff")); assertTrue(wire.contains("🙂"))
        assertEquals(unicode, JSONObject(wire).getString("\uD800"))
        assertEquals(42, JsonSnapshot.copy(42))
        assertEquals(true, JsonSnapshot.copy(true))
        assertNull(JsonSnapshot.copy(null))
        val json = JsonSnapshot.toJson(copied) as JSONObject
        assertTrue(json.isNull("nullable"))
        assertTrue(json.getJSONArray("list").isNull(0))
        assertFalse(json.has("\$type"))
        assertFalse(json.has("value"))
        assertEquals("provided-value", json.getString("password"))
    }

    @Test fun contextAndJsonContainersAreDeeplyDetachedAndReadOnly() {
        val child = mutableMapOf<String, Any?>("id" to "before")
        val items = mutableListOf<Any?>(child, null)
        val copied = JsonSnapshot.copyMap(mapOf("items" to items))
        child["id"] = "after"; items.clear()
        val snapshotItems = copied["items"] as List<*>
        assertEquals(2, snapshotItems.size)
        assertEquals("before", (snapshotItems[0] as Map<*, *>)["id"])
        @Suppress("UNCHECKED_CAST")
        val mutableItems = snapshotItems as MutableList<Any?>
        try { mutableItems.clear(); fail("Expected immutable snapshot") } catch (_: UnsupportedOperationException) { }
        @Suppress("UNCHECKED_CAST")
        val mutableChild = snapshotItems[0] as MutableMap<String, Any?>
        try { mutableChild["id"] = "changed"; fail("Expected immutable snapshot") } catch (_: UnsupportedOperationException) { }

        val original = JSONObject().put("items", JSONArray().put(JSONObject.NULL).put(JSONObject().put("id", "before")))
        val jsonCopy = JsonSnapshot.copy(original) as Map<*, *>
        original.getJSONArray("items").getJSONObject(1).put("id", "after")
        assertNull((jsonCopy["items"] as List<*>)[0])
        assertEquals("before", ((jsonCopy["items"] as List<*>)[1] as Map<*, *>)["id"])
        assertNull(JsonSnapshot.copy(JSONObject.NULL))
    }

    @Test fun repeatedReferencesAreCopiedAsJsonWithoutReferenceMarkers() {
        val shared = mutableMapOf<String, Any?>("count" to 42)
        val copied = JsonSnapshot.copyMap(mapOf("first" to shared, "second" to shared))
        shared["count"] = 0
        assertEquals(mapOf("count" to 42), copied["first"])
        assertEquals(copied["first"], copied["second"])
        assertFalse((JsonSnapshot.toJson(copied) as JSONObject).toString().contains("\$ref"))
    }

    @Test fun nativeArraysPreserveJsonValuesAndDetachMutableInputs() {
        val bytes = byteArrayOf(-128, 0, 127)
        val strings = arrayOf("before", null, "after")
        val nested = arrayOf<Any?>(intArrayOf(1, 2), strings, null)
        val snapshot = JsonSnapshot.copy(nested) as List<*>
        val byteSnapshot = JsonSnapshot.copy(bytes)
        strings[0] = "changed"
        assertEquals(listOf(listOf(1, 2), listOf("before", null, "after"), null), snapshot)
        bytes[0] = 42
        assertEquals(listOf<Byte>(-128, 0, 127), byteSnapshot)
        assertEquals("x", JsonSnapshot.copy('x'))
        val arrays = listOf(
            shortArrayOf(-2, 3) to listOf<Short>(-2, 3),
            intArrayOf(Int.MIN_VALUE, 0, Int.MAX_VALUE) to listOf(Int.MIN_VALUE, 0, Int.MAX_VALUE),
            longArrayOf(Long.MIN_VALUE, Long.MAX_VALUE) to listOf(Long.MIN_VALUE, Long.MAX_VALUE),
            floatArrayOf(1.25f, -0.0f) to listOf(1.25f, -0.0f),
            doubleArrayOf(1.25, -0.0) to listOf(1.25, -0.0),
            booleanArrayOf(true, false) to listOf(true, false),
            charArrayOf('a', 'β') to listOf("a", "β"),
            emptyArray<String>() to emptyList<String>(),
        )
        arrays.forEach { (input, expected) -> assertEquals(expected, JsonSnapshot.copy(input)) }
        val json = JsonSnapshot.toJson(snapshot) as JSONArray
        assertEquals(2, json.getJSONArray(0).getInt(1))
        assertTrue(json.getJSONArray(1).isNull(1))
        assertTrue(json.isNull(2))
        @Suppress("UNCHECKED_CAST")
        val immutable = snapshot as MutableList<Any?>
        try { immutable.clear(); fail("Expected immutable array snapshot") } catch (_: UnsupportedOperationException) { }
    }

    @Test fun unsupportedValuesAreDistinguishableFromJsonResourceLimits() {
        val invalid = listOf(
            Any(), Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY,
            Float.NaN, Float.POSITIVE_INFINITY, BigInteger.TEN,
            mapOf(1 to "bad key"), setOf(1), IllegalStateException("diagnostic"),
            arrayOf(Double.NaN), doubleArrayOf(Double.NaN),
        )
        for (value in invalid) {
            rejectsUnsupported(value)
            try { JsonSnapshot.copyMap(mapOf("nested" to value)); fail("Expected unsupported context") }
            catch (error: IllegalArgumentException) { assertTrue(error is JsonSnapshot.UnsupportedValue) }
        }
    }

    @Test fun callerEqualityCannotTurnUnsupportedObjectsIntoJsonNull() {
        val impostor = object {
            override fun equals(other: Any?): Boolean = other === JSONObject.NULL
            override fun hashCode(): Int = 0
        }
        rejectsUnsupported(impostor)
        assertNull(JsonSnapshot.copy(JSONObject.NULL))
        val values = JsonSnapshot.copyMap(mapOf("null" to JSONObject.NULL))
        assertTrue(values.containsKey("null")); assertNull(values["null"])
    }

    @Test fun cyclesAreUnsupportedForJsonAndRemainBoundedDiagnostics() {
        val map = mutableMapOf<String, Any?>(); map["self"] = map
        val list = mutableListOf<Any?>(); list.add(list)
        val objectValue = JSONObject(); objectValue.put("self", objectValue)
        val array = JSONArray(); array.put(array)
        val nativeArray = arrayOfNulls<Any>(1); nativeArray[0] = nativeArray
        listOf(map, list, objectValue, array, nativeArray).forEach(::rejectsUnsupported)
        val normalized = RelayPayload.snapshot(map).toJson()
        assertEquals("#", normalized.getJSONObject("value").getJSONObject("self").getString("\$ref"))
        assertTrue(JsonSnapshot.utf8(normalized.toString()).size <= 32 * 1024)
    }

    @Test fun depthAndEncodedUtf8SizeAreBoundedForDataAndContext() {
        var allowed: Any? = true
        repeat(32) { allowed = listOf(allowed) }
        assertNotNull(JsonSnapshot.copy(allowed))
        rejectsLimit(listOf(allowed))
        var nativeArrays: Any? = true
        repeat(32) { nativeArrays = arrayOf(nativeArrays) }
        assertNotNull(JsonSnapshot.copy(nativeArrays))
        rejectsLimit(arrayOf(nativeArrays))
        assertEquals("x".repeat(64 * 1024 - 2), JsonSnapshot.copy("x".repeat(64 * 1024 - 2)))
        rejectsLimit("x".repeat(64 * 1024))
        rejectsLimit(StringBuilder("x".repeat(64 * 1024 + 1)))
        assertEquals("\uD800".repeat(10_922), JsonSnapshot.copy("\uD800".repeat(10_922)))
        rejectsLimit("\uD800".repeat(10_923))
        rejectsLimit("🙂".repeat(20_000))
        rejectsLimit("\n".repeat(40_000))
        assertEquals(9_999, (JsonSnapshot.copy(List(9_999) { 0 }) as List<*>).size)
        rejectsLimit(List(10_000) { 0 })
        rejectsLimit(IntArray(10_000))
        var childVisits = 0
        val child = object : Map<String, Any?> by mapOf("value" to 0) {
            override val entries: Set<Map.Entry<String, Any?>>
                get() { childVisits++; return mapOf<String, Any?>("value" to 0).entries }
        }
        rejectsLimit(Array(10_000) { child })
        assertEquals("Oversized native arrays must fail before visiting their children", 0, childVisits)
        rejectsLimit(object : AbstractList<Any?>() {
            override val size = Int.MAX_VALUE
            override fun get(index: Int): Any? = throw AssertionError("Oversized lists must be rejected before reading or allocating their entries")
        })
        try { JsonSnapshot.copyMap(mapOf("value" to "🙂".repeat(20_000))); fail("Expected oversized context") }
        catch (error: IllegalArgumentException) { assertFalse(error is JsonSnapshot.UnsupportedValue) }
    }

    @Test fun envelopeUsesVersionTwoAndRawDataWithoutLegacyFormFields() {
        val screenshot = RelayScreenshot(byteArrayOf(1, 2, 3), 10, 20)
        val envelope = RelayEnvelope(
            "stable-id", "2026-01-01T00:00:00.000Z", "data", mapOf("value" to listOf(42, null, true)),
            RelayApp("app.test", null, "4"), RelaySdk(), emptyMap(), mapOf("nullable" to null), screenshot,
        )
        val json = envelope.toJson()
        assertEquals(2, json.getInt("schemaVersion"))
        assertEquals("stable-id", json.getString("submissionId"))
        assertEquals("data", json.getString("kind"))
        val data = json.getJSONObject("data")
        assertEquals(42, data.getJSONArray("value").getInt(0))
        assertTrue(data.getJSONArray("value").isNull(1))
        assertTrue(data.getJSONArray("value").getBoolean(2))
        assertFalse(data.has("type"))
        assertEquals("image/png", json.getJSONObject("screenshot").getString("mimeType"))
        assertEquals(3, json.getJSONObject("screenshot").getInt("byteSize"))
        assertEquals(4, json.getJSONObject("screenshot").length())
        assertFalse(json.getJSONObject("screenshot").has("data"))
        assertTrue(json.getJSONObject("context").isNull("nullable"))
        assertFalse(json.getJSONObject("app").has("version"))
        listOf("id", "type", "message", "form", "answers", "trigger").forEach { assertFalse("Unexpected legacy field $it", json.has(it)) }
    }

    @Test fun envelopePreservesTopLevelNullData() {
        val json = RelayEnvelope("id", "2026-01-01T00:00:00Z", "data", null, RelayApp("app.test", null, null), RelaySdk(), emptyMap(), emptyMap(), null).toJson()
        assertTrue(json.has("data"))
        assertTrue(json.isNull("data"))
    }

    @Test fun collectedPreviewPreservesUnicodeAndOrderedFieldsWithoutBinaryData() {
        val text = "high:\uD800 low:\uDFFF pair:🙂"
        val envelope = RelayEnvelope("id", "2026-01-01T00:00:00Z", "data", text,
            RelayApp("app.test", null, null), RelaySdk(), mapOf("os" to "Android"), mapOf("screen" to "checkout"), RelayScreenshot(byteArrayOf(1, 2, 3), 2, 3))
        val preview = envelope.collectedJson(envelope.toJson())
        assertTrue(Charsets.UTF_8.newEncoder().canEncode(preview))
        assertTrue(preview.contains("\\ud800")); assertTrue(preview.contains("🙂"))
        val report = JSONObject(preview).getJSONObject("submission")
        assertEquals(text, report.getString("data"))
        assertEquals(3, report.getJSONObject("screenshot").getInt("byteSize"))
        assertEquals(4, report.getJSONObject("screenshot").length())
        assertFalse(JSONObject(preview).has("formData"))

        val secretBytes = "attachment-bytes-not-json".toByteArray()
        val form = envelope.copy(data = null, screenshot = null, multipart = RelayMultipart(listOf(
            RelayPart.Text("tag", "one"), RelayPart.Text("tag", "two"),
            RelayPart.Binary("attachment", "explicit\\name.txt", "text/plain", RelaySource.Bytes(secretBytes)),
        ), prepared = true))
        val formPreview = form.collectedJson(form.toJson())
        val value = JSONObject(formPreview)
        assertFalse(value.getJSONObject("submission").has("data"))
        assertFalse(value.getJSONObject("submission").has("screenshot"))
        val fields = value.getJSONArray("formData")
        assertEquals(3, fields.length())
        assertEquals("tag", fields.getJSONObject(0).getString("name")); assertEquals("one", fields.getJSONObject(0).getString("value"))
        assertEquals("tag", fields.getJSONObject(1).getString("name")); assertEquals("two", fields.getJSONObject(1).getString("value"))
        val file = fields.getJSONObject(2).getJSONObject("file")
        assertEquals("explicit\\name.txt", file.getString("name"))
        assertEquals("text/plain", file.getString("mimeType")); assertEquals(secretBytes.size, file.getInt("byteSize"))
        assertEquals(3, file.length()); assertFalse(formPreview.contains(String(secretBytes)))
    }

    @Test fun screenshotDetachesInputAndGetterAndCanEraseBytes() {
        val source = byteArrayOf(1, 2)
        val screenshot = RelayScreenshot(source, 1, 2)
        source[0] = 8
        val firstRead = screenshot.data; firstRead[0] = 9
        assertArrayEquals(byteArrayOf(1, 2), screenshot.data)
        screenshot.clear()
        assertArrayEquals(byteArrayOf(0, 0), screenshot.data)
    }

    @Test fun cancelledCaptureReleasesItsCallbackAndErasesLateImage() {
        val capture = CaptureHandle { fail("Cancelled capture cannot deliver") }
        capture.cancel()
        val late = RelayScreenshot(byteArrayOf(1, 2, 3), 1, 1)
        capture.finish(late)
        assertArrayEquals(byteArrayOf(0, 0, 0), late.data)
    }

    @Test fun captureOnlyDeliversItsFirstResult() {
        var calls = 0
        val capture = CaptureHandle { calls++ }
        capture.finish(null)
        val duplicate = RelayScreenshot(byteArrayOf(9), 1, 1)
        capture.finish(duplicate)
        assertEquals(1, calls)
        assertArrayEquals(byteArrayOf(0), duplicate.data)
    }

    @Test fun operationCancellationRunsOnceAndCompletedOperationsReleaseTheirAction() {
        var cancellations = 0
        val operation = RelayOperation("stable-id") { cancellations++ }
        assertEquals("stable-id", operation.submissionId)
        operation.cancel(); operation.cancel()
        assertEquals(1, cancellations)
        val completed = RelayOperation("complete-id") { cancellations++ }
        completed.release(); completed.cancel()
        assertEquals(1, cancellations)
    }

    private fun rejectsUnsupported(value: Any?) {
        try { JsonSnapshot.copy(value); fail("Expected unsupported JSON value") }
        catch (error: IllegalArgumentException) { assertTrue("Unsupported values must permit diagnostic inference", error is JsonSnapshot.UnsupportedValue) }
    }

    private fun rejectsLimit(value: Any?) {
        try { JsonSnapshot.copy(value); fail("Expected JSON resource limit") }
        catch (error: IllegalArgumentException) { assertFalse("Resource limits must not permit diagnostic fallback", error is JsonSnapshot.UnsupportedValue) }
    }
}
