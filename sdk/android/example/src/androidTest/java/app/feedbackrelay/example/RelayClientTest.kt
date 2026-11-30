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
    private fun client(server: Fixture, context: Map<String, Any?> = emptyMap(), relayId: String = "contact") = RelayClient(application,
        RelayConfiguration("team", relayId, "pk_test", server.base, context = context, readTimeoutMillis = 5_000))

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

    @Test fun explicitMultipartPreservesPartsAndReadsFileUrisWithoutDeletingInputs() = withHost { host, _, _ -> Fixture(screenshot = true).use { server ->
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

    @Test fun backendUploadLimitsCanIncreaseDefaultsAndAreCheckedBeforeCapture() = withHost { host, _, _ -> Fixture(screenshot = true).use { server ->
        val client = client(server)
        val data = RelayFormData().append("file", ByteArray(3_145_729) { 7 }, "larger.bin")
        try {
            val failure = send { client.send(data, host.get(), callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("invalid-data", failure.code); assertEquals(0, server.uploadTickets.get()); assertNull(server.png.get()); assertTrue(server.submissions.isEmpty())
            server.config.set("""{"schemaVersion":2,"enabled":true,"screenshotEnabled":false,"uploadLimits":{"maxFiles":10,"maxFileBytes":4000000,"maxTotalFileBytes":4000000}}""")
            assertTrue(send { client.send(data, host.get(), RelaySendOptions(submissionId = failure.submissionId), it) }.isSuccess)
            assertEquals(2, server.getRelays.size); assertFalse(server.submissions.single().has("data"))
        } finally { client.destroy() }
    } }

    @Test fun invalidUploadSettingsAndUnreadableFilesDoNotStartScreenshotsOrFinalRequests() = withHost { host, _, _ -> Fixture(screenshot = true).use { server ->
        val client = client(server)
        try {
            server.config.set("""{"schemaVersion":2,"enabled":true,"screenshotEnabled":true,"uploadLimits":null}""")
            val data = RelayFormData().append("file", byteArrayOf(1), "one.bin")
            assertEquals("configuration", (send { client.send(data, host.get(), callback = it) }.exceptionOrNull() as RelaySendException).code)
            server.config.set(null)
            val malformed = RelayFormData().append("file", android.net.Uri.parse("content://malformed/\uD800"), "valid.bin")
            assertEquals("invalid-data", (send { client.send(malformed, callback = it) }.exceptionOrNull() as RelaySendException).code)
            assertEquals("Malformed URI paths must fail before configuration or provider lookup", 1, server.getRelays.size)
            val missing = java.io.File(application.cacheDir, "missing-${java.util.UUID.randomUUID()}")
            assertEquals("invalid-data", (send { client.send(RelayFormData().append("file", missing), host.get(), callback = it) }.exceptionOrNull() as RelaySendException).code)
            assertTrue(server.submissions.isEmpty()); assertEquals(0, server.uploadTickets.get()); assertNull(server.png.get())
        } finally { client.destroy() }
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

    @Test fun eachSendLoadsItsOwnFreshSettingsAndDisabledRelaysNeverPost() = Fixture().use { server ->
        val first = client(server, relayId = "first")
        val second = client(server, relayId = "second")
        try {
            assertTrue(send { first.send("first", callback = it) }.isSuccess)
            server.config.set("""{"schemaVersion":2,"enabled":false,"screenshotEnabled":true}""")
            val failure = send { first.send("second", callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("disabled", failure.code)
            server.config.set(null)
            assertTrue(send { second.send(null, callback = it) }.isSuccess)
            assertEquals(listOf("first", "first", "second"), server.getRelays)
            assertEquals(2, server.submissions.size)
            assertTrue(server.submissions[1].isNull("data"))
        } finally { first.destroy(); second.destroy() }
    }

    @Test fun missingOrLegacyConfigurationFailsClosed() = Fixture().use { server ->
        val client = client(server)
        try {
            for (config in listOf("{}", """{"schemaVersion":1,"enabled":true,"screenshotEnabled":true}""", """{"schemaVersion":2,"enabled":true,"screenshotEnabled":"true"}""")) {
                server.config.set(config)
                assertEquals("configuration", (send { client.send("hello", callback = it) }.exceptionOrNull() as RelaySendException).code)
            }
            assertTrue(server.submissions.isEmpty())
        } finally { client.destroy() }
    }

    @Test fun fourActiveSendsAreBoundedAndCancellationReleasesCapacity() = Fixture().use { server ->
        val gate = CountDownLatch(1); server.getGate = gate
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
            gate.countDown(); server.getGate = null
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

    @Test fun foregroundScreenshotContainsTheAppWithoutPresentingUiOrPausingItsHost() = withHost { host, _, pauses -> Fixture(screenshot = true).use { server ->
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

    @Test fun secureMissingAndPausedHostsSendWithoutScreenshots() = withHost { host, scenario, _ -> Fixture(screenshot = true).use { server ->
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

    @Test fun uploadFailureDoesNotRetryWithoutTheSelectedImage() = withHost { host, _, _ -> Fixture(screenshot = true).use { server ->
        val client = client(server); server.failUpload = true
        try {
            instrumentation.waitForIdleSync(); SystemClock.sleep(160)
            val error = send { client.send("with image", host.get(), callback = it) }.exceptionOrNull() as RelaySendException
            assertEquals("delivery", error.code); assertNotNull(server.png.get()); assertTrue(server.submissions.isEmpty())
        } finally { client.destroy() }
    } }

    @Test fun localCaptureRestrictionsAndBackendRestrictionsBothWin() = withHost { host, _, _ -> Fixture(screenshot = true).use { server ->
        val client = client(server)
        try {
            assertTrue(send { client.send("local restriction", host.get(), RelaySendOptions(screenshotEnabled = false), it) }.isSuccess)
            server.config.set("""{"schemaVersion":2,"enabled":true,"screenshotEnabled":false}""")
            assertTrue(send { client.send("backend restriction", host.get(), RelaySendOptions(screenshotEnabled = true), it) }.isSuccess)
            assertTrue(server.submissions.none { it.has("screenshot") }); assertNull(server.png.get())
        } finally { client.destroy() }
    } }

    @Test fun invalidDataOptionsAndEnvelopeLimitsMakeNoNetworkRequest() = Fixture().use { server ->
        val client = client(server)
        try {
            var deep: Any? = true; repeat(33) { deep = listOf(deep) }
            for (value in listOf("x".repeat(64 * 1024), deep, List(10_000) { 0 })) {
                assertEquals("invalid-data", (send { client.send(value, callback = it) }.exceptionOrNull() as RelaySendException).code)
            }
            assertEquals("invalid-options", (send { client.send(true, options = RelaySendOptions(submissionId = "bad"), callback = it) }.exceptionOrNull() as RelaySendException).code)
            for (id in listOf(".", "..")) {
                try { this.client(server, relayId = id); fail("Invalid relay IDs must fail during initialization") }
                catch (_: IllegalArgumentException) { }
            }
            val context = mapOf("a" to "x".repeat(65_526))
            assertEquals("invalid-data", (send { client.send("x".repeat(65_534), options = RelaySendOptions(context = context), callback = it) }.exceptionOrNull() as RelaySendException).code)
            assertTrue(server.getRelays.isEmpty()); assertTrue(server.submissions.isEmpty())
        } finally { client.destroy() }
    }

    @Test fun destroyCancelsPendingSendsAndRejectsFutureInputsWithoutTraversingThem() = Fixture().use { server ->
        val gate = CountDownLatch(1); server.getGate = gate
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

    private class Fixture(private val screenshot: Boolean = false) : AutoCloseable {
        private val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        private val worker = Executors.newCachedThreadPool { task -> Thread(task, "RelayFixture").apply { isDaemon = true } }
        private val sockets = Collections.synchronizedList(mutableListOf<Socket>())
        val base = "http://127.0.0.1:${server.localPort}"
        val config = AtomicReference<String?>()
        val submissions = CopyOnWriteArrayList<JSONObject>()
        val getRelays = CopyOnWriteArrayList<String>()
        val png = AtomicReference<ByteArray>()
        val multipartBodies = CopyOnWriteArrayList<ByteArray>()
        val uploadTickets = AtomicInteger()
        val posted = CountDownLatch(1)
        @Volatile var getGate: CountDownLatch? = null
        @Volatile var postGate: CountDownLatch? = null
        @Volatile var failFirst = false
        @Volatile var failUpload = false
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
            if (request[0] == "GET") {
                getRelays.add(path.substringAfterLast('/')); getGate?.await(10, TimeUnit.SECONDS)
                respond(200, config.get() ?: """{"schemaVersion":2,"enabled":true,"screenshotEnabled":$screenshot}""")
            } else if (path.endsWith("/uploads")) {
                uploadTickets.incrementAndGet()
                check(json!!.has("submissionId")); respond(200, """{"uploadId":"upload","url":"$base/storage","fields":{"key":"test-key"},"expiresAt":"2000-01-01T00:00:00Z"}""")
            } else {
                submissions.add(json!!); posted.countDown(); postGate?.await(10, TimeUnit.SECONDS)
                if (failFirst && attempts.incrementAndGet() == 1) respond(503, "private service internals")
                else respond(201, JSONObject().put("receipt", JSONObject().put("id", "accepted").put("submissionId", json.getString("submissionId")).put("receivedAt", "2026-12-01T00:00:00Z")).toString())
            }
        }
        override fun close() {
            getGate?.countDown(); postGate?.countDown(); server.close()
            synchronized(sockets) { sockets.forEach { it.close() } }; worker.shutdownNow()
        }
        private fun line(input: InputStream): String = buildString {
            while (true) { val value = input.read(); if (value < 0 || value == 10) break; if (value != 13) append(value.toChar()); check(length < 65_536) }
        }
    }
}
