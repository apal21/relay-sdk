package app.feedbackrelay.sdk

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.io.File
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class RelayDeliveryTest {
    private val submissionId = "8d81e8dd-5df6-43c6-a420-170ed02e8000"
    private val relayId = "relay"
    private val png = byteArrayOf(0, 1, 2, -1, 5)
    private val sendError = "Could not send data. Please try again."
    private val invalidResponse = "Relay service returned an invalid response. Please try again."
    private val screenshotError = "Screenshot exceeds 8 MiB. Retry with screenshotEnabled: false and the same submissionId."
    private val uploadLimits = RelayUploadLimits(10, 8 * 1024 * 1024L, 8 * 1024 * 1024L)

    @Test fun configurationUsesAuthenticatedGetWithoutARequestBody() = server { base, handle ->
        handle { exchange ->
            assertEquals("GET", exchange.requestMethod)
            assertEquals("/v1/sdk/teams/team/relays/relay", exchange.requestURI.path)
            assertEquals("publishable-test", exchange.requestHeaders.getFirst("X-Relay-Key"))
            assertNull(exchange.requestHeaders.getFirst("X-Feedback-Key"))
            assertEquals(0, exchange.requestBody.readBytes().size)
            respond(exchange, 200, configurationJson(enabled = false, screenshot = true))
        }
        withDelivery(base) { delivery ->
            val result = loadConfiguration(delivery)
            assertFalse(result.enabled); assertTrue(result.screenshotEnabled)
        }
    }

    @Test fun configurationRequiresVersionTwoAndActualBooleans() = server { base, handle ->
        withDelivery(base) { delivery ->
            for (body in listOf(
                "{}", """{"schemaVersion":1,"enabled":true,"screenshotEnabled":true}""",
                """{"schemaVersion":"2","enabled":true,"screenshotEnabled":true}""",
                """{"schemaVersion":2,"enabled":"true","screenshotEnabled":true}""",
                """{"schemaVersion":2,"enabled":true}""",
                """{"schemaVersion":2,"enabled":true,"screenshotEnabled":null}""",
            )) {
                handle { respond(it, 200, body) }
                try { loadConfiguration(delivery); fail("Invalid configuration was accepted") } catch (_: java.io.IOException) { }
            }
        }
    }

    @Test fun configurationPreservesOptionalUploadLimitsAndSafeIntegerBoundaries() = server { base, handle ->
        withDelivery(base) { delivery ->
            handle { respond(it, 200, configurationJson()) }
            assertEquals(RelayUploadLimits(10, 3 * 1024 * 1024L, 3 * 1024 * 1024L), loadConfiguration(delivery).uploadLimits)
            for (limits in listOf(uploadLimits, RelayUploadLimits(0, 0, 0), RelayUploadLimits(9_007_199_254_740_991L, 9_007_199_254_740_991L, 9_007_199_254_740_991L))) {
                handle { respond(it, 200, configurationWithLimits(limits)) }
                assertEquals(limits, loadConfiguration(delivery).uploadLimits)
            }
        }
    }

    @Test fun configurationRejectsMalformedOrUnsafeUploadLimits() = server { base, handle ->
        fun valid() = JSONObject().put("maxFiles", 10).put("maxFileBytes", 1024).put("maxTotalFileBytes", 2048)
        val invalid = mutableListOf<Any>(JSONObject.NULL, true, "limits", org.json.JSONArray(), JSONObject())
        for (key in listOf("maxFiles", "maxFileBytes", "maxTotalFileBytes")) {
            invalid.add(valid().apply { remove(key) })
            for (value in listOf(-1, 1.5, "10", true, JSONObject.NULL, 9_007_199_254_740_992L)) invalid.add(valid().put(key, value))
        }
        withDelivery(base) { delivery ->
            for (limits in invalid) {
                handle { respond(it, 200, JSONObject(configurationJson()).put("uploadLimits", limits).toString()) }
                try { loadConfiguration(delivery); fail("Invalid upload limits were accepted") } catch (_: java.io.IOException) { }
            }
        }
    }

    @Test fun configurationRejectsOversizedResponsesAndRedirects() = server { base, handle ->
        val leaked = AtomicInteger()
        handle { exchange ->
            if (exchange.requestURI.path == "/leak") { leaked.incrementAndGet(); respond(exchange, 200, configurationJson()) }
            else { exchange.responseHeaders.add("Location", "$base/leak"); respond(exchange, 302, "") }
        }
        withDelivery(base) { delivery ->
            try { loadConfiguration(delivery); fail("Redirect accepted") } catch (_: java.io.IOException) { }
            assertEquals(0, leaked.get())
            handle { respond(it, 200, configurationJson().dropLast(1) + ",\"padding\":\"" + "x".repeat(64 * 1024) + "\"}") }
            try { loadConfiguration(delivery); fail("Oversized configuration accepted") } catch (_: java.io.IOException) { }
        }
    }

    @Test fun cancelledConfigurationCannotCompleteAndDoesNotBlockFollowingRequests() = server { base, handle ->
        val started = CountDownLatch(1); val release = CountDownLatch(1); val finishes = AtomicInteger()
        handle { exchange ->
            started.countDown(); release.await(3, TimeUnit.SECONDS)
            runCatching { respond(exchange, 200, configurationJson()) }
        }
        withDelivery(base) { delivery ->
            val cancel = delivery.loadConfiguration { finishes.incrementAndGet() }
            assertTrue(started.await(2, TimeUnit.SECONDS)); cancel(); cancel(); release.countDown()
            handle { respond(it, 200, configurationJson(screenshot = false)) }
            assertFalse(loadConfiguration(delivery).screenshotEnabled)
            assertEquals(0, finishes.get())
        }
    }

    @Test fun objectAndStringDataUseAuthenticatedJsonEnvelopesAndReturnReceipts() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange ->
            requests.incrementAndGet()
            assertEquals("POST", exchange.requestMethod)
            assertEquals("/v1/sdk/teams/team/relays/relay", exchange.requestURI.path)
            assertEquals("publishable-test", exchange.requestHeaders.getFirst("X-Relay-Key"))
            assertEquals("application/json", exchange.requestHeaders.getFirst("Content-Type"))
            val json = JSONObject(String(exchange.requestBody.readBytes(), Charsets.UTF_8))
            assertEquals(submissionId, json.getString("submissionId"))
            assertEquals(2, json.getInt("schemaVersion"))
            assertEquals("data", json.getString("kind"))
            if (requests.get() == 1) {
                assertEquals(42, json.getJSONObject("data").getInt("count"))
                assertTrue(json.getJSONObject("data").isNull("nullable"))
            } else assertEquals("Plain text π \uD800 \uDFFF 🙂", json.getString("data"))
            assertFalse(json.has("screenshot")); assertFalse(json.has("uploadId"))
            listOf("message", "form", "answers", "trigger", "id").forEach { assertFalse(json.has(it)) }
            respond(exchange, 201, receipt())
        }
        withDelivery(base) { delivery ->
            val result = submit(delivery, envelope()).getOrThrow()
            assertEquals("submission-test", result.id)
            assertEquals(submissionId, result.submissionId)
            assertEquals("2026-11-28T00:00:00Z", result.receivedAt)
            assertTrue(submit(delivery, envelope().copy(data = "Plain text π \uD800 \uDFFF 🙂")).isSuccess)
        }
        assertEquals(2, requests.get())
    }

    @Test fun configuredRelaysAndTeamsAreEncodedInTheirOwnDeliveryEndpoints() = server { base, handle ->
        val paths = Collections.synchronizedList(mutableListOf<String>())
        handle { exchange -> paths.add(exchange.requestURI.rawPath); respond(exchange, 201, receipt()) }
        val first = RelayDelivery(configuration(base).copy(teamId = "team/one", relayId = "relay one"))
        val second = RelayDelivery(configuration(base).copy(teamId = "team/one", relayId = "relay/two"))
        try {
            assertTrue(submit(first, envelope()).isSuccess)
            assertTrue(submit(second, envelope()).isSuccess)
        } finally { first.shutdown(); second.shutdown() }
        assertEquals(listOf("/v1/sdk/teams/team%2Fone/relays/relay%20one", "/v1/sdk/teams/team%2Fone/relays/relay%2Ftwo"), paths)
    }

    @Test fun multipartRetainsRepeatedNamesAndExactBytesWithVersionTwoMetadata() = server { base, handle ->
        val requests = AtomicInteger()
        val original = byteArrayOf(0, 1, 13, 10, -1, 42)
        val source = original.copyOf()
        val form = RelayFormData().append("tag", "first").append("tag", "second")
            .append("text", "line one\r\nπ\r\nline three")
            .append("attachment", source, "data.bin", "application/x-relay-test")
        source.fill(9)
        handle { exchange ->
            requests.incrementAndGet()
            assertEquals("/v1/sdk/teams/team/relays/relay", exchange.requestURI.path)
            assertEquals("publishable-test", exchange.requestHeaders.getFirst("X-Relay-Key"))
            val parts = multipartParts(exchange)
            assertEquals(listOf("tag", "tag", "text", "attachment", "_relay_metadata"), parts.map { it.name })
            assertEquals("first", parts[0].text())
            assertEquals("second", parts[1].text())
            assertEquals("line one\r\nπ\r\nline three", parts[2].text())
            assertArrayEquals(original, parts[3].bytes)
            assertTrue(parts[3].headers.contains("filename=\"data.bin\""))
            assertTrue(parts[3].headers.contains("Content-Type: application/x-relay-test"))
            assertTrue(parts.last().headers.contains("Content-Type: application/json"))
            val metadata = JSONObject(parts.last().text())
            assertEquals(2, metadata.getInt("schemaVersion"))
            assertEquals("data", metadata.getString("kind"))
            assertEquals(submissionId, metadata.getString("submissionId"))
            assertFalse(metadata.has("data"))
            assertFalse(metadata.has("screenshot"))
            assertFalse(metadata.has("form"))
            respond(exchange, 201, receipt())
        }
        withDelivery(base) { delivery -> assertTrue(submit(delivery, envelope().copy(multipart = form.snapshot())).isSuccess) }
        assertEquals(1, requests.get())
    }

    @Test fun multipartQuotesAreEncodedWithoutAddingHeaders() = server { base, handle ->
        handle { exchange ->
            val parts = multipartParts(exchange)
            assertEquals("a%22b", parts[0].name)
            assertTrue(parts[0].headers.contains("filename=\"x%22y.bin\""))
            assertEquals(2, parts[0].headers.lines().size)
            assertEquals("trailing\\", parts[1].name)
            assertTrue(parts[1].headers.contains("filename=\"trailing\\\""))
            assertEquals(2, parts[1].headers.lines().size)
            respond(exchange, 201, receipt())
        }
        val form = RelayFormData().append("a\"b", byteArrayOf(42), "x\"y.bin")
            .append("trailing\\", byteArrayOf(0, -1, 42), "trailing\\")
        withDelivery(base) { delivery -> assertTrue(submit(delivery, envelope().copy(multipart = form.snapshot())).isSuccess) }
    }

    @Test fun multipartScreenshotUploadsPngBeforeSendingTheOriginalFormParts() = server { base, handle ->
        val paths = Collections.synchronizedList(mutableListOf<String>())
        handle { exchange ->
            paths.add(exchange.requestURI.path)
            when {
                exchange.requestURI.path.endsWith("/uploads") -> respond(exchange, 200, ticket(base))
                exchange.requestURI.path == "/storage" -> {
                    assertNull(exchange.requestHeaders.getFirst("X-Relay-Key"))
                    assertArrayEquals(png, multipartParts(exchange).last().bytes)
                    respond(exchange, 204, "")
                }
                else -> {
                    val parts = multipartParts(exchange)
                    assertEquals(listOf("note", "attachment", "_relay_metadata"), parts.map { it.name })
                    assertEquals("original", parts[0].text())
                    assertArrayEquals(byteArrayOf(4, 5, 6), parts[1].bytes)
                    val metadata = JSONObject(parts.last().text())
                    assertEquals("upload-test", metadata.getString("uploadId"))
                    assertEquals(png.size, metadata.getJSONObject("screenshot").getInt("byteSize"))
                    assertFalse(metadata.has("data"))
                    respond(exchange, 201, receipt())
                }
            }
        }
        val form = RelayFormData().append("note", "original").append("attachment", byteArrayOf(4, 5, 6), "input.bin")
        withDelivery(base) { delivery -> assertTrue(submit(delivery, envelope(RelayScreenshot(png, 2, 3)).copy(multipart = form.snapshot())).isSuccess) }
        assertEquals(listOf("/v1/sdk/teams/team/relays/relay/uploads", "/storage", "/v1/sdk/teams/team/relays/relay"), paths)
    }

    @Test fun localFilesAreReadDuringPreparationAndNeverDeletedOrChangedByTheSdk() = server { base, handle ->
        val file = File.createTempFile("relay-attachment-", ".bin")
        try {
            file.writeBytes(byteArrayOf(1, 2, 3))
            val snapshot = RelayFormData().append("attachment", file).snapshot()
            file.writeBytes(byteArrayOf(4, 5, 6))
            handle { exchange ->
                val part = multipartParts(exchange).first()
                assertArrayEquals(byteArrayOf(4, 5, 6), part.bytes)
                assertTrue(part.headers.contains("filename=\"${file.name}\""))
                assertTrue(part.headers.contains("Content-Type: application/octet-stream"))
                respond(exchange, 201, receipt())
            }
            withDelivery(base) { delivery ->
                assertTrue(submit(delivery, envelope().copy(multipart = snapshot)).isSuccess)
                assertTrue(submit(delivery, envelope().copy(multipart = snapshot)).isSuccess)
                val prepared = prepareMultipart(delivery, snapshot).getOrThrow()
                val owned = (prepared.parts.single() as RelayPart.Binary).source as RelaySource.Bytes
                assertTrue(owned.owned)
                assertArrayEquals(byteArrayOf(4, 5, 6), owned.value)
                prepared.clear()
                assertArrayEquals(byteArrayOf(0, 0, 0), owned.value)
            }
            assertTrue(file.exists())
            assertArrayEquals(byteArrayOf(4, 5, 6), file.readBytes())
        } finally { file.delete() }
    }

    @Test fun failedMultipartSubmissionCanRetryTheSameBytesAndSubmissionId() = server { base, handle ->
        val requests = AtomicInteger()
        val original = byteArrayOf(0, 13, 10, -1)
        val multipart = RelayFormData().append("attachment", original, "input.bin").snapshot()
        handle { exchange ->
            val parts = multipartParts(exchange)
            assertArrayEquals(original, parts.first().bytes)
            assertEquals(submissionId, JSONObject(parts.last().text()).getString("submissionId"))
            if (requests.incrementAndGet() == 1) respond(exchange, 503, "private server details")
            else respond(exchange, 201, receipt())
        }
        withDelivery(base) { delivery ->
            val value = envelope().copy(multipart = multipart)
            assertEquals(sendError, submit(delivery, value).exceptionOrNull()?.message)
            assertTrue(submit(delivery, value).isSuccess)
        }
        assertArrayEquals(byteArrayOf(0, 13, 10, -1), original)
        assertEquals(2, requests.get())
    }

    @Test fun backendUploadLimitsCanAllowMoreThanTenFilesAndMoreThanFourMiBOfRawData() = server { base, handle ->
        val bytes = ByteArray(4 * 1024 * 1024 + 1) { (it % 251).toByte() }
        val form = RelayFormData().append("large", bytes, "large.bin")
        repeat(10) { form.append("small", byteArrayOf(it.toByte()), "$it.bin") }
        handle { exchange ->
            val parts = multipartParts(exchange)
            assertEquals(12, parts.size)
            assertArrayEquals(bytes, parts.first().bytes)
            assertEquals(10, parts.count { it.name == "small" })
            respond(exchange, 201, receipt())
        }
        withDelivery(base) { delivery ->
            val limits = uploadLimits.copy(maxFiles = 11)
            assertTrue(submit(delivery, envelope().copy(multipart = form.snapshot()), limits = limits).isSuccess)
        }
    }

    @Test fun absentLimitsUseDefaultsWhileTextOnlyFormsDoNotNeedFileCapacity() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        withDelivery(base) { delivery ->
            val text = RelayFormData().append("message", "hello").snapshot()
            assertTrue(submit(delivery, envelope().copy(multipart = text), limits = null).isSuccess)
            assertTrue(submit(delivery, envelope().copy(multipart = text), limits = RelayUploadLimits(0, 0, 0)).isSuccess)
            val file = RelayFormData().append("attachment", byteArrayOf(1), "small.bin").snapshot()
            assertTrue(submit(delivery, envelope().copy(multipart = file), limits = null).isSuccess)
            val tooLarge = RelayFormData().append("attachment", ByteArray(3 * 1024 * 1024 + 1), "large.bin").snapshot()
            assertEquals("invalid-data", (submit(delivery, envelope().copy(multipart = tooLarge), limits = null).exceptionOrNull() as RelayDeliveryError).code)
            val tooMany = RelayFormData().apply { repeat(11) { append("attachment", byteArrayOf(), "$it.bin") } }.snapshot()
            assertEquals("invalid-data", (submit(delivery, envelope().copy(multipart = tooMany), limits = null).exceptionOrNull() as RelayDeliveryError).code)
        }
        assertEquals(3, requests.get())
    }

    @Test fun lowUploadLimitsRejectBeforeScreenshotTicketsOrFinalRequests() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        val form = RelayFormData().append("first", ByteArray(5), "first.bin").append("second", ByteArray(5), "second.bin").snapshot()
        val empty = RelayFormData().append("file", byteArrayOf(), "empty.bin").snapshot()
        withDelivery(base) { delivery ->
            for (limits in listOf(RelayUploadLimits(0, 100, 100), RelayUploadLimits(10, 0, 100), RelayUploadLimits(10, 100, 0))) {
                val result = submit(delivery, envelope(RelayScreenshot(png, 2, 3)).copy(multipart = empty), limits = limits)
                assertEquals("invalid-data", (result.exceptionOrNull() as RelayDeliveryError).code)
            }
            for (limits in listOf(RelayUploadLimits(1, 100, 100), RelayUploadLimits(10, 4, 100), RelayUploadLimits(10, 100, 9))) {
                val result = submit(delivery, envelope(RelayScreenshot(png, 2, 3)).copy(multipart = form), limits = limits)
                assertEquals("invalid-data", (result.exceptionOrNull() as RelayDeliveryError).code)
            }
            val opens = AtomicInteger()
            val monitored = object : java.io.File("unopened-attachment") {
                override fun isFile(): Boolean = true
                override fun length(): Long = 1
                override fun getPath(): String { opens.incrementAndGet(); return super.getPath() }
            }
            val laterOversize = RelayFormData().append("first", monitored).append("later", byteArrayOf(1, 2), "later.bin").snapshot()
            opens.set(0) // Snapshot validation reads the path string without opening it.
            val result = prepareMultipart(delivery, laterOversize, RelayUploadLimits(10, 1, 100))
            assertEquals("invalid-data", (result.exceptionOrNull() as RelayDeliveryError).code)
            assertEquals("All known sizes must be checked before opening any attachment", 0, opens.get())
        }
        assertEquals(0, requests.get())
    }

    @Test fun fileLimitsIncludeTheirExactCountPerFileAndAggregateBoundaries() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange ->
            requests.incrementAndGet()
            val parts = multipartParts(exchange)
            assertEquals(listOf(5, 5), parts.dropLast(1).map { it.bytes.size })
            respond(exchange, 201, receipt())
        }
        val form = RelayFormData().append("first", ByteArray(5), "first.bin").append("second", ByteArray(5), "second.bin").snapshot()
        withDelivery(base) { delivery ->
            assertTrue(submit(delivery, envelope().copy(multipart = form), limits = RelayUploadLimits(2, 5, 10)).isSuccess)
        }
        assertEquals(1, requests.get())
    }

    @Test fun unpreparedMultipartCannotRequestScreenshotTicketsOrSendFiles() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        withDelivery(base) { delivery ->
            val done = CountDownLatch(1)
            val result = AtomicReference<Result<RelayReceipt>>()
            val form = RelayFormData().append("attachment", byteArrayOf(1), "input.bin").snapshot()
            delivery.submit(envelope(RelayScreenshot(png, 2, 3)).copy(multipart = form)) { result.set(it); done.countDown() }
            assertTrue(done.await(4, TimeUnit.SECONDS))
            assertEquals("configuration", (result.get().exceptionOrNull() as RelayDeliveryError).code)
        }
        assertEquals(0, requests.get())
    }

    @Test fun unreadableFilesFailBeforeScreenshotUploadAndPreserveSafeErrors() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        val file = File.createTempFile("relay-missing-", ".bin")
        val snapshot = RelayFormData().append("attachment", file).snapshot()
        assertTrue(file.delete())
        withDelivery(base) { delivery ->
            val result = submit(delivery, envelope(RelayScreenshot(png, 2, 3)).copy(multipart = snapshot))
            val error = result.exceptionOrNull() as RelayDeliveryError
            assertEquals("invalid-data", error.code)
            assertFalse(error.message!!.contains(file.path))
        }
        assertEquals(0, requests.get())
    }

    @Test fun cancellingMultipartIgnoresLateResponseAndKeepsCallerFilesReadable() = server { base, handle ->
        val received = CountDownLatch(1); val release = CountDownLatch(1)
        val file = File.createTempFile("relay-cancel-", ".bin")
        file.writeBytes(byteArrayOf(1, 2, 3))
        try {
            handle { exchange ->
                received.countDown(); release.await(3, TimeUnit.SECONDS)
                runCatching { respond(exchange, 201, receipt()) }
            }
            withDelivery(base) { delivery ->
                val prepared = prepareMultipart(delivery, RelayFormData().append("attachment", file).snapshot()).getOrThrow()
                try {
                    val finishes = AtomicInteger()
                    val cancel = delivery.submit(envelope().copy(multipart = prepared)) { finishes.incrementAndGet() }
                    assertTrue(received.await(2, TimeUnit.SECONDS)); cancel(); cancel(); release.countDown()
                    assertTrue(submit(delivery, envelope()).isSuccess)
                    assertEquals(0, finishes.get())
                } finally { prepared.clear(); release.countDown() }
            }
            assertTrue(file.exists())
            assertArrayEquals(byteArrayOf(1, 2, 3), file.readBytes())
        } finally { file.delete() }
    }

    @Test fun dotRelaySegmentsAreRejectedBeforeAnyNetworkRequest() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        for (id in listOf(".", "..")) {
            try { RelayDelivery(configuration(base).copy(relayId = id)); fail("Expected invalid relay configuration") }
            catch (_: IllegalArgumentException) { }
        }
        assertEquals(0, requests.get())
    }

    @Test fun screenshotUsesBinaryMultipartThenFinalReceiptWithoutLeakingApiKey() = server { base, handle ->
        val paths = Collections.synchronizedList(mutableListOf<String>())
        handle { exchange ->
            paths.add(exchange.requestURI.path)
            when {
                exchange.requestURI.path.endsWith("/uploads") -> {
                    assertEquals("publishable-test", exchange.requestHeaders.getFirst("X-Relay-Key"))
                    val body = JSONObject(String(exchange.requestBody.readBytes(), Charsets.UTF_8))
                    assertEquals(submissionId, body.getString("submissionId"))
                    assertFalse(body.has("reportId"))
                    assertEquals(png.size, body.getJSONObject("screenshot").getInt("byteSize"))
                    respond(exchange, 200, ticket(base))
                }
                exchange.requestURI.path == "/storage" -> {
                    assertNull(exchange.requestHeaders.getFirst("X-Relay-Key"))
                    assertTrue(exchange.requestHeaders.getFirst("Content-Type")?.startsWith("multipart/form-data; boundary=") == true)
                    val body = exchange.requestBody.readBytes()
                    val text = String(body, Charsets.ISO_8859_1)
                    assertTrue(text.contains("name=\"key\"\r\n\r\nobject-key\r\n"))
                    assertTrue(text.contains("name=\"file\"; filename=\"relay.png\""))
                    assertTrue(text.contains("Content-Type: image/png\r\n"))
                    assertTrue(body.toList().windowed(png.size).any { it == png.toList() })
                    respond(exchange, 204, "")
                }
                else -> {
                    val body = JSONObject(String(exchange.requestBody.readBytes(), Charsets.UTF_8))
                    assertEquals("upload-test", body.getString("uploadId"))
                    assertEquals(png.size, body.getJSONObject("screenshot").getInt("byteSize"))
                    assertFalse(body.getJSONObject("screenshot").has("data"))
                    respond(exchange, 201, receipt())
                }
            }
        }
        val envelope = envelope(RelayScreenshot(png, 2, 3))
        withDelivery(base) { delivery -> assertTrue(submit(delivery, envelope).isSuccess) }
        assertEquals(listOf("/v1/sdk/teams/team/relays/relay/uploads", "/storage", "/v1/sdk/teams/team/relays/relay"), paths)
        assertArrayEquals(png, envelope.screenshot!!.data)
    }

    @Test fun acceptedTicketStopsWithoutUploadingOrSubmittingAgain() = server { base, handle ->
        val calls = AtomicInteger()
        handle { exchange -> calls.incrementAndGet(); respond(exchange, 200, JSONObject(receipt()).put("alreadyAccepted", true).toString()) }
        withDelivery(base) { delivery -> assertEquals("submission-test", submit(delivery, envelope(RelayScreenshot(png, 2, 3))).getOrThrow().id) }
        assertEquals(1, calls.get())
    }

    @Test fun failedFinalRequestAllowsExplicitRetryWithSameSubmissionAndImage() = server { base, handle ->
        val submissions = AtomicInteger()
        val uploads = AtomicInteger()
        handle { exchange ->
            when {
                exchange.requestURI.path.endsWith("/uploads") -> { uploads.incrementAndGet(); respond(exchange, 200, ticket(base)) }
                exchange.requestURI.path == "/storage" -> { exchange.requestBody.readBytes(); respond(exchange, 204, "") }
                else -> {
                    assertEquals(submissionId, JSONObject(String(exchange.requestBody.readBytes(), Charsets.UTF_8)).getString("submissionId"))
                    if (submissions.incrementAndGet() == 1) respond(exchange, 503, "internal details must not be displayed")
                    else respond(exchange, 201, receipt())
                }
            }
        }
        val envelope = envelope(RelayScreenshot(png, 2, 3))
        withDelivery(base) { delivery ->
            assertEquals(sendError, submit(delivery, envelope).exceptionOrNull()?.message)
            assertArrayEquals(png, envelope.screenshot!!.data)
            assertTrue(submit(delivery, envelope).isSuccess)
        }
        assertEquals(2, submissions.get()); assertEquals(2, uploads.get())
    }

    @Test fun apiAndStorageRedirectsAreNotFollowed() = server { base, handle ->
        val leaked = AtomicInteger()
        handle { exchange ->
            when {
                exchange.requestURI.path == "/leak" -> { leaked.incrementAndGet(); respond(exchange, 201, receipt()) }
                exchange.requestURI.path.endsWith("/uploads") -> respond(exchange, 200, ticket(base))
                else -> { exchange.responseHeaders.add("Location", "$base/leak"); respond(exchange, 302, "") }
            }
        }
        withDelivery(base) { delivery ->
            assertEquals(sendError, submit(delivery, envelope()).exceptionOrNull()?.message)
            assertEquals(sendError, submit(delivery, envelope(RelayScreenshot(png, 2, 3))).exceptionOrNull()?.message)
        }
        assertEquals(0, leaked.get())
    }

    @Test fun invalidReceiptsNeverAcknowledgeSuccess() = server { base, handle ->
        val receipt = JSONObject(receipt()).getJSONObject("receipt")
        val variants = listOf(
            JSONObject(receipt.toString()).put("submissionId", "wrong-submission"),
            JSONObject(receipt.toString()).put("id", ""),
            JSONObject(receipt.toString()).put("receivedAt", JSONObject.NULL),
            JSONObject(receipt.toString()).put("receivedAt", "2026-02-30T00:00:00Z"),
            JSONObject(receipt.toString()).put("receivedAt", "not-a-date"),
            JSONObject().put("eventId", "legacy-event").put("reportId", submissionId).put("receivedAt", "2026-11-28T00:00:00Z"),
        )
        withDelivery(base) { delivery ->
            for (invalid in variants) {
                handle { respond(it, 201, JSONObject().put("receipt", invalid).toString()) }
                assertEquals(invalidResponse, submit(delivery, envelope()).exceptionOrNull()?.message)
            }
            handle { respond(it, 201, "{}") }
            assertEquals(invalidResponse, submit(delivery, envelope()).exceptionOrNull()?.message)
        }
    }

    @Test fun malformedUploadTicketsNeverSendImageBytesOrCredentialsToTheirTarget() = server { base, handle ->
        val storage = AtomicInteger()
        val variants = listOf(
            JSONObject(ticket(base)).put("url", "file:///tmp/capture.png"),
            JSONObject(ticket(base)).put("url", "http://user:password@127.0.0.1:${URI(base).port}/storage"),
            JSONObject(ticket(base)).put("fields", JSONObject().put("file", "injected")),
            JSONObject(ticket(base)).put("fields", JSONObject().put("key\r\nX-Injected", "value")),
            JSONObject(ticket(base)).put("fields", JSONObject().put("key", 42)),
            JSONObject(ticket(base)).put("fields", JSONObject().put("key", "invalid\uD800")),
            JSONObject(ticket(base)).put("expiresAt", "not-a-date"),
        )
        withDelivery(base) { delivery ->
            for (invalid in variants) {
                handle { exchange ->
                    if (exchange.requestURI.path == "/storage") storage.incrementAndGet()
                    // Preserve the intentional lone code unit on the test wire instead of Charset replacing it with '?'.
                    respond(exchange, 200, invalid.toString().replace("\uD800", "\\ud800"))
                }
                assertTrue(submit(delivery, envelope(RelayScreenshot(png, 2, 3))).isFailure)
            }
        }
        assertEquals(0, storage.get())
    }

    @Test fun isoTimestampsAcceptOffsetsFractionsAndDoNotUseTheDeviceClockForExpiry() = server { base, handle ->
        val timestamp = "2026-11-28T05:30:00.123456789+05:30"
        handle { exchange ->
            when {
                exchange.requestURI.path.endsWith("/uploads") -> respond(exchange, 200, JSONObject(ticket(base)).put("expiresAt", "2000-01-01T00:00:00Z").toString())
                exchange.requestURI.path == "/storage" -> respond(exchange, 204, "")
                else -> respond(exchange, 201, JSONObject(receipt()).apply { getJSONObject("receipt").put("receivedAt", timestamp) }.toString())
            }
        }
        withDelivery(base) { delivery ->
            assertEquals(timestamp, submit(delivery, envelope(RelayScreenshot(png, 2, 3))).getOrThrow().receivedAt)
        }
    }

    @Test fun configuredReadTimeoutSettlesFailureWithoutWaitingForServer() = server { base, handle ->
        val release = CountDownLatch(1)
        handle { exchange ->
            exchange.requestBody.readBytes(); release.await(3, TimeUnit.SECONDS)
            runCatching { respond(exchange, 201, receipt()) }
        }
        val delivery = RelayDelivery(configuration(base).copy(readTimeoutMillis = 100))
        try { assertEquals("Sending timed out. Please try again.", submit(delivery, envelope()).exceptionOrNull()?.message) }
        finally { release.countDown(); delivery.shutdown() }
    }

    @Test fun metadataTooLargeReturnsActionableErrorWithoutScreenshotAdvice() = server { base, handle ->
        handle { exchange -> respond(exchange, 413, "private server details") }
        withDelivery(base) { delivery ->
            assertEquals("Submission exceeds 128 KiB. Reduce the data and try again.", submit(delivery, envelope()).exceptionOrNull()?.message)
        }
    }

    @Test fun oversizedMetadataIsRejectedBeforeAnyRequest() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        val large = envelope().copy(data = "x".repeat(128 * 1024))
        withDelivery(base) { delivery ->
            assertEquals("Submission exceeds 128 KiB. Reduce the data and try again.", submit(delivery, large).exceptionOrNull()?.message)
        }
        assertEquals(0, requests.get())
    }

    @Test fun oversizedReceiptsAreRejected() = server { base, handle ->
        handle { exchange ->
            respond(exchange, 201, JSONObject(receipt()).put("padding", "x".repeat(64 * 1024)).toString())
        }
        withDelivery(base) { delivery -> assertEquals(invalidResponse, submit(delivery, envelope()).exceptionOrNull()?.message) }
    }

    @Test fun cancellationDisconnectsPendingRequestAndIgnoresLateResponse() = server { base, handle ->
        val received = CountDownLatch(1); val release = CountDownLatch(1)
        handle { exchange ->
            exchange.requestBody.readBytes(); received.countDown(); release.await(3, TimeUnit.SECONDS)
            runCatching { respond(exchange, 201, receipt()) }
        }
        withDelivery(base) { delivery ->
            val finishes = AtomicInteger()
            val cancel = delivery.submit(envelope()) { finishes.incrementAndGet() }
            assertTrue(received.await(2, TimeUnit.SECONDS)); cancel(); cancel(); release.countDown()
            assertTrue(submit(delivery, envelope()).isSuccess)
            assertEquals(0, finishes.get())
        }
    }

    @Test fun oversizeScreenshotMakesNoRequestAndExplainsHowToRetry() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        withDelivery(base) { delivery ->
            val image = RelayScreenshot(ByteArray(8 * 1024 * 1024 + 1), 1, 1)
            assertEquals(screenshotError, submit(delivery, envelope(image)).exceptionOrNull()?.message)
        }
        assertEquals(0, requests.get())
    }

    @Test fun storageSizeFailurePreservesImageAndProvidesAnExplicitRetryOption() = server { base, handle ->
        handle { exchange ->
            if (exchange.requestURI.path.endsWith("/uploads")) respond(exchange, 200, ticket(base))
            else respond(exchange, 413, "private storage details")
        }
        val envelope = envelope(RelayScreenshot(png, 2, 3))
        withDelivery(base) { delivery -> assertEquals(screenshotError, submit(delivery, envelope).exceptionOrNull()?.message) }
        assertArrayEquals(png, envelope.screenshot!!.data)
    }

    @Test fun invalidDeliveryConfigurationIsRejectedBeforeNetwork() {
        for (configuration in listOf(
            configuration("file:///tmp/no"), configuration("https://user:pass@example.com"),
            configuration("https://example.com?key=bad"), configuration("https://example.com#fragment"),
            configuration("https://example.com").copy(readTimeoutMillis = 0),
            configuration("https://example.com").copy(connectTimeoutMillis = 0),
            configuration("https://example.com").copy(teamId = " "),
            configuration("https://example.com").copy(teamId = "."),
            configuration("https://example.com").copy(teamId = ".."),
            configuration("https://example.com").copy(teamId = "team\uD800"),
            configuration("https://example.com").copy(relayId = "relay\uDFFF"),
            configuration("https://example.com").copy(relayId = ""),
            configuration("https://example.com").copy(relayId = " "),
            configuration("https://example.com").copy(relayId = "."),
            configuration("https://example.com").copy(relayId = ".."),
            configuration("https://example.com").copy(relayId = "x".repeat(129)),
            configuration("https://example.com").copy(publishableKey = "key\nheader"),
        )) {
            try { RelayDelivery(configuration); fail("Expected invalid delivery configuration") } catch (_: IllegalArgumentException) { }
        }
    }

    private fun envelope(image: RelayScreenshot? = null) = RelayEnvelope(
        submissionId, "2026-11-28T00:00:00Z", "data", mapOf("count" to 42, "nullable" to null),
        RelayApp("app.test", "1", "1"), RelaySdk(), emptyMap(), emptyMap(), image,
    )
    private fun configuration(base: String) = RelayConfiguration(
        teamId = "team", relayId = relayId, publishableKey = "publishable-test", baseUrl = base,
        connectTimeoutMillis = 1000, readTimeoutMillis = 2000,
    )
    private fun configurationJson(enabled: Boolean = true, screenshot: Boolean = true) = """{"schemaVersion":2,"enabled":$enabled,"screenshotEnabled":$screenshot}"""
    private fun configurationWithLimits(limits: RelayUploadLimits) = JSONObject(configurationJson()).put("uploadLimits", JSONObject()
        .put("maxFiles", limits.maxFiles).put("maxFileBytes", limits.maxFileBytes).put("maxTotalFileBytes", limits.maxTotalFileBytes)).toString()
    private fun receipt() = """{"receipt":{"id":"submission-test","submissionId":"$submissionId","receivedAt":"2026-11-28T00:00:00Z"}}"""
    private fun ticket(base: String) = """{"uploadId":"upload-test","url":"$base/storage","fields":{"key":"object-key","policy":"signed-policy"},"expiresAt":"2026-11-28T00:05:00Z"}"""

    private fun withDelivery(base: String, body: (RelayDelivery) -> Unit) {
        val delivery = RelayDelivery(configuration(base))
        try { body(delivery) } finally { delivery.shutdown() }
    }

    private fun submit(delivery: RelayDelivery, envelope: RelayEnvelope, limits: RelayUploadLimits? = uploadLimits): Result<RelayReceipt> {
        val prepared = if (envelope.multipart == null) null else {
            val result = prepareMultipart(delivery, envelope.multipart, limits)
            if (result.isFailure) return Result.failure(result.exceptionOrNull()!!)
            result.getOrThrow()
        }
        val done = CountDownLatch(1)
        val result = AtomicReference<Result<RelayReceipt>>()
        try {
            delivery.submit(envelope.copy(multipart = prepared)) { result.set(it); done.countDown() }
            assertTrue("Delivery did not settle", done.await(4, TimeUnit.SECONDS))
            return result.get()
        } finally { prepared?.clear() }
    }

    private fun prepareMultipart(delivery: RelayDelivery, value: RelayMultipart, limits: RelayUploadLimits? = uploadLimits): Result<RelayMultipart> {
        val done = CountDownLatch(1)
        val result = AtomicReference<Result<RelayMultipart>>()
        delivery.prepareMultipart(value, limits) { result.set(it); done.countDown() }
        assertTrue("Attachment preparation did not settle", done.await(4, TimeUnit.SECONDS))
        return result.get()
    }

    private data class MultipartPart(val name: String, val headers: String, val bytes: ByteArray) {
        fun text(): String = String(bytes, Charsets.UTF_8)
    }

    private fun multipartParts(exchange: HttpExchange): List<MultipartPart> {
        val contentType = exchange.requestHeaders.getFirst("Content-Type")!!
        assertTrue(contentType.startsWith("multipart/form-data; boundary="))
        val boundary = contentType.substringAfter("boundary=")
        val wire = String(exchange.requestBody.readBytes(), Charsets.ISO_8859_1)
        return wire.split("--$boundary").drop(1).dropLast(1).map { raw ->
            assertTrue(raw.startsWith("\r\n")); assertTrue(raw.endsWith("\r\n"))
            val part = raw.removePrefix("\r\n").removeSuffix("\r\n")
            val separator = part.indexOf("\r\n\r\n")
            assertTrue(separator >= 0)
            val headers = part.substring(0, separator)
            val name = Regex("(?:^|; )name=\"([^\"]*)\"").find(headers.substringBefore("\r\n"))!!.groupValues[1]
            MultipartPart(name, headers, part.substring(separator + 4).toByteArray(Charsets.ISO_8859_1))
        }
    }

    private fun loadConfiguration(delivery: RelayDelivery): RelayRuntimeConfiguration {
        val done = CountDownLatch(1)
        val result = AtomicReference<Result<RelayRuntimeConfiguration>>()
        delivery.loadConfiguration { result.set(it); done.countDown() }
        assertTrue("Configuration did not settle", done.await(4, TimeUnit.SECONDS))
        return result.get().getOrThrow()
    }

    private fun respond(exchange: HttpExchange, status: Int, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        exchange.responseHeaders.add("Content-Type", "application/json")
        exchange.sendResponseHeaders(status, if (status == 204) -1 else bytes.size.toLong())
        if (status != 204) exchange.responseBody.write(bytes)
        exchange.close()
    }

    private fun server(body: (String, ((HttpExchange) -> Unit) -> Unit) -> Unit) {
        val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val executor = Executors.newCachedThreadPool { task -> Thread(task, "RelayDeliveryTest").apply { isDaemon = true } }
        val handler = AtomicReference<(HttpExchange) -> Unit>({ throw AssertionError("No handler") })
        val sockets = Collections.synchronizedList(mutableListOf<Socket>())
        thread(isDaemon = true, name = "RelayDeliveryTest.accept") {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                sockets.add(socket)
                executor.execute { try { handler.get()(HttpExchange(socket)) } finally { socket.close(); sockets.remove(socket) } }
            }
        }
        try { body("http://127.0.0.1:${server.localPort}") { handler.set(it) } }
        finally {
            server.close()
            synchronized(sockets) { sockets.forEach { it.close() } }
            executor.shutdownNow()
        }
    }

    /** Fixed-length local HTTP fixture, independent of Android or JDK HTTP-server modules. */
    private class HttpExchange(private val socket: Socket) {
        val requestHeaders = Headers()
        val responseHeaders = Headers()
        val requestURI: URI
        val requestMethod: String
        val requestBody: InputStream
        val responseBody get() = socket.getOutputStream()

        init {
            socket.soTimeout = 4000
            val input = socket.getInputStream()
            val firstLine = line(input).split(' ')
            requestMethod = firstLine[0]; requestURI = URI(firstLine[1])
            while (true) {
                val header = line(input)
                if (header.isEmpty()) break
                requestHeaders.add(header.substringBefore(':'), header.substringAfter(':').trim())
            }
            val bytes = ByteArray(requestHeaders.getFirst("Content-Length")?.toInt() ?: 0)
            DataInputStream(input).readFully(bytes)
            requestBody = ByteArrayInputStream(bytes)
        }

        fun sendResponseHeaders(status: Int, length: Long) {
            responseBody.write(buildString {
                append("HTTP/1.1 $status Test\r\nContent-Length: ${maxOf(0, length)}\r\nConnection: close\r\n")
                responseHeaders.values.forEach { (name, value) -> append("$name: $value\r\n") }
                append("\r\n")
            }.toByteArray(Charsets.ISO_8859_1))
        }

        fun close() { socket.close() }

        private fun line(input: InputStream): String = buildString {
            while (true) {
                val byte = input.read()
                if (byte == -1 || byte == 10) break
                if (byte != 13) append(byte.toChar())
                check(length < 65536)
            }
        }
    }

    private class Headers {
        val values = LinkedHashMap<String, String>()
        fun add(name: String, value: String) { values[name] = value }
        fun getFirst(name: String): String? = values.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
    }
}
