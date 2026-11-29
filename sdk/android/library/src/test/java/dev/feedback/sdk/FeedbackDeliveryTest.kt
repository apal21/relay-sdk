package dev.feedback.sdk

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.DataInputStream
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

class FeedbackDeliveryTest {
    private val reportId = "8d81e8dd-5df6-43c6-a420-170ed02e8000"
    private val png = byteArrayOf(0, 1, 2, -1, 5)

    @Test fun configurationUsesAuthenticatedGetWithoutARequestBody() = server { base, handle ->
        handle { exchange ->
            assertEquals("GET", exchange.requestMethod)
            assertEquals("/v1/sdk/projects/project/triggers/form", exchange.requestURI.path)
            assertEquals("publishable-test", exchange.requestHeaders.getFirst("X-Feedback-Key"))
            assertEquals(0, exchange.requestBody.readBytes().size)
            respond(exchange, 200, """{"schemaVersion":1, "type": "form","enabled":false,"screenshotEnabled":true,"shakeEnabled":false}""")
        }
        withDelivery(base) { delivery ->
            val result = loadConfiguration(delivery)
            assertFalse(result.enabled); assertTrue(result.screenshotEnabled); assertFalse(result.shakeEnabled)
        }
    }

    @Test fun configurationRequiresSupportedVersionAndActualBooleans() = server { base, handle ->
        withDelivery(base) { delivery ->
            for (body in listOf("{}", """{"schemaVersion":2, "type": "form","enabled":true,"screenshotEnabled":true,"shakeEnabled":true}""",
                """{"schemaVersion":1, "type": "form","enabled":"true","screenshotEnabled":true,"shakeEnabled":true}""",
                """{"schemaVersion":1, "type": "form","enabled":true,"shakeEnabled":true}""")) {
                handle { respond(it, 200, body) }
                try { loadConfiguration(delivery); fail("Invalid configuration was accepted") } catch (_: java.io.IOException) { }
            }
        }
    }

    @Test fun configurationRejectsOversizedResponsesAndRedirects() = server { base, handle ->
        val leaked = AtomicInteger()
        handle { exchange ->
            if (exchange.requestURI.path == "/leak") { leaked.incrementAndGet(); respond(exchange, 200, "{}") }
            else { exchange.responseHeaders.add("Location", "$base/leak"); respond(exchange, 302, "") }
        }
        withDelivery(base) { delivery ->
            try { loadConfiguration(delivery); fail("Redirect accepted") } catch (_: java.io.IOException) { }
            assertEquals(0, leaked.get())
            handle { respond(it, 200, " ".repeat(16 * 1024 + 1)) }
            try { loadConfiguration(delivery); fail("Oversized configuration accepted") } catch (_: java.io.IOException) { }
        }
    }

    @Test fun cancelledConfigurationCannotCompleteAndDoesNotBlockFollowingRequests() = server { base, handle ->
        val started = CountDownLatch(1); val release = CountDownLatch(1); val finishes = AtomicInteger()
        handle { exchange ->
            started.countDown(); release.await(3, TimeUnit.SECONDS)
            runCatching { respond(exchange, 200, "{}") }
        }
        withDelivery(base) { delivery ->
            val cancel = delivery.loadConfiguration { finishes.incrementAndGet() }
            assertTrue(started.await(2, TimeUnit.SECONDS)); cancel(); release.countDown()
            handle { respond(it, 200, """{"schemaVersion":1, "type": "form","enabled":true,"screenshotEnabled":false,"shakeEnabled":true}""") }
            assertTrue(loadConfiguration(delivery).shakeEnabled)
            assertEquals(0, finishes.get())
        }
    }

    @Test fun textOnlyUsesOneAuthenticatedEventsRequest() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange ->
            requests.incrementAndGet()
            assertTrue(exchange.requestURI.path.endsWith("/triggers/form"))
            assertEquals("publishable-test", exchange.requestHeaders.getFirst("X-Feedback-Key"))
            val json = JSONObject(String(exchange.requestBody.readBytes(), Charsets.UTF_8))
            assertEquals(reportId, json.getString("id")); assertFalse(json.has("screenshot")); assertFalse(json.has("uploadId"))
            respond(exchange, 201, receipt())
        }
        withDelivery(base) { delivery -> assertNull(submit(delivery, report())) }
        assertEquals(1, requests.get())
    }

    @Test fun screenshotUsesBinaryMultipartThenFinalReceiptWithoutLeakingApiKey() = server { base, handle ->
        val paths = Collections.synchronizedList(mutableListOf<String>())
        handle { exchange ->
            paths.add(exchange.requestURI.path)
            when {
                exchange.requestURI.path.endsWith("/uploads") -> {
                    val body = JSONObject(String(exchange.requestBody.readBytes(), Charsets.UTF_8))
                    assertEquals(reportId, body.getString("reportId"))
                    assertEquals(png.size, body.getJSONObject("screenshot").getInt("byteSize"))
                    respond(exchange, 200, ticket(base))
                }
                exchange.requestURI.path == "/storage" -> {
                    assertNull(exchange.requestHeaders.getFirst("X-Feedback-Key"))
                    assertTrue(exchange.requestHeaders.getFirst("Content-Type")?.startsWith("multipart/form-data; boundary=") == true)
                    val body = exchange.requestBody.readBytes()
                    val text = String(body, Charsets.ISO_8859_1)
                    assertTrue(text.contains("name=\"key\"\r\n\r\nobject-key\r\n"))
                    assertTrue(text.contains("name=\"file\"; filename=\"feedback.png\""))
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
        val report = report(FeedbackScreenshot(png, 2, 3))
        withDelivery(base) { delivery -> assertNull(submit(delivery, report)) }
        assertEquals(listOf("/v1/sdk/projects/project/triggers/form/uploads", "/storage", "/v1/sdk/projects/project/triggers/form"), paths)
        assertArrayEquals(png, report.screenshot!!.data)
    }

    @Test fun acceptedTicketStopsWithoutUploadingOrSubmittingAgain() = server { base, handle ->
        val calls = AtomicInteger()
        handle { exchange -> calls.incrementAndGet(); respond(exchange, 200, JSONObject(receipt()).put("alreadyAccepted", true).toString()) }
        withDelivery(base) { delivery -> assertNull(submit(delivery, report(FeedbackScreenshot(png, 2, 3)))) }
        assertEquals(1, calls.get())
    }

    @Test fun failedFinalRequestAllowsExplicitRetryWithSameReportAndImage() = server { base, handle ->
        val events = AtomicInteger()
        val uploads = AtomicInteger()
        handle { exchange ->
            when {
                exchange.requestURI.path.endsWith("/uploads") -> { uploads.incrementAndGet(); respond(exchange, 200, ticket(base)) }
                exchange.requestURI.path == "/storage" -> { exchange.requestBody.readBytes(); respond(exchange, 204, "") }
                else -> {
                    assertEquals(reportId, JSONObject(String(exchange.requestBody.readBytes(), Charsets.UTF_8)).getString("id"))
                    if (events.incrementAndGet() == 1) respond(exchange, 503, "internal details must not be displayed")
                    else respond(exchange, 201, receipt())
                }
            }
        }
        val report = report(FeedbackScreenshot(png, 2, 3))
        withDelivery(base) { delivery ->
            assertEquals("Could not submit feedback. Please try again.", submit(delivery, report))
            assertArrayEquals(png, report.screenshot!!.data)
            assertNull(submit(delivery, report))
        }
        assertEquals(2, events.get()); assertEquals(2, uploads.get())
    }

    @Test fun apiRedirectIsNotFollowed() = server { base, handle ->
        val leaked = AtomicInteger()
        handle { exchange ->
            if (exchange.requestURI.path == "/leak") { leaked.incrementAndGet(); respond(exchange, 201, receipt()) }
            else { exchange.responseHeaders.add("Location", "$base/leak"); respond(exchange, 302, "") }
        }
        withDelivery(base) { delivery -> assertNotNull(submit(delivery, report())) }
        assertEquals(0, leaked.get())
    }

    @Test fun mismatchedReceiptNeverAcknowledgesSuccess() = server { base, handle ->
        handle { exchange -> respond(exchange, 201, receipt().replace(reportId, "wrong-report")) }
        withDelivery(base) { delivery -> assertEquals("Feedback service returned an invalid response. Please try again.", submit(delivery, report())) }
    }

    @Test fun configuredReadTimeoutSettlesFailureWithoutWaitingForServer() = server { base, handle ->
        val release = CountDownLatch(1)
        handle { exchange ->
            exchange.requestBody.readBytes()
            release.await(3, TimeUnit.SECONDS)
            runCatching { respond(exchange, 201, receipt()) }
        }
        val delivery = FeedbackDelivery(configuration(base).copy(readTimeoutMillis = 100))
        try { assertEquals("Submission timed out. Please try again.", submit(delivery, report())) }
        finally { release.countDown(); delivery.shutdown() }
    }

    @Test fun textMetadataTooLargeDoesNotSuggestRemovingAnAbsentScreenshot() = server { base, handle ->
        handle { exchange -> respond(exchange, 413, "") }
        withDelivery(base) { delivery -> assertEquals("Feedback report is too large. Please shorten it and try again.", submit(delivery, report())) }
    }

    @Test fun cancellationDisconnectsPendingRequestAndIgnoresLateResponse() = server { base, handle ->
        val received = CountDownLatch(1)
        val release = CountDownLatch(1)
        handle { exchange ->
            exchange.requestBody.readBytes(); received.countDown(); release.await(3, TimeUnit.SECONDS)
            runCatching { respond(exchange, 201, receipt()) }
        }
        withDelivery(base) { delivery ->
            val finishes = AtomicInteger()
            val completion = FeedbackCompletion { finishes.incrementAndGet() }
            delivery.submit(report(), completion)
            assertTrue(received.await(2, TimeUnit.SECONDS))
            completion.cancel()
            release.countDown()
            // A following attempt must not be blocked by the cancelled HTTP request.
            assertNull(submit(delivery, report()))
            assertEquals(0, finishes.get())
        }
    }

    @Test fun oversizeScreenshotMakesNoRequestAndSuggestsRemoval() = server { base, handle ->
        val requests = AtomicInteger()
        handle { exchange -> requests.incrementAndGet(); respond(exchange, 201, receipt()) }
        withDelivery(base) { delivery ->
            val image = FeedbackScreenshot(ByteArray(8 * 1024 * 1024 + 1), 1, 1)
            assertEquals("Screenshot too large. Remove it and try again.", submit(delivery, report(image)))
        }
        assertEquals(0, requests.get())
    }

    @Test fun invalidDeliveryConfigurationIsRejectedBeforeNetwork() {
        for (configuration in listOf(
            configuration("file:///tmp/no"), configuration("https://user:pass@example.com"),
            configuration("https://example.com?key=bad"), configuration("https://example.com").copy(readTimeoutMillis = 0),
            configuration("https://example.com").copy(publishableKey = "key\nheader"),
        )) {
            try { FeedbackDelivery(configuration); fail("Expected invalid delivery configuration") } catch (_: IllegalArgumentException) { }
        }
    }

    private fun report(image: FeedbackScreenshot? = null) = FeedbackReport(reportId, "2026-11-28T00:00:00Z", "code", "Feedback", FeedbackApp("dev.test", "1", "1"), FeedbackSdk(), emptyMap(), emptyMap(), image)
    private fun configuration(base: String) = FeedbackDeliveryConfiguration(base, "project", "form", "publishable-test", 1000, 2000)
    private fun receipt() = """{"receipt":{"eventId":"event-test","reportId":"$reportId","receivedAt":"2026-11-28T00:00:00Z"}}"""
    private fun ticket(base: String) = """{"uploadId":"upload-test","url":"$base/storage","fields":{"key":"object-key","policy":"signed-policy"},"expiresAt":"2026-11-28T00:05:00Z"}"""

    private fun withDelivery(base: String, body: (FeedbackDelivery) -> Unit) {
        val delivery = FeedbackDelivery(configuration(base))
        try { body(delivery) } finally { delivery.shutdown() }
    }

    private fun submit(delivery: FeedbackDelivery, report: FeedbackReport): String? {
        val done = CountDownLatch(1)
        var error: String? = null
        delivery.submit(report, FeedbackCompletion { error = it; done.countDown() })
        assertTrue("Delivery did not settle", done.await(4, TimeUnit.SECONDS))
        return error
    }

    private fun loadConfiguration(delivery: FeedbackDelivery): FeedbackRuntimeConfiguration {
        val done = CountDownLatch(1)
        val result = AtomicReference<Result<FeedbackRuntimeConfiguration>>()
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
        val executor = Executors.newCachedThreadPool { task -> Thread(task, "FeedbackDeliveryTest").apply { isDaemon = true } }
        val handler = AtomicReference<(HttpExchange) -> Unit>({ throw AssertionError("No handler") })
        val sockets = Collections.synchronizedList(mutableListOf<Socket>())
        thread(isDaemon = true, name = "FeedbackDeliveryTest.accept") {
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

    /** Tiny fixed-length HTTP fixture: no HTTP test dependency or JDK-only module is needed. */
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
