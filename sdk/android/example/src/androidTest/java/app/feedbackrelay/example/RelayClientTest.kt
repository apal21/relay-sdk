package app.feedbackrelay.example

import android.app.Application
import android.graphics.BitmapFactory
import android.graphics.Color
import android.os.Looper
import android.os.SystemClock
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.feedbackrelay.sdk.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.DataInputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

@RunWith(AndroidJUnit4::class)
class RelayClientTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val application get() = instrumentation.targetContext.applicationContext as Application
    private fun client(server: Fixture, context: Map<String, Any?> = emptyMap(), relayId: String = "contact",
                       screenshotEnabled: Boolean = true, uploadLimits: RelayUploadLimits = RelayUploadLimits(), replay: RelayReplayProvider? = null) = RelayClient(application,
        RelayConfiguration("team", relayId, "pk_test", server.base, context = context, screenshotEnabled = screenshotEnabled,
            readTimeoutMillis = 5_000, uploadLimits = uploadLimits, replay = replay))

    @Test fun rawJsonAndContextAreDetachedWithTheirOriginalTypes() = Fixture().use { server ->
        val context = mutableMapOf<String, Any?>("account" to "before")
        val child = mutableMapOf<String, Any?>("count" to 0, "enabled" to false, "empty" to null)
        val data = mutableMapOf<String, Any?>("child" to child, "items" to listOf(0, false, null))
        val client = client(server, context)
        try {
            val result = AtomicReference<Result<RelayReceipt>>(); val done = CountDownLatch(1)
            client.send(data, options = RelaySendOptions(screenshotEnabled = false)) { result.set(it); assertMain(); done.countDown() }
            child["count"] = 99; context["account"] = "after"; client.setContext(mapOf("account" to "future"))
            await(done); assertTrue(result.get().isSuccess)
            val report = server.submissions.single()
            assertEquals("before", report.getJSONObject("context").getString("account"))
            val copied = report.getJSONObject("data").getJSONObject("child")
            assertEquals(0, copied.getInt("count")); assertFalse(copied.getBoolean("enabled")); assertTrue(copied.isNull("empty"))
            assertEquals("data", report.getString("kind")); assertEquals(2, report.getInt("schemaVersion"))
            assertFalse(report.has("form")); assertFalse(report.has("message")); assertFalse(report.has("answers"))
        } finally { client.destroy() }
    }

    @Test fun optionalMetadataAndWindowFailuresDoNotCrashOrRetireTheClient() = withHost { host, _, _ -> Fixture().use { server ->
        val realApplication = application
        val unavailableIdentity = object : Application() {
            override fun getContentResolver(): android.content.ContentResolver = realApplication.contentResolver
            override fun getPackageManager(): android.content.pm.PackageManager = realApplication.packageManager
            override fun getPackageName(): String = throw IllegalStateException("Synthetic unavailable identity")
        }
        val client = RelayClient(unavailableIdentity, RelayConfiguration("team", "contact", "pk_test", server.base, appVersion = "1.2", appBuild = "42"))
        try {
            assertTrue(send { client.send("identity unavailable", callback = it) }.isSuccess)
            val app = server.submissions.single().getJSONObject("app")
            assertEquals("unknown", app.getString("id")); assertEquals("1.2", app.getString("version")); assertEquals("42", app.getString("build"))
            lateinit var unavailableWindow: android.app.Activity
            main {
                unavailableWindow = object : android.app.Activity() {
                    override fun hasWindowFocus(): Boolean = true
                    override fun getWindow(): android.view.Window = throw IllegalStateException("Synthetic unavailable window")
                }
            }
            assertTrue(send { client.send("capture unavailable", unavailableWindow, callback = it) }.isSuccess)
            assertFalse(server.submissions[1].has("screenshot"))
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            assertTrue(send { client.send("capture recovered", host.get(), callback = it) }.isSuccess)
            assertTrue("A failed optional capture must release its queue and resource slot", server.submissions[2].has("screenshot"))
        } finally { client.destroy() }
    } }

    @Test fun callbackFailuresAreContainedAfterCleanupAndLeaveTheClientUsable() = Fixture().use { server ->
        val client = client(server); val done = CountDownLatch(1); val calls = AtomicInteger()
        try {
            client.send("accepted") { result ->
                assertMain(); assertTrue(result.isSuccess); calls.incrementAndGet(); done.countDown()
                throw IllegalStateException("Synthetic host callback failure")
            }
            await(done)
            assertTrue(send { client.send("after callback", callback = it) }.isSuccess)
            assertEquals(1, calls.get())
            val assertion = CountDownLatch(1)
            client.send("assertion callback") { result ->
                assertMain(); assertTrue(result.isSuccess); assertion.countDown()
                throw AssertionError("Synthetic host assertion")
            }
            await(assertion)
            assertTrue(send { client.send("after assertion", callback = it) }.isSuccess)
        } finally { client.destroy() }
    }

    @Test fun errorsAndCircularObjectsUseDiagnosticNormalizationWithoutAnActivity() = Fixture().use { server ->
        val client = client(server)
        try {
            assertTrue(send { callback -> client.send(IllegalStateException("Synthetic", IllegalArgumentException("Cause")), callback = callback) }.isSuccess)
            val cycle = linkedMapOf<String, Any?>("password" to "synthetic"); cycle["self"] = cycle
            assertTrue(send { callback -> client.send(cycle, callback = callback) }.isSuccess)
            val first = server.submissions[0].getJSONObject("data")
            assertEquals("error", first.getString("type")); assertTrue(first.getJSONObject("value").has("cause"))
            val second = server.submissions[1].getJSONObject("data").getJSONObject("value")
            assertEquals("#", second.getJSONObject("self").getString("\$ref"))
            assertEquals("redacted", second.getJSONObject("password").getString("\$type"))
            assertFalse(server.submissions[0].getJSONObject("device").has("viewport"))
        } finally { client.destroy() }
    }

    @Test fun nativeArraysStayJsonAndOrdinaryUrisAreNotAutomaticAttachments() = Fixture().use { server ->
        val client = client(server)
        try {
            val editable = android.text.Editable.Factory.getInstance().newEditable("Native text")
            assertTrue(send { client.send(mapOf("numbers" to intArrayOf(0, 2), "bytes" to byteArrayOf(0, -1), "strings" to arrayOf("a", "b"), "text" to editable), callback = it) }.isSuccess)
            val report = server.submissions.single()
            assertEquals("data", report.getString("kind")); assertEquals(-1, report.getJSONObject("data").getJSONArray("bytes").getInt(1))
            assertEquals("b", report.getJSONObject("data").getJSONArray("strings").getString(1))
            assertEquals("Native text", report.getJSONObject("data").getString("text"))
            assertTrue(send { client.send(android.net.Uri.parse("content://not-an-attachment/example"), callback = it) }.isSuccess)
            assertEquals("diagnostic", server.submissions[1].getString("kind")); assertEquals(0, server.uploadTickets.get())
        } finally { client.destroy() }
    }

    @Test fun explicitMultipartPreservesPartsAndReadsFileUrisWithoutDeletingInputs() = withHost { host, _, _ -> Fixture().use { server ->
        val client = client(server)
        val file = java.io.File.createTempFile("relay-", ".bin", application.cacheDir)
        val bytes = byteArrayOf(0, -1, 1, 13, 10, 42); file.writeBytes(bytes)
        val data = RelayFormData().append("tag", "one").append("tag", "two")
            .append("bytes", bytes, "sample.bin").append("file", file)
            .append("uri", android.net.Uri.fromFile(file), "uri.bin")
        bytes[0] = 99
        try {
            assertTrue(send { client.send(data, host.get(), callback = it) }.isSuccess)
            val metadata = server.submissions.single(); assertEquals("data", metadata.getString("kind")); assertFalse(metadata.has("data"))
            assertTrue(metadata.has("screenshot")); assertTrue(metadata.has("uploadId")); assertEquals(1, server.uploadTickets.get())
            val body = String(server.multipartBodies.single(), Charsets.ISO_8859_1)
            assertEquals(2, Regex("name=\"tag\"").findAll(body).count())
            assertTrue(body.contains("\r\n\r\none\r\n")); assertTrue(body.contains("\r\n\r\ntwo\r\n"))
            assertTrue(body.contains(String(byteArrayOf(0, -1, 1, 13, 10, 42), Charsets.ISO_8859_1)))
            assertTrue(file.exists()); assertArrayEquals(byteArrayOf(0, -1, 1, 13, 10, 42), file.readBytes())
        } finally { client.destroy(); file.delete() }
    } }

    @Test fun collectedPreviewPrecedesEveryRequestEvenWhenScreenshotUploadFails() = withHost { host, _, _ -> Fixture().use { server ->
        val client = client(server); server.failUpload = true
        val preview = AtomicReference<String>(); val callbackThread = AtomicReference<Looper>()
        val pngCopy = AtomicReference<ByteArray>(); val pngSignature = AtomicReference<ByteArray>()
        val decodedSize = AtomicReference<Pair<Int, Int>>()
        val calls = AtomicInteger(); val requestsAtCollection = AtomicInteger(-1)
        try {
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            val options = RelaySendOptions(onCollected = { value, png ->
                preview.set(value); callbackThread.set(Looper.myLooper()); calls.incrementAndGet()
                pngCopy.set(png)
                if (png != null) {
                    pngSignature.set(png.copyOfRange(0, minOf(8, png.size)))
                    val bitmap = BitmapFactory.decodeByteArray(png, 0, png.size)
                    if (bitmap != null) try { decodedSize.set(bitmap.width to bitmap.height) } finally { bitmap.recycle() }
                    png.fill(0)
                }
                requestsAtCollection.set(server.requests.size)
            })
            val error = send { client.send(mapOf("count" to 42, "enabled" to false), host.get(), options, it) }.exceptionOrNull() as RelaySendException
            assertEquals("delivery", error.code); assertEquals(1, calls.get())
            assertEquals(Looper.getMainLooper(), callbackThread.get()); assertEquals(0, requestsAtCollection.get())
            val json = JSONObject(requireNotNull(preview.get()))
            assertEquals(1, json.length())
            val submission = json.getJSONObject("submission")
            assertEquals(2, submission.getInt("schemaVersion")); assertEquals(error.submissionId, submission.getString("submissionId"))
            assertEquals(42, submission.getJSONObject("data").getInt("count")); assertFalse(submission.getJSONObject("data").getBoolean("enabled"))
            val screenshot = submission.getJSONObject("screenshot")
            assertEquals(4, screenshot.length())
            assertEquals("image/png", screenshot.getString("mimeType")); assertTrue(screenshot.getInt("byteSize") > 8)
            val signature = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10)
            val observedPng = requireNotNull(pngCopy.get())
            assertArrayEquals(signature, pngSignature.get()); assertEquals(screenshot.getInt("byteSize"), observedPng.size)
            assertEquals(screenshot.getInt("width") to screenshot.getInt("height"), decodedSize.get())
            assertTrue("The observer mutates only its detached PNG copy", observedPng.all { it == 0.toByte() })
            assertFalse(screenshot.has("data")); assertFalse(submission.has("uploadId")); assertFalse(json.has("formData"))
            assertFalse(preview.get().contains("pk_test"))
            assertEquals(1, server.uploadTickets.get()); assertNotNull(server.png.get()); assertTrue(server.submissions.isEmpty())
            assertArrayEquals("Observer mutation must leave the actual upload PNG intact", signature, requireNotNull(server.png.get()).copyOfRange(0, 8))
        } finally { client.destroy() }
    } }

    @Test fun collectedMultipartPreviewPreservesOrderAndOnlyExposesActualFileDescriptors() = Fixture().use { server ->
        val client = client(server)
        val file = java.io.File.createTempFile("relay-preview-", ".bin", application.cacheDir)
        val original = "secret".toByteArray(Charsets.UTF_8); file.writeBytes(original)
        val reportedFile = object : java.io.File(file.path) { override fun length(): Long = 1 }
        val data = RelayFormData().append("tag", "one").append("tag", "two")
            .append("bytes", original, "nested/bytes.bin", "application/x-relay-test")
            .append("file", reportedFile)
            .append("uri", android.net.Uri.fromFile(file), "nested\\uri.bin")
        val preview = AtomicReference<String>(); val calls = AtomicInteger(); val requestsAtCollection = AtomicInteger(-1)
        val pngCopy = AtomicReference<ByteArray>()
        val callbackThread = AtomicReference<Looper>()
        try {
            val options = RelaySendOptions(screenshotEnabled = false, onCollected = { value, png ->
                preview.set(value); calls.incrementAndGet(); callbackThread.set(Looper.myLooper()); requestsAtCollection.set(server.requests.size)
                pngCopy.set(png)
            })
            assertTrue(send { client.send(data, options = options, callback = it) }.isSuccess)
            assertEquals(1, calls.get()); assertEquals(0, requestsAtCollection.get()); assertEquals(Looper.getMainLooper(), callbackThread.get())
            assertNull("Screenshot-disabled previews must not expose PNG bytes", pngCopy.get())
            val text = requireNotNull(preview.get()); val json = JSONObject(text)
            val submission = json.getJSONObject("submission")
            assertEquals("data", submission.getString("kind")); assertFalse(submission.has("data")); assertFalse(submission.has("screenshot"))
            val parts = json.getJSONArray("formData")
            assertEquals(listOf("tag", "tag", "bytes", "file", "uri"), (0 until parts.length()).map { parts.getJSONObject(it).getString("name") })
            assertEquals("one", parts.getJSONObject(0).getString("value")); assertEquals("two", parts.getJSONObject(1).getString("value"))
            val expectedNames = listOf("nested/bytes.bin", file.name, "nested\\uri.bin")
            for (index in 2 until parts.length()) {
                val part = parts.getJSONObject(index); val descriptor = part.getJSONObject("file")
                assertEquals(2, part.length()); assertEquals(3, descriptor.length())
                assertEquals(expectedNames[index - 2], descriptor.getString("name"))
                assertEquals(if (index == 2) "application/x-relay-test" else "application/octet-stream", descriptor.getString("mimeType"))
                assertEquals("Preview sizes must use prepared bytes rather than File.length()", 6, descriptor.getInt("byteSize"))
            }
            assertFalse(text.contains("secret")); assertFalse(text.contains("pk_test"))
            assertFalse(text.contains(file.absolutePath)); assertFalse(text.contains(application.cacheDir.absolutePath))
            assertFalse(text.contains("file://")); assertFalse(text.contains("content://"))
            assertEquals(listOf("POST"), server.requests.map { it.first })
            assertTrue(file.exists()); assertArrayEquals(original, file.readBytes())
        } finally { client.destroy(); file.delete() }
    }

    @Test fun collectedObserverExceptionsDoNotFailDeliveryOrRetireTheClient() = Fixture().use { server ->
        val client = client(server); val calls = AtomicInteger(); val callbackThread = AtomicReference<Looper>()
        try {
            val options = RelaySendOptions(screenshotEnabled = false, onCollected = { _, _ ->
                calls.incrementAndGet(); callbackThread.set(Looper.myLooper()); throw IllegalStateException("Synthetic observer failure")
            })
            assertTrue(send { client.send("observed", options = options, callback = it) }.isSuccess)
            assertEquals(1, calls.get()); assertEquals(Looper.getMainLooper(), callbackThread.get())
            assertTrue(send { client.send("still usable", callback = it) }.isSuccess)
            assertEquals(2, server.submissions.size); assertEquals(1, calls.get())
        } finally { client.destroy() }
    }

    @Test fun collectedObserverCanCancelTheOperationAfterPngPreparationBeforeAnyRequest() = withHost { host, _, _ -> Fixture().use { server ->
        val client = client(server)
        val file = java.io.File.createTempFile("relay-preview-cancel-", ".bin", application.cacheDir)
        val original = byteArrayOf(0, 1, 2, 3, 4, 5); file.writeBytes(original)
        val done = CountDownLatch(1); val result = AtomicReference<Result<RelayReceipt>>()
        val preview = AtomicReference<String>(); val calls = AtomicInteger(); val completions = AtomicInteger()
        lateinit var operation: RelayOperation
        try {
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            main {
                operation = client.send(RelayFormData().append("file", file), host.get(), RelaySendOptions(onCollected = { value, _ ->
                    preview.set(value); calls.incrementAndGet(); operation.cancel()
                })) { value -> result.set(value); completions.incrementAndGet(); done.countDown() }
            }
            await(done); instrumentation.waitForIdleSync()
            assertEquals("cancelled", (result.get().exceptionOrNull() as RelaySendException).code)
            assertTrue(JSONObject(requireNotNull(preview.get())).getJSONObject("submission").has("screenshot"))
            assertEquals(1, calls.get()); assertEquals(1, completions.get()); assertTrue(server.requests.isEmpty())
            assertTrue(file.exists()); assertArrayEquals(original, file.readBytes())
        } finally { client.destroy(); file.delete() }
    } }

    @Test fun collectedObserverCanDestroyTheClientBeforeAnyRequest() = Fixture().use { server ->
        val client = client(server); val calls = AtomicInteger(); val callbackThread = AtomicReference<Looper>()
        try {
            val options = RelaySendOptions(screenshotEnabled = false, onCollected = { _, _ ->
                calls.incrementAndGet(); callbackThread.set(Looper.myLooper()); client.destroy()
            })
            val error = send { client.send("destroy before sending", options = options, callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("cancelled", error.code); assertEquals(1, calls.get()); assertEquals(Looper.getMainLooper(), callbackThread.get())
            assertTrue(server.requests.isEmpty())
            assertEquals("destroyed", (send { client.send("already destroyed", options = options, callback = it) }.exceptionOrNull() as RelaySendException).code)
            assertEquals(1, calls.get()); assertTrue(server.requests.isEmpty())
        } finally { client.destroy() }
    }

    @Test fun explicitLocalUploadLimitsCanIncreaseDefaultsAndAreCheckedBeforeCapture() = withHost { host, _, _ -> Fixture().use { server ->
        val client = client(server)
        val larger = client(server, screenshotEnabled = false, uploadLimits = RelayUploadLimits(10, 4_000_000, 4_000_000))
        val data = RelayFormData().append("file", ByteArray(3_145_729) { 7 }, "larger.bin")
        try {
            val failure = send { client.send(data, host.get(), callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("invalid-data", failure.code); assertTrue(server.requests.isEmpty()); assertEquals(0, server.uploadTickets.get())
            assertTrue(send { larger.send(data, host.get(), RelaySendOptions(submissionId = failure.submissionId), it) }.isSuccess)
            assertFalse(server.submissions.single().has("data")); assertFalse(server.submissions.single().has("screenshot"))
            assertEquals(listOf("POST"), server.requests.map { it.first })
        } finally { client.destroy(); larger.destroy() }
    } }

    @Test fun invalidLocalLimitsAndUnreadableInputsDoNotStartCaptureOrNetworkRequests() = withHost { host, _, _ -> Fixture().use { server ->
        val client = client(server)
        val disabledFiles = client(server, uploadLimits = RelayUploadLimits(0, 0, 0))
        try {
            try { RelayUploadLimits(maxFileBytes = -1); fail("Invalid local limits were accepted") } catch (_: IllegalArgumentException) { }
            val data = RelayFormData().append("file", byteArrayOf(), "empty.bin")
            assertEquals("invalid-data", (send { disabledFiles.send(data, host.get(), callback = it) }.exceptionOrNull() as RelaySendException).code)
            val malformed = RelayFormData().append("file", android.net.Uri.parse("content://malformed/\uD800"), "valid.bin")
            assertEquals("invalid-data", (send { client.send(malformed, callback = it) }.exceptionOrNull() as RelaySendException).code)
            val missing = java.io.File(application.cacheDir, "missing-${java.util.UUID.randomUUID()}")
            assertEquals("invalid-data", (send { client.send(RelayFormData().append("file", missing), host.get(), callback = it) }.exceptionOrNull() as RelaySendException).code)
            assertTrue(server.requests.isEmpty()); assertTrue(server.submissions.isEmpty()); assertEquals(0, server.uploadTickets.get()); assertNull(server.png.get())
        } finally { client.destroy(); disabledFiles.destroy() }
    } }

    @Test fun multipartCancellationSettlesOnceAndLeavesCallerBytesUsableForRetry() = Fixture().use { server ->
        val client = client(server); val gate = CountDownLatch(1); server.postGate = gate
        val data = RelayFormData().append("file", byteArrayOf(0, -1, 42), "retry.bin")
        val done = CountDownLatch(1); val calls = AtomicInteger()
        try {
            val operation = client.send(data) { assertEquals("cancelled", (it.exceptionOrNull() as RelaySendException).code); calls.incrementAndGet(); done.countDown() }
            await(server.posted); operation.cancel(); await(done); gate.countDown(); server.postGate = null
            assertTrue(send { client.send(data, callback = it) }.isSuccess)
            assertEquals(1, calls.get()); assertTrue(String(server.multipartBodies.last(), Charsets.ISO_8859_1).contains(String(byteArrayOf(0, -1, 42), Charsets.ISO_8859_1)))
        } finally { gate.countDown(); client.destroy() }
    }

    @Test fun cancellingBlockedUriOpensSignalsProvidersAndReleasesEveryDeliveryWorker() = Fixture().use { server ->
        val provider = BlockingAttachmentProvider.reset(4)
        val client = client(server)
        val done = CountDownLatch(4); val calls = AtomicInteger()
        val errors = CopyOnWriteArrayList<String>()
        val operations = mutableListOf<RelayOperation>()
        try {
            repeat(4) { index ->
                val uri = android.net.Uri.parse("content://${application.packageName}.blocking-attachment/$index")
                val data = RelayFormData().append("file", uri, "blocked-$index.bin")
                operations.add(client.send(data) { result ->
                    assertMain(); calls.incrementAndGet()
                    errors.add((result.exceptionOrNull() as? RelaySendException)?.code ?: "unexpected-result")
                    done.countDown()
                })
            }
            await(provider.opened)
            assertEquals("All delivery workers must be blocked opening attachments", 4, provider.opens.get())
            operations.forEach { it.cancel() }
            await(done)
            assertTrue("Every blocked provider open must receive cancellation", provider.cancelled.await(3, TimeUnit.SECONDS))
            assertTrue("Cancelled provider opens must finish promptly", provider.finished.await(3, TimeUnit.SECONDS))
            assertEquals(listOf("cancelled", "cancelled", "cancelled", "cancelled"), errors.sorted())
            assertEquals(4, provider.cancellationSignals.get()); assertEquals(0, provider.fallbacks.get())
            assertTrue("Cancelled URI opens must release workers for following sends", send { client.send("after URI cancellation", callback = it) }.isSuccess)
            instrumentation.waitForIdleSync()
            assertEquals(4, calls.get()); assertEquals(0, provider.deletes.get())
            assertEquals("after URI cancellation", server.submissions.single().getString("data"))
        } finally {
            operations.forEach { it.cancel() }
            provider.release(); client.destroy()
        }
    }

    @Test fun contextAndInvocationTimeAreCapturedBeforeCustomDiagnosticAccessorsRun() = Fixture().use { server ->
        val client = client(server, mapOf("identity" to "original"))
        val accessedAt = AtomicLong()
        val error = object : IllegalStateException() {
            override val message: String get() {
                accessedAt.compareAndSet(0, System.currentTimeMillis())
                client.setContext(mapOf("identity" to "changed"))
                SystemClock.sleep(25)
                return "Synthetic diagnostic"
            }
        }
        try {
            assertTrue(send { client.send(error, callback = it) }.isSuccess)
            assertEquals("original", server.submissions.single().getJSONObject("context").getString("identity"))
            val parser = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
            assertTrue(parser.parse(server.submissions.single().getString("invokedAt"))!!.time <= accessedAt.get())
            assertTrue(send { client.send(true, callback = it) }.isSuccess)
            assertEquals("changed", server.submissions[1].getJSONObject("context").getString("identity"))
        } finally { client.destroy() }
    }

    @Test fun fixedClientDestinationsPostDirectlyWithoutAnyConfigurationGet() = Fixture().use { server ->
        val first = client(server, relayId = "first")
        val second = client(server, relayId = "second")
        try {
            assertTrue(send { first.send("first", callback = it) }.isSuccess)
            assertTrue(send { first.send("again", callback = it) }.isSuccess)
            assertTrue(send { second.send(null, callback = it) }.isSuccess)
            assertEquals(listOf("first", "first", "second"), server.requests.map { it.second.substringAfterLast('/') })
            assertEquals(listOf("POST", "POST", "POST"), server.requests.map { it.first })
            assertTrue(server.submissions.last().isNull("data"))
        } finally { first.destroy(); second.destroy() }
    }

    @Test fun replayFreezesBeforeDiagnosticAccessAndSuppressesPngUntilReceiptAcceptance() = withHost { host, _, _ -> Fixture().use { server ->
        val provider = FakeReplayProvider()
        val client = client(server, replay = provider)
        val gate = CountDownLatch(1); server.postGate = gate
        val done = CountDownLatch(1); val result = AtomicReference<Result<RelayReceipt>>()
        val freezesDuringDiagnosticAccess = AtomicInteger(-1)
        val diagnostic = object : IllegalStateException() {
            override val message: String get() {
                freezesDuringDiagnosticAccess.set(provider.freezes.size)
                return "Synthetic diagnostic"
            }
        }
        try {
            client.send(diagnostic, host.get()) { assertMain(); result.set(it); done.countDown() }
            await(server.posted)
            assertEquals(1, freezesDuringDiagnosticAccess.get()); assertEquals(1, provider.freezes.size)
            assertSame(host.get(), provider.freezes.single().activity)
            assertTrue(provider.accepted.isEmpty()); assertTrue(provider.cancelled.isEmpty())
            assertEquals(0, server.uploadTickets.get()); assertNull(server.png.get())
            assertFalse(server.submissions.single().has("screenshot"))
            gate.countDown(); await(done)
            assertTrue(result.get().isSuccess)
            assertSame(provider.freezes.single().lease, provider.accepted.single())
            assertEquals(listOf("POST"), server.requests.map { it.first })
        } finally { gate.countDown(); client.destroy() }
    } }

    @Test fun failedReplayLeaseSurvivesContextChangesAndExplicitRetryUsesItsOriginalId() = Fixture().use { server ->
        val provider = FakeReplayProvider()
        val originalContext = mapOf<String, Any?>("identity" to "original")
        val client = client(server, context = originalContext, replay = provider); server.failFirst = true
        try {
            val first = send { client.send("same data", callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("delivery", first.code); assertTrue(provider.accepted.isEmpty()); assertTrue(provider.cancelled.isEmpty())
            assertFalse(provider.freezes.single().retry)
            client.setContext(mapOf("identity" to "changed")); client.clearContext()
            assertEquals(0, provider.detaches.get()); assertTrue(provider.cancelled.isEmpty()); assertEquals(1, provider.freezes.size)
            val receipt = send { client.send("same data", options = RelaySendOptions(submissionId = first.submissionId, context = originalContext), callback = it) }.getOrThrow()
            assertEquals(first.submissionId, receipt.submissionId)
            assertEquals(listOf(first.submissionId, first.submissionId), provider.freezes.map { it.id })
            assertTrue(provider.freezes.last().retry)
            assertSame(provider.freezes.first().lease, provider.freezes.last().lease)
            assertSame(provider.freezes.first().lease, provider.accepted.single()); assertTrue(provider.cancelled.isEmpty())
        } finally { client.destroy() }
    }

    @Test fun invalidReceiptCannotAcceptOrCancelRetainedReplay() = Fixture().use { server ->
        val provider = FakeReplayProvider(); val client = client(server, replay = provider)
        server.receiptOverride = "{}"
        try {
            val error = send { client.send("retain until valid acceptance", callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("delivery", error.code); assertTrue(provider.accepted.isEmpty()); assertTrue(provider.cancelled.isEmpty())
            server.receiptOverride = null
            assertTrue(send { client.send("retain until valid acceptance", options = RelaySendOptions(submissionId = error.submissionId), callback = it) }.isSuccess)
            assertEquals(1, provider.accepted.size); assertTrue(provider.cancelled.isEmpty())
        } finally { client.destroy() }
    }

    @Test fun operationCancellationAndDestroyCancelReplayLeasesAndDetachOnlyOnce() = Fixture().use { server ->
        val provider = FakeReplayProvider(); val client = client(server, replay = provider)
        val gate = CountDownLatch(1); server.postGate = gate
        val done = CountDownLatch(2); val calls = AtomicInteger()
        val errors = CopyOnWriteArrayList<String>()
        try {
            val first = client.send("cancel this") { assertMain(); errors.add((it.exceptionOrNull() as RelaySendException).code); calls.incrementAndGet(); done.countDown() }
            client.send("destroy this") { assertMain(); errors.add((it.exceptionOrNull() as RelaySendException).code); calls.incrementAndGet(); done.countDown() }
            assertEquals(2, provider.freezes.size)
            first.cancel(); client.destroy(); await(done); instrumentation.waitForIdleSync()
            assertEquals(listOf("cancelled", "cancelled"), errors.sorted()); assertEquals(2, calls.get())
            assertEquals(provider.freezes.map { it.lease }.toSet(), provider.cancelled.toSet())
            assertTrue(provider.accepted.isEmpty()); assertEquals(1, provider.detaches.get())
            client.destroy(); instrumentation.waitForIdleSync(); assertEquals(1, provider.detaches.get())
        } finally { gate.countDown(); client.destroy() }
    }

    @Test fun localReplayCaptureRestrictionControlsBothDestinationAndEveryFreeze() = Fixture().use { server ->
        val provider = FakeReplayProvider()
        val disabled = client(server, screenshotEnabled = false, replay = provider)
        val enabled = client(server, replay = provider)
        try {
            assertEquals(listOf(false, true), provider.destinations.map { it.captureEnabled })
            assertTrue(send { disabled.send("client disabled", options = RelaySendOptions(screenshotEnabled = true), callback = it) }.isSuccess)
            assertTrue(send { enabled.send("send disabled", options = RelaySendOptions(screenshotEnabled = false), callback = it) }.isSuccess)
            assertEquals(listOf(false, false), provider.freezes.map { it.captureEnabled })
            assertEquals(2, provider.accepted.size); assertEquals(0, server.uploadTickets.get())
            assertTrue(server.submissions.none { it.has("screenshot") })
        } finally { disabled.destroy(); enabled.destroy() }
    }

    @Test fun fourActiveSendsAreBoundedAndCancellationReleasesCapacity() = Fixture().use { server ->
        val gate = CountDownLatch(1); server.postGate = gate
        val client = client(server); val completed = CountDownLatch(4)
        val errors = CopyOnWriteArrayList<String>()
        try {
            val operations = (1..4).map { index -> client.send(index) { result ->
                assertMain(); errors.add((result.exceptionOrNull() as RelaySendException).code); completed.countDown()
            } }
            val fifth = send { client.send(5, callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("busy", fifth.code)
            operations.forEach { it.cancel(); it.cancel() }; await(completed)
            assertEquals(listOf("cancelled", "cancelled", "cancelled", "cancelled"), errors.sorted())
            gate.countDown(); server.postGate = null
            assertTrue(send { client.send(true, callback = it) }.isSuccess)
        } finally { gate.countDown(); client.destroy() }
    }

    @Test fun cancellationDuringDeliverySettlesOnceAndIgnoresLateAcceptance() = Fixture().use { server ->
        val gate = CountDownLatch(1); server.postGate = gate
        val client = client(server); val done = CountDownLatch(1); val calls = AtomicInteger()
        try {
            val operation = client.send(mapOf("sample" to true)) {
                assertMain(); assertEquals("cancelled", (it.exceptionOrNull() as RelaySendException).code); calls.incrementAndGet(); done.countDown()
            }
            await(server.posted); operation.cancel(); await(done); gate.countDown(); server.postGate = null
            assertTrue(send { client.send("next", callback = it) }.isSuccess)
            instrumentation.waitForIdleSync(); assertEquals(1, calls.get())
        } finally { gate.countDown(); client.destroy() }
    }

    @Test fun deliverySurvivesRotationAndBackgrounding() = withHost { host, scenario, _ -> Fixture().use { server ->
        val gate = CountDownLatch(1); server.postGate = gate
        val client = client(server); val done = CountDownLatch(1); val result = AtomicReference<Result<RelayReceipt>>()
        try {
            client.send("keep sending", host.get(), RelaySendOptions(screenshotEnabled = false)) { result.set(it); assertMain(); done.countDown() }
            await(server.posted); scenario.recreate(); scenario.onActivity { host.set(it) }; scenario.moveToState(Lifecycle.State.STARTED)
            gate.countDown(); await(done); assertTrue(result.get().isSuccess)
        } finally { gate.countDown(); client.destroy() }
    } }

    @Test fun foregroundScreenshotContainsTheAppWithoutPresentingUiOrPausingItsHost() = withHost { host, _, pauses -> Fixture().use { server ->
        val client = client(server)
        try {
            main { host.get().setContentView(FrameLayout(host.get()).apply { setBackgroundColor(Color.RED) }) }
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            assertTrue(send { client.send(mapOf("feedback" to "Synthetic"), host.get(), callback = it) }.isSuccess)
            val bytes = requireNotNull(server.png.get())
            assertArrayEquals(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10), bytes.copyOfRange(0, 8))
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            val pixel = bitmap.getPixel(bitmap.width / 2, bitmap.height / 2)
            assertTrue(Color.red(pixel) > 200 && Color.green(pixel) < 30 && Color.blue(pixel) < 30)
            assertTrue(maxOf(bitmap.width, bitmap.height) <= 1600); bitmap.recycle()
            assertEquals(0, pauses.get()); main { assertTrue(host.get().hasWindowFocus()) }
            assertTrue(server.submissions.single().has("screenshot"))
        } finally { client.destroy() }
    } }

    @Test fun secureMissingAndPausedHostsSendWithoutScreenshots() = withHost { host, scenario, _ -> Fixture().use { server ->
        val client = client(server)
        try {
            main { host.get().window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) }
            assertTrue(send { client.send("secure", host.get(), callback = it) }.isSuccess)
            main { host.get().window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
            assertTrue(send { client.send("no activity", callback = it) }.isSuccess)
            scenario.moveToState(Lifecycle.State.STARTED)
            assertTrue(send { client.send("paused", host.get(), callback = it) }.isSuccess)
            assertTrue(server.submissions.none { it.has("screenshot") }); assertNull(server.png.get())
        } finally { client.destroy() }
    } }

    @Test fun lateSecureFlagAndCancellationSuppressNativeCaptureResults() = withHost { host, _, _ ->
        val support = RelayNativeSupport(); val image = AtomicReference<RelayScreenshot>(); val done = CountDownLatch(1)
        try {
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            main {
                support.capture(host.get()) { image.set(it); done.countDown() }
                host.get().window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
            await(done); assertNull(image.get())
            main { host.get().window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
            val expired = CountDownLatch(1)
            main { support.capture(host.get(), maxWaitMillis = 0) { assertNull(it); expired.countDown() } }
            await(expired)
            val calls = AtomicInteger()
            main { support.capture(host.get()) { it?.clear(); calls.incrementAndGet() }.cancel() }
            val next = CountDownLatch(1)
            main { support.capture(host.get()) { it?.clear(); next.countDown() } }
            await(next); assertEquals(0, calls.get())
        } finally { support.destroy() }
    }

    @Test fun cancelledPixelCopyRetainsItsResourceSlotUntilTheBitmapIsReleased() = withHost { host, _, _ ->
        assumeTrue(android.os.Build.VERSION.SDK_INT >= 26)
        val support = RelayNativeSupport(); val cancelledCallback = AtomicInteger(); val fallbacks = AtomicInteger()
        try {
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            main {
                support.capture(host.get()) { it?.clear(); cancelledCallback.incrementAndGet() }.cancel()
                // PixelCopy's callback cannot run while this main-thread turn is still running.
                repeat(20) { support.capture(host.get()) { image -> assertNull(image); fallbacks.incrementAndGet() } }
                assertEquals("Replacement captures must not allocate overlapping bitmaps", 20, fallbacks.get())
            }
            val deadline = SystemClock.uptimeMillis() + 12_000
            val image = AtomicReference<RelayScreenshot>()
            while (image.get() == null && SystemClock.uptimeMillis() < deadline) {
                val next = CountDownLatch(1)
                main { support.capture(host.get()) { image.set(it); next.countDown() } }; await(next)
                if (image.get() == null) SystemClock.sleep(40)
            }
            assertNotNull("The completed PixelCopy must release its slot", image.get()); image.get().clear()
            assertEquals(0, cancelledCallback.get())
        } finally { support.destroy() }
    }

    @Test fun failedDeliveryRequiresAnExplicitRetryWithTheSameSubmissionId() = Fixture().use { server ->
        val client = client(server); server.failFirst = true
        try {
            val first = send { client.send(mapOf("count" to 0), callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("delivery", first.code); assertFalse(first.message!!.contains("private"))
            assertEquals(1, server.submissions.size)
            val receipt = send { client.send(mapOf("count" to 0), options = RelaySendOptions(submissionId = first.submissionId), callback = it) }.getOrThrow()
            assertEquals(first.submissionId, receipt.submissionId)
            assertEquals(server.submissions[0].getString("submissionId"), server.submissions[1].getString("submissionId"))
        } finally { client.destroy() }
    }

    @Test fun uploadFailureDoesNotRetryWithoutTheSelectedImage() = withHost { host, _, _ -> Fixture().use { server ->
        val client = client(server); server.failUpload = true
        try {
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            val error = send { client.send("with image", host.get(), callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("delivery", error.code); assertNotNull(server.png.get()); assertTrue(server.submissions.isEmpty())
        } finally { client.destroy() }
    } }

    @Test fun localAndPerSendCaptureRestrictionsBothWin() = withHost { host, _, _ -> Fixture().use { server ->
        val client = client(server)
        val disabled = client(server, screenshotEnabled = false)
        try {
            assertTrue(send { client.send("one-send restriction", host.get(), RelaySendOptions(screenshotEnabled = false), it) }.isSuccess)
            assertTrue(send { disabled.send("client restriction", host.get(), RelaySendOptions(screenshotEnabled = true), it) }.isSuccess)
            assertTrue(server.submissions.none { it.has("screenshot") }); assertNull(server.png.get())
            assertEquals(listOf("POST", "POST"), server.requests.map { it.first })
        } finally { client.destroy(); disabled.destroy() }
    } }

    @Test fun invalidDataOptionsAndEnvelopeLimitsMakeNoNetworkRequest() = Fixture().use { server ->
        val client = client(server)
        val collected = AtomicInteger()
        try {
            var deep: Any? = true; repeat(33) { deep = listOf(deep) }
            for (value in listOf("x".repeat(64 * 1024), deep, List(10_000) { 0 })) {
                assertEquals("invalid-data", (send { client.send(value, options = RelaySendOptions(onCollected = { _, _ -> collected.incrementAndGet() }), callback = it) }.exceptionOrNull() as RelaySendException).code)
            }
            assertEquals("invalid-options", (send { client.send(true, options = RelaySendOptions(submissionId = "bad", onCollected = { _, _ -> collected.incrementAndGet() }), callback = it) }.exceptionOrNull() as RelaySendException).code)
            for (id in listOf(".", "..")) {
                try { this.client(server, relayId = id); fail("Invalid relay IDs must fail during initialization") }
                catch (_: IllegalArgumentException) { }
            }
            val context = mapOf("a" to "x".repeat(65_526))
            assertEquals("invalid-data", (send { client.send("x".repeat(65_534), options = RelaySendOptions(context = context, onCollected = { _, _ -> collected.incrementAndGet() }), callback = it) }.exceptionOrNull() as RelaySendException).code)
            assertEquals("Invalid data, options, or final envelope size must not reach the observer", 0, collected.get())
            assertTrue(server.requests.isEmpty()); assertTrue(server.submissions.isEmpty())
        } finally { client.destroy() }
    }

    @Test fun destroyCancelsPendingSendsAndRejectsFutureInputsWithoutTraversingThem() = Fixture().use { server ->
        val gate = CountDownLatch(1); server.postGate = gate
        val client = client(server); val done = CountDownLatch(1)
        client.send(true) { assertEquals("cancelled", (it.exceptionOrNull() as RelaySendException).code); done.countDown() }
        client.destroy(); await(done); gate.countDown()
        val traversed = AtomicInteger()
        val input = object : Iterable<Int> { override fun iterator(): Iterator<Int> { traversed.incrementAndGet(); return listOf(1).iterator() } }
        assertEquals("destroyed", (send { client.send(input, callback = it) }.exceptionOrNull() as RelaySendException).code)
        assertEquals(0, traversed.get())
        try { client.setContext(mapOf("private" to true)); fail("Destroyed clients must not retain context") } catch (_: IllegalStateException) { }
    }

    private fun assertMain() = assertEquals(Looper.getMainLooper(), Looper.myLooper())
    private fun main(action: () -> Unit) = instrumentation.runOnMainSync(action)
    private fun await(latch: CountDownLatch) = assertTrue("Relay operation did not settle", latch.await(12, TimeUnit.SECONDS))
    private fun send(block: ((Result<RelayReceipt>) -> Unit) -> RelayOperation): Result<RelayReceipt> {
        val done = CountDownLatch(1); val result = AtomicReference<Result<RelayReceipt>>()
        block { assertMain(); result.set(it); done.countDown() }; await(done); return result.get()
    }
    private fun withHost(body: (AtomicReference<MainActivity>, ActivityScenario<MainActivity>, AtomicInteger) -> Unit) {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val host = AtomicReference<MainActivity>(); scenario.onActivity { host.set(it) }
            instrumentation.waitForIdleSync()
            val deadline = SystemClock.uptimeMillis() + 12_000
            while (true) {
                var focused = false; main { focused = host.get().hasWindowFocus() }
                if (focused) break
                assertTrue("Host did not gain window focus", SystemClock.uptimeMillis() < deadline); SystemClock.sleep(40)
            }
            val pauses = AtomicInteger()
            val observer = object : Application.ActivityLifecycleCallbacks {
                override fun onActivityPaused(activity: android.app.Activity) { if (activity is MainActivity) pauses.incrementAndGet() }
                override fun onActivityCreated(activity: android.app.Activity, state: android.os.Bundle?) = Unit
                override fun onActivityStarted(activity: android.app.Activity) = Unit
                override fun onActivityResumed(activity: android.app.Activity) = Unit
                override fun onActivityStopped(activity: android.app.Activity) = Unit
                override fun onActivitySaveInstanceState(activity: android.app.Activity, state: android.os.Bundle) = Unit
                override fun onActivityDestroyed(activity: android.app.Activity) = Unit
            }
            application.registerActivityLifecycleCallbacks(observer)
            try { body(host, scenario, pauses) } finally { application.unregisterActivityLifecycleCallbacks(observer) }
        }
    }

    private class FakeReplayProvider : RelayReplayProvider {
        data class Freeze(val id: String, val activity: android.app.Activity?, val captureEnabled: Boolean, val retry: Boolean, val lease: RelayReplayLease)
        private class Lease : RelayReplayLease
        val destinations = CopyOnWriteArrayList<RelayReplayDestination>()
        val freezes = CopyOnWriteArrayList<Freeze>()
        val accepted = CopyOnWriteArrayList<RelayReplayLease>()
        val cancelled = CopyOnWriteArrayList<RelayReplayLease>()
        val detaches = AtomicInteger()

        override fun attach(destination: RelayReplayDestination): RelayReplayAttachment {
            destinations.add(destination)
            val leases = mutableMapOf<String, RelayReplayLease>()
            return object : RelayReplayAttachment {
                override fun freeze(submissionId: String, activity: android.app.Activity?, captureEnabled: Boolean, isRetry: Boolean): RelayReplayLease {
                    val lease = synchronized(leases) { leases.getOrPut(submissionId) { Lease() } }
                    freezes.add(Freeze(submissionId, activity, captureEnabled, isRetry, lease))
                    return lease
                }
                override fun accepted(lease: RelayReplayLease) { this@FakeReplayProvider.accepted.add(lease) }
                override fun cancel(lease: RelayReplayLease) { this@FakeReplayProvider.cancelled.add(lease) }
                override fun detach() { detaches.incrementAndGet() }
            }
        }
    }

    private class Fixture : AutoCloseable {
        private val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        private val worker = Executors.newCachedThreadPool { task -> Thread(task, "RelayFixture").apply { isDaemon = true } }
        private val sockets = Collections.synchronizedList(mutableListOf<Socket>())
        val base = "http://127.0.0.1:${server.localPort}"
        val submissions = CopyOnWriteArrayList<JSONObject>()
        val requests = CopyOnWriteArrayList<Pair<String, String>>()
        val png = AtomicReference<ByteArray>()
        val multipartBodies = CopyOnWriteArrayList<ByteArray>()
        val uploadTickets = AtomicInteger()
        val posted = CountDownLatch(1)
        @Volatile var postGate: CountDownLatch? = null
        @Volatile var failFirst = false
        @Volatile var failUpload = false
        @Volatile var receiptOverride: String? = null
        private val attempts = AtomicInteger()
        init { thread(isDaemon = true, name = "RelayFixture.accept") {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                sockets.add(socket)
                worker.execute { try { handle(socket) } catch (_: Exception) { } finally { socket.close(); sockets.remove(socket) } }
            }
        } }
        private fun handle(socket: Socket) {
            socket.soTimeout = 10_000
            val input = socket.getInputStream(); val request = line(input).split(' ')
            val headers = mutableMapOf<String, String>()
            while (true) { val value = line(input); if (value.isEmpty()) break; headers[value.substringBefore(':').lowercase()] = value.substringAfter(':').trim() }
            val bytes = ByteArray(headers["content-length"]?.toInt() ?: 0); DataInputStream(input).readFully(bytes)
            val path = URI(request[1]).path
            requests.add(request[0] to path)
            val json = if (request[0] == "POST" && path != "/storage") {
                if (headers["content-type"]?.startsWith("multipart/form-data;") == true) {
                    multipartBodies.add(bytes)
                    val text = String(bytes, Charsets.UTF_8); val boundary = headers.getValue("content-type").substringAfter("boundary=")
                    val header = text.indexOf("name=\"_relay_metadata\""); check(header >= 0)
                    val start = text.indexOf("\r\n\r\n", header) + 4
                    JSONObject(text.substring(start, text.indexOf("\r\n--$boundary", start)))
                } else JSONObject(String(bytes, Charsets.UTF_8))
            } else null
            fun respond(code: Int, body: String) {
                val result = body.toByteArray(Charsets.UTF_8)
                socket.getOutputStream().write("HTTP/1.1 $code Test\r\nContent-Type: application/json\r\nContent-Length: ${result.size}\r\nConnection: close\r\n\r\n".toByteArray())
                socket.getOutputStream().write(result)
            }
            if (path == "/storage") {
                val signature = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10)
                val start = bytes.indices.firstOrNull { index -> index + signature.size <= bytes.size && signature.indices.all { bytes[index + it] == signature[it] } }
                if (start != null) {
                    val bitmap = BitmapFactory.decodeByteArray(bytes, start, bytes.size - start)
                    if (bitmap != null) { val output = java.io.ByteArrayOutputStream(); bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, output); png.set(output.toByteArray()); bitmap.recycle() }
                }
                respond(if (failUpload) 503 else 204, ""); return
            }
            check(headers["x-relay-key"] == "pk_test")
            if (request[0] != "POST") { respond(405, ""); return }
            if (path.endsWith("/uploads")) {
                uploadTickets.incrementAndGet()
                check(json!!.has("submissionId")); respond(200, """{"uploadId":"upload","url":"$base/storage","fields":{"key":"test-key"},"expiresAt":"2000-01-01T00:00:00Z"}""")
            } else {
                submissions.add(json!!); posted.countDown(); postGate?.await(10, TimeUnit.SECONDS)
                if (failFirst && attempts.incrementAndGet() == 1) respond(503, "private service internals")
                else respond(201, receiptOverride ?: JSONObject().put("receipt", JSONObject().put("id", "accepted").put("submissionId", json.getString("submissionId")).put("receivedAt", "2026-12-01T00:00:00Z")).toString())
            }
        }
        override fun close() {
            postGate?.countDown(); server.close()
            synchronized(sockets) { sockets.forEach { it.close() } }; worker.shutdownNow()
        }
        private fun line(input: InputStream): String = buildString {
            while (true) { val value = input.read(); if (value < 0 || value == 10) break; if (value != 13) append(value.toChar()); check(length < 65_536) }
        }
    }
}
