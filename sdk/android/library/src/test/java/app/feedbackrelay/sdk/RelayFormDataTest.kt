package app.feedbackrelay.sdk

import org.junit.Assert.*
import org.junit.Test
import java.io.File

class RelayFormDataTest {
    @Test fun appendPreservesRepeatedNamesAndPartOrder() {
        val form = RelayFormData()
        assertSame(form, form.append("tag", "first"))
        assertSame(form, form.append("tag", byteArrayOf(0, -1), "first.bin"))
        assertSame(form, form.append("tag", "last"))
        val parts = form.snapshot().parts
        assertEquals(listOf("tag", "tag", "tag"), parts.map { it.name })
        assertEquals("first", (parts[0] as RelayPart.Text).value)
        assertArrayEquals(byteArrayOf(0, -1), bytes(parts[1]))
        assertEquals("first.bin", (parts[1] as RelayPart.Binary).filename)
        assertEquals("application/octet-stream", (parts[1] as RelayPart.Binary).contentType)
        assertEquals("last", (parts[2] as RelayPart.Text).value)
    }

    @Test fun bytesDetachAtAppendAndTheFormCanBeReused() {
        val original = byteArrayOf(0, 1, -1)
        val form = RelayFormData().append("attachment", original, "capture.bin", "application/custom")
        original.fill(9)
        val first = form.snapshot()
        assertArrayEquals(byteArrayOf(0, 1, -1), bytes(first.parts.single()))
        first.clear()
        val again = form.snapshot()
        assertArrayEquals(byteArrayOf(0, 1, -1), bytes(again.parts.single()))
        assertEquals("application/custom", (again.parts.single() as RelayPart.Binary).contentType)
        assertFalse(first.prepared)
        assertFalse(again.prepared)
    }

    @Test fun snapshotsDoNotReceiveLaterAppends() {
        val form = RelayFormData().append("value", "before")
        val first = form.snapshot()
        form.append("value", "after")
        assertEquals(1, first.parts.size)
        assertEquals("before", (first.parts.single() as RelayPart.Text).value)
        assertEquals(listOf("before", "after"), form.snapshot().parts.map { (it as RelayPart.Text).value })
    }

    @Test fun fileReferencesAreRetainedWithoutOpeningOrDeletingFiles() {
        val file = File("/file-does-not-need-to-exist/report.txt")
        val part = RelayFormData().append("attachment", file).snapshot().parts.single() as RelayPart.Binary
        assertEquals("report.txt", part.filename)
        assertEquals("application/octet-stream", part.contentType)
        assertSame(file, (part.source as RelaySource.LocalFile).value)
    }

    @Test fun structuralPartLimitAllowsOneThousandAndRejectsTheNextPart() {
        val form = RelayFormData()
        repeat(1000) { form.append("x", "") }
        assertEquals(1000, form.snapshot().parts.size)
        form.append("x", "")
        rejects { form.snapshot() }
    }

    @Test fun utf8TextAndFieldNamesShareTheSixtyFourKiBBudget() {
        val value = "🙂".repeat(16_383) + "ab"
        val exact = RelayFormData().append("β", value)
        assertEquals(64 * 1024, "β".toByteArray(Charsets.UTF_8).size + value.toByteArray(Charsets.UTF_8).size)
        assertEquals(value, (exact.snapshot().parts.single() as RelayPart.Text).value)
        exact.append("x", "")
        rejects { exact.snapshot() }

        val withAttachment = RelayFormData().append("a", "x".repeat(64 * 1024 - 1))
        assertEquals(1, withAttachment.snapshot().parts.size)
        withAttachment.append("b", byteArrayOf(), "empty.bin")
        rejects { withAttachment.snapshot() }
        rejects { RelayFormData().append("text", "\uD800").snapshot() }
    }

    @Test fun headerLengthsUseUtf8BytesAndAcceptTheirExactBoundaries() {
        val name = "β".repeat(64)
        val filename = "x" + "β".repeat(127)
        val contentType = "x" + "β".repeat(63)
        val part = RelayFormData().append(name, byteArrayOf(), filename, contentType).snapshot().parts.single() as RelayPart.Binary
        assertEquals(name, part.name)
        assertEquals(filename, part.filename)
        assertEquals(contentType, part.contentType)
        rejects { RelayFormData().append("β".repeat(65), "value").snapshot() }
        rejects { RelayFormData().append("file", byteArrayOf(), "β".repeat(128)).snapshot() }
        rejects { RelayFormData().append("file", byteArrayOf(), "f.bin", "β".repeat(64)).snapshot() }
        rejects { RelayFormData().append("x".repeat(129), "value").snapshot() }
        rejects { RelayFormData().append("file", byteArrayOf(), "x".repeat(256)).snapshot() }
        rejects { RelayFormData().append("file", byteArrayOf(), "f.bin", "x".repeat(128)).snapshot() }
    }

    @Test fun headerControlsAndAllCaseVariantsOfReservedNamesAreRejected() {
        for (control in listOf('\r', '\n', '\u0000', '\uD800', '\uDFFF')) {
            rejects { RelayFormData().append("field${control}name", "value").snapshot() }
            rejects { RelayFormData().append("file", byteArrayOf(), "file${control}name.bin").snapshot() }
            rejects { RelayFormData().append("file", byteArrayOf(), "f.bin", "application/${control}custom").snapshot() }
        }
        for (name in listOf("_relay_metadata", "_RELAY_METADATA", "_ReLaY_anything", "_relay_")) {
            rejects { RelayFormData().append(name, "value").snapshot() }
            rejects { RelayFormData().append(name, byteArrayOf(), "file.bin").snapshot() }
        }
        val part = RelayFormData().append("quote\"field", byteArrayOf(), "quote\"file.bin", "application/quote\"type")
            .snapshot().parts.single() as RelayPart.Binary
        assertEquals("quote\"field", part.name)
        assertEquals("quote\"file.bin", part.filename)
        assertEquals("application/quote\"type", part.contentType)
        rejects { RelayFormData().append("file", File("invalid\uD800path"), filename = "valid.bin").snapshot() }
    }

    @Test fun attachmentsRequireNonemptyFilenamesAndNonblankContentTypes() {
        rejects { RelayFormData().append("file", byteArrayOf(), "").snapshot() }
        rejects { RelayFormData().append("file", byteArrayOf(), "f.bin", "").snapshot() }
        rejects { RelayFormData().append("file", byteArrayOf(), "f.bin", " \t ").snapshot() }
    }

    @Test fun snapshotsDoNotImposeFixedBackendFileCountOrByteLimits() {
        val many = RelayFormData()
        repeat(11) { many.append("file", byteArrayOf(it.toByte()), "file-$it.bin") }
        assertEquals(11, many.snapshot().parts.size)
        val large = ByteArray(3 * 1024 * 1024 + 1)
        val part = RelayFormData().append("large", large, "large.bin").snapshot().parts.single()
        assertEquals(large.size, bytes(part).size)
    }

    @Test fun multipartMetadataUsesDataKindAndOmitsTheJsonDataField() {
        val multipart = RelayFormData().append("field", "value").snapshot()
        val envelope = RelayEnvelope(
            "submission-id", "2026-11-30T00:00:00Z", "data", mapOf("must" to "be omitted"),
            RelayApp("app.test", "1", "1"), RelaySdk(), emptyMap(), mapOf("nullable" to null), null, multipart,
        ).toJson()
        assertEquals(2, envelope.getInt("schemaVersion"))
        assertEquals("data", envelope.getString("kind"))
        assertEquals("submission-id", envelope.getString("submissionId"))
        assertFalse(envelope.has("data"))
        assertTrue(envelope.getJSONObject("context").isNull("nullable"))
    }

    private fun bytes(part: RelayPart): ByteArray = ((part as RelayPart.Binary).source as RelaySource.Bytes).value

    private fun rejects(block: () -> Unit) {
        try { block(); fail("Expected invalid multipart data") } catch (_: IllegalArgumentException) { }
    }
}
