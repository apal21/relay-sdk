package dev.feedback.example

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.lifecycle.Lifecycle
import dev.feedback.sdk.FeedbackClient
import dev.feedback.sdk.FeedbackCompletion
import dev.feedback.sdk.FeedbackConfiguration
import dev.feedback.sdk.FeedbackDeliveryConfiguration
import dev.feedback.sdk.FeedbackOpenOptions
import dev.feedback.sdk.FeedbackReport
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.CopyOnWriteArrayList
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

/** Real-window regressions: a separate SDK Activity used to pause RN's JS timers. */
@RunWith(AndroidJUnit4::class)
class FeedbackDialogTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    @Test fun captureDisablingWhileLoadingCannotBeReversedForTheActiveInvocation() {
        for (type in listOf("form", "event")) for (initiallyEnabled in listOf(true, false)) {
            val started = CountDownLatch(1); val release = CountDownLatch(1)
            val response = AtomicReference("""{"schemaVersion":1,"type":"$type","enabled":true,"screenshotEnabled":true,"shakeEnabled":false}""")
            configurationServer(response, started, release) { base ->
                withHost { host, _, _ ->
                    val reports = CopyOnWriteArrayList<FeedbackReport>(); val submitted = CountDownLatch(1)
                    val invoked = CountDownLatch(1)
                    lateinit var client: FeedbackClient
                    main {
                        client = FeedbackClient(host.get().application, configuration = FeedbackConfiguration(screenshotEnabled = initiallyEnabled), remoteConfiguration = FeedbackDeliveryConfiguration(base, "project", "trigger", "pk_test")) { report, completion ->
                            reports.add(report); completion.success(); submitted.countDown()
                        }
                        client.invoke("attached", host.get()) { assertTrue(it.isSuccess); invoked.countDown() }
                    }
                    try {
                        assertTrue(started.await(3, TimeUnit.SECONDS))
                        main { if (initiallyEnabled) client.setScreenshotEnabled(false); client.setScreenshotEnabled(true) }
                        release.countDown(); assertTrue(invoked.await(5, TimeUnit.SECONDS))
                        if (type == "form") { typeMessage("Text only"); click("Submit") }
                        assertTrue(submitted.await(5, TimeUnit.SECONDS))
                        assertNull("Re-enabling must affect future invocations only", reports.single().screenshot)
                    } finally { main { client.destroy() } }
                }
            }
        }
    }

    @Test fun eventTriggerSubmitsDataWithoutAnActivityAndReturnsAStableRetryId() {
        val started = CountDownLatch(1); val release = CountDownLatch(0)
        val response = AtomicReference("""{"schemaVersion":1,"type":"event","enabled":true,"screenshotEnabled":false,"shakeEnabled":true}""")
        configurationServer(response, started, release) { base ->
            withHost { host, _, pauses ->
                val reports = CopyOnWriteArrayList<FeedbackReport>()
                lateinit var client: FeedbackClient
                main {
                    client = FeedbackClient(host.get().application, remoteConfiguration = FeedbackDeliveryConfiguration(base, "project", "trigger", "pk_test")) { report, completion ->
                        reports.add(report)
                        if (reports.size == 1) completion.failure("private token") else completion.success()
                    }
                }
                try {
                    val id = java.util.UUID.randomUUID().toString()
                    val first = CountDownLatch(1); val error = AtomicReference<Throwable>()
                    client.invoke(IllegalArgumentException("problem"), options = dev.feedback.sdk.FeedbackInvocationOptions(reportId = id)) {
                        error.set(it.exceptionOrNull()); first.countDown()
                    }
                    assertTrue(first.await(5, TimeUnit.SECONDS))
                    val failure = error.get() as dev.feedback.sdk.FeedbackInvocationException
                    assertEquals(id, failure.reportId); assertFalse(failure.message!!.contains("private token"))
                    val next = CountDownLatch(1)
                    client.invoke(IllegalArgumentException("problem"), options = dev.feedback.sdk.FeedbackInvocationOptions(reportId = id)) {
                        assertEquals("submitted", it.getOrThrow().status); assertEquals(id, it.getOrThrow().reportId); next.countDown()
                    }
                    assertTrue(next.await(5, TimeUnit.SECONDS)); assertEquals(2, reports.size)
                    assertEquals("event", reports[0].type); assertEquals("error", reports[0].data!!.type)
                    assertNull(reports[0].screenshot); assertFalse(reports[0].device.containsKey("viewport"))
                    assertFalse(client.isOpen); assertEquals(0, pauses.get())
                } finally { main { client.destroy() } }
            }
        }
    }

    @Test fun delayedScreenshotCleanupCannotSuppressALaterEvent() {
        val started = CountDownLatch(1); val release = CountDownLatch(0)
        val response = AtomicReference("""{"schemaVersion":1,"type":"event","enabled":true,"screenshotEnabled":true,"shakeEnabled":false}""")
        configurationServer(response, started, release) { base ->
            withHost { host, _, _ ->
                val loaded = CountDownLatch(1); val submitted = CountDownLatch(1)
                val report = AtomicReference<FeedbackReport>()
                lateinit var client: FeedbackClient
                main {
                    client = FeedbackClient(host.get().application, remoteConfiguration = FeedbackDeliveryConfiguration(base, "project", "trigger", "pk_test")) { value, done ->
                        report.set(value); done.success(); submitted.countDown()
                    }
                    client.refreshConfiguration { assertTrue(it.isSuccess); loaded.countDown() }
                }
                try {
                    assertTrue(loaded.await(4, TimeUnit.SECONDS))
                    SystemClock.sleep(160) // Ensure the host has a rendered capture buffer.
                    val blocked = CountDownLatch(1); val resume = CountDownLatch(1)
                    android.os.Handler(android.os.Looper.getMainLooper()).post { blocked.countDown(); resume.await(3, TimeUnit.SECONDS) }
                    try {
                        assertTrue(blocked.await(3, TimeUnit.SECONDS))
                        client.setScreenshotEnabled(false); client.setScreenshotEnabled(true)
                        client.invoke("new event", host.get()) { assertTrue(it.isSuccess) }
                    } finally { resume.countDown() }
                    assertTrue(submitted.await(5, TimeUnit.SECONDS))
                    assertNotNull("Earlier cleanup must not disable a later invocation", report.get().screenshot)
                } finally { main { client.destroy() } }
            }
        }
    }

    @Test fun typeChangeCancellationCannotDiscardAReplacementForm() {
        val started = CountDownLatch(1); val release = CountDownLatch(0)
        val response = AtomicReference("""{"schemaVersion":1,"type":"event","enabled":true,"screenshotEnabled":false,"shakeEnabled":false}""")
        configurationServer(response, started, release) { base ->
            withHost { host, _, _ ->
                val entered = CountDownLatch(1)
                lateinit var client: FeedbackClient
                main { client = FeedbackClient(host.get().application, remoteConfiguration = FeedbackDeliveryConfiguration(base, "project", "trigger", "pk_test")) { _, _ -> entered.countDown() } }
                try {
                    client.invoke("event", host.get()) { result -> if (result.isFailure) client.open(host.get()) }
                    assertTrue(entered.await(5, TimeUnit.SECONDS))
                    response.set("""{"schemaVersion":1,"type":"form","enabled":true,"screenshotEnabled":false,"shakeEnabled":false}""")
                    val refreshed = CountDownLatch(1)
                    main { client.refreshConfiguration { assertTrue(it.isSuccess); refreshed.countDown() } }
                    assertTrue(refreshed.await(5, TimeUnit.SECONDS))
                    assertTrue("Cancellation must not close a newer form", client.isOpen)
                } finally { main { client.destroy() } }
            }
        }
    }

    @Test fun closingAHeadlessEventCancelsItsHandlerAndIgnoresLateCompletion() {
        val started = CountDownLatch(1); val release = CountDownLatch(0)
        val response = AtomicReference("""{"schemaVersion":1,"type":"event","enabled":true,"screenshotEnabled":false,"shakeEnabled":false}""")
        configurationServer(response, started, release) { base ->
            withHost { host, _, _ ->
                val entered = CountDownLatch(1); val cancelled = CountDownLatch(1); val completed = CountDownLatch(1)
                val completion = AtomicReference<FeedbackCompletion>(); val results = CopyOnWriteArrayList<Boolean>()
                lateinit var client: FeedbackClient
                main {
                    client = FeedbackClient(host.get().application, remoteConfiguration = FeedbackDeliveryConfiguration(base, "project", "trigger", "pk_test")) { _, done ->
                        completion.set(done); done.onCancel { cancelled.countDown() }; entered.countDown()
                    }
                }
                try {
                    client.invoke("pending") { results.add(it.isSuccess); completed.countDown() }
                    assertTrue(entered.await(5, TimeUnit.SECONDS)); main { client.close() }
                    assertTrue(cancelled.await(3, TimeUnit.SECONDS)); assertTrue(completed.await(3, TimeUnit.SECONDS))
                    completion.get().success(); instrumentation.waitForIdleSync()
                    assertEquals(listOf(false), results); assertFalse(client.isOpen)
                } finally { main { client.destroy() } }
            }
        }
    }

    @Test fun unexpectedHostExceptionsStayPrivateAndTheDraftCanRetry() {
        withHost { host, _, _ ->
            val ids = CopyOnWriteArrayList<String>()
            lateinit var client: FeedbackClient
            main {
                client = FeedbackClient(host.get().application, FeedbackConfiguration(screenshotEnabled = false)) { report, done ->
                    ids.add(report.id)
                    if (ids.size == 1) throw IllegalStateException("private credential") else done.success()
                }
            }
            try {
                open(client, host.get()); typeMessage("Keep this draft"); click("Submit")
                await { findText("Could not submit feedback. Please try again.") != null }
                assertNull(findText("private credential")); assertTrue(client.isOpen)
                click("Submit"); await { !client.isOpen }
                assertEquals(2, ids.size); assertEquals(ids[0], ids[1])
            } finally { main { client.destroy() } }
            val traversed = AtomicInteger(); val completed = CountDownLatch(1)
            val input = object : Iterable<Int> {
                override fun iterator(): Iterator<Int> { traversed.incrementAndGet(); return listOf(1).iterator() }
            }
            client.invoke(input) { assertTrue(it.isFailure); completed.countDown() }
            assertTrue(completed.await(3, TimeUnit.SECONDS)); assertEquals(0, traversed.get())
        }
    }

    @Test fun backendConfigurationGatesOpeningAndCanDisableAnActiveSubmission() {
        val started = CountDownLatch(1); val release = CountDownLatch(1)
        val response = AtomicReference("""{"schemaVersion":1, "type": "form","enabled":true,"screenshotEnabled":false,"shakeEnabled":false}""")
        configurationServer(response, started, release) { base ->
            withHost { host, _, _ ->
                val report = AtomicReference<FeedbackReport>(); val completion = AtomicReference<FeedbackCompletion>()
                val cancelled = CountDownLatch(1); val loaded = CountDownLatch(1)
                lateinit var client: FeedbackClient
                main {
                    client = FeedbackClient(host.get().application, remoteConfiguration = FeedbackDeliveryConfiguration(base, "project", "form", "pk_test")) { value, done ->
                        report.set(value); completion.set(done); done.onCancel { cancelled.countDown() }
                    }
                    client.refreshConfiguration { assertTrue(it.isSuccess); loaded.countDown() }
                    client.open(host.get()) { assertTrue("Opening must wait for backend settings", it.isFailure) }
                    assertFalse(client.isOpen)
                }
                try {
                    assertTrue(started.await(3, TimeUnit.SECONDS)); release.countDown()
                    assertTrue(loaded.await(4, TimeUnit.SECONDS)); open(client, host.get())
                    typeMessage("Server-controlled capture"); click("Submit")
                    await { report.get() != null }
                    assertNull("The app's capture default must not override the backend", report.get().screenshot)
                    response.set("""{"schemaVersion":1, "type": "form","enabled":false,"screenshotEnabled":true,"shakeEnabled":true}""")
                    val refreshed = CountDownLatch(1)
                    main { client.refreshConfiguration { assertTrue(it.isSuccess); refreshed.countDown() } }
                    assertTrue(refreshed.await(4, TimeUnit.SECONDS)); assertTrue(cancelled.await(3, TimeUnit.SECONDS))
                    assertFalse(client.isOpen)
                    completion.get().success(); instrumentation.waitForIdleSync(); assertFalse(client.isOpen)
                    main { client.open(host.get()) { assertTrue(it.isFailure) } }
                } finally { main { client.destroy() } }
            }
        }
    }

    @Test fun destructionCancelsPendingConfigurationAndItsReadinessCallback() {
        val started = CountDownLatch(1); val release = CountDownLatch(1)
        val response = AtomicReference("""{"schemaVersion":1, "type": "form","enabled":true,"screenshotEnabled":true,"shakeEnabled":true}""")
        configurationServer(response, started, release) { base ->
            withHost { host, _, _ ->
                val finished = CountDownLatch(1); val results = CopyOnWriteArrayList<Boolean>()
                lateinit var client: FeedbackClient
                main {
                    client = FeedbackClient(host.get().application, remoteConfiguration = FeedbackDeliveryConfiguration(base, "project", "form", "pk_test")) { _, _ -> fail("No submission expected") }
                    client.refreshConfiguration { results.add(it.isSuccess); finished.countDown() }
                }
                try {
                    assertTrue(started.await(3, TimeUnit.SECONDS)); main { client.destroy() }
                    assertTrue(finished.await(3, TimeUnit.SECONDS)); release.countDown()
                    instrumentation.waitForIdleSync(); assertEquals(listOf(false), results); assertFalse(client.isOpen)
                } finally { main { client.destroy() } }
            }
        }
    }

    private fun configurationServer(response: AtomicReference<String>, started: CountDownLatch, release: CountDownLatch, body: (String) -> Unit) {
        val server = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        val task = thread(isDaemon = true, name = "FeedbackConfigurationTest") {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                socket.use {
                    runCatching {
                        socket.soTimeout = 3000
                        val input = socket.getInputStream().bufferedReader()
                        while (!input.readLine().isNullOrEmpty()) { }
                        started.countDown(); release.await(4, TimeUnit.SECONDS)
                        val bytes = response.get().toByteArray(Charsets.UTF_8)
                        socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray(Charsets.UTF_8))
                        socket.getOutputStream().write(bytes)
                    }
                }
            }
        }
        try { body("http://127.0.0.1:${server.localPort}") }
        finally { release.countDown(); server.close(); task.join(5000) }
    }

    @Test fun sameHostStaysResumedAndSubmissionContainsThePreFormPng() {
        withHost { host, scenario, pauses ->
            val report = AtomicReference<FeedbackReport>()
            val completion = AtomicReference<FeedbackCompletion>()
            val submitted = CountDownLatch(1)
            lateinit var client: FeedbackClient
            main {
                host.get().setContentView(FrameLayout(host.get()).apply { setBackgroundColor(Color.RED) })
                client = FeedbackClient(host.get().application) { value, done -> report.set(value); completion.set(done); submitted.countDown() }
            }
            try {
                instrumentation.waitForIdleSync()
                SystemClock.sleep(160) // Let the red source view reach the window's rendered buffer.
                open(client, host.get())
                assertEquals("The form must not pause its host or RN timers", 0, pauses.get())
                typeMessage("  screenshot feedback  ")
                click("Submit")
                assertTrue(submitted.await(5, TimeUnit.SECONDS))
                assertEquals("screenshot feedback", report.get().message)
                val screenshot = requireNotNull(report.get().screenshot)
                val bytes = screenshot.data
                assertArrayEquals(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10), bytes.copyOfRange(0, 8))
                val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                val pixel = bitmap.getPixel(bitmap.width / 2, bitmap.height / 2)
                assertTrue("Capture must show the red host before SDK UI", Color.red(pixel) > 200 && Color.green(pixel) < 30 && Color.blue(pixel) < 30)
                bitmap.recycle()
                assertTrue(client.isOpen)
                completion.get().success()
                await { !client.isOpen }
                assertEquals(0, pauses.get())
            } finally { main { client.destroy() } }
        }
    }

    @Test fun failedDraftRetriesWithoutImageAndSurvivesRotationWhileSubmitting() {
        withHost { host, scenario, pauses ->
            val reports = CopyOnWriteArrayList<FeedbackReport>()
            val completion = AtomicReference<FeedbackCompletion>()
            val cancelled = CountDownLatch(1)
            lateinit var client: FeedbackClient
            main {
                client = FeedbackClient(host.get().application, FeedbackConfiguration(context = mapOf("global" to true))) { report, done ->
                    reports.add(report); completion.set(done); done.onCancel { cancelled.countDown() }
                }
            }
            try {
                open(client, host.get(), FeedbackOpenOptions(context = mapOf("screen" to "settings")))
                typeMessage("Keep my draft")
                click("Submit")
                await { reports.size == 1 }
                val id = reports[0].id
                assertEquals(mapOf("screen" to "settings"), reports[0].context)
                completion.get().failure("Local failure")
                await { findText("Local failure") != null }
                click("Remove screenshot")
                click("Submit")
                await { reports.size == 2 }
                assertEquals(id, reports[1].id)
                assertNull(reports[1].screenshot)
                assertEquals(0, pauses.get())
                scenario.recreate()
                scenario.onActivity { host.set(it) }
                await { findText("Submitting…") != null }
                assertTrue(client.isOpen)
                assertEquals("Only the requested host recreation may pause it", 1, pauses.get())
                click("Close")
                assertTrue(cancelled.await(5, TimeUnit.SECONDS))
                await { !client.isOpen }
                completion.get().success() // A late host result cannot revive the closed draft.
                assertFalse(client.isOpen)
            } finally { main { client.destroy() } }
        }
    }

    @Test fun secureHostStillSubmitsTextWithoutScreenshot() {
        withHost { host, _, pauses ->
            val report = AtomicReference<FeedbackReport>()
            val submitted = CountDownLatch(1)
            lateinit var client: FeedbackClient
            main {
                host.get().window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                client = FeedbackClient(host.get().application) { value, done -> report.set(value); submitted.countDown(); done.success() }
            }
            try {
                open(client, host.get())
                instrumentation.uiAutomation.takeScreenshot()?.let { screen ->
                    val center = screen.getPixel(screen.width / 2, screen.height / 2)
                    assertTrue("FLAG_SECURE must also protect the SDK Dialog", Color.red(center) < 10 && Color.green(center) < 10 && Color.blue(center) < 10)
                    screen.recycle()
                }
                typeMessage("Secure screen feedback")
                click("Submit")
                assertTrue(submitted.await(5, TimeUnit.SECONDS))
                assertNull(report.get().screenshot)
                await { !client.isOpen }
                assertEquals(0, pauses.get())
            } finally { main { client.destroy() } }
        }
    }

    @Test fun pausedAttachedHostFailsWithoutAnInvisibleDraft() {
        withHost { host, scenario, _ ->
            lateinit var client: FeedbackClient
            main { client = FeedbackClient(host.get().application) { _, _ -> fail("No submission expected") } }
            try {
                scenario.moveToState(Lifecycle.State.STARTED)
                val failed = CountDownLatch(1)
                val error = AtomicReference<Throwable>()
                main { client.open(host.get()) { error.set(it.exceptionOrNull()); failed.countDown() } }
                assertTrue(failed.await(3, TimeUnit.SECONDS))
                assertNotNull(error.get())
                assertFalse(client.isOpen)
            } finally { main { client.destroy() } }
        }
    }

    @Test fun navigationToAnotherHostCancelsTheHiddenDraft() {
        withHost { host, _, _ ->
            val cancelled = CountDownLatch(1)
            val submitted = CountDownLatch(1)
            lateinit var client: FeedbackClient
            main { client = FeedbackClient(host.get().application) { _, done ->
                done.onCancel { cancelled.countDown() }; submitted.countDown()
            } }
            try {
                open(client, host.get(), FeedbackOpenOptions(screenshotEnabled = false))
                typeMessage("Changing screens")
                click("Submit")
                assertTrue(submitted.await(3, TimeUnit.SECONDS))
                main { host.get().startActivity(Intent(host.get(), SecondaryActivity::class.java)) }
                assertTrue(cancelled.await(8, TimeUnit.SECONDS))
                await { !client.isOpen }
            } finally {
                main { client.destroy() }
                instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            }
        }
    }

    @Test fun secureFlagAddedDuringCaptureExcludesTheImage() {
        withHost { host, _, _ ->
            val report = AtomicReference<FeedbackReport>()
            val submitted = CountDownLatch(1)
            val opened = CountDownLatch(1)
            lateinit var client: FeedbackClient
            main {
                client = FeedbackClient(host.get().application) { value, done ->
                    report.set(value); submitted.countDown(); done.success()
                }
                client.open(host.get()) { assertTrue(it.isSuccess); opened.countDown() }
                // PixelCopy/encoding is asynchronous; protect the window before its result arrives.
                host.get().window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
            try {
                assertTrue(opened.await(12, TimeUnit.SECONDS))
                typeMessage("Protected while capturing")
                click("Submit")
                assertTrue(submitted.await(5, TimeUnit.SECONDS))
                assertNull(report.get().screenshot)
            } finally { main { client.destroy() } }
        }
    }

    @Test fun rotationRedirectToAnotherHostCancelsTheDraft() {
        withHost { host, _, _ ->
            val source = AtomicReference<Activity>()
            val resumed = CountDownLatch(1)
            val submitted = CountDownLatch(1)
            val cancelled = CountDownLatch(1)
            val application = host.get().application
            val callbacks = object : Application.ActivityLifecycleCallbacks {
                override fun onActivityResumed(activity: Activity) {
                    if (activity is SecondaryActivity) { source.set(activity); resumed.countDown() }
                }
                override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
                override fun onActivityStarted(activity: Activity) = Unit
                override fun onActivityPaused(activity: Activity) = Unit
                override fun onActivityStopped(activity: Activity) = Unit
                override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
                override fun onActivityDestroyed(activity: Activity) = Unit
            }
            lateinit var client: FeedbackClient
            main {
                application.registerActivityLifecycleCallbacks(callbacks)
                client = FeedbackClient(application) { _, done ->
                    done.onCancel { cancelled.countDown() }; submitted.countDown()
                }
                host.get().startActivity(Intent(host.get(), SecondaryActivity::class.java).putExtra("redirectAfterRecreation", true))
            }
            try {
                assertTrue(resumed.await(5, TimeUnit.SECONDS))
                await { var focused = false; main { focused = source.get().hasWindowFocus() }; focused }
                open(client, source.get(), FeedbackOpenOptions(screenshotEnabled = false))
                typeMessage("Redirecting during rotation")
                click("Submit")
                assertTrue(submitted.await(3, TimeUnit.SECONDS))
                main { source.get().recreate() }
                assertTrue("A replacement host must cancel the old draft", cancelled.await(10, TimeUnit.SECONDS))
                assertFalse(client.isOpen)
            } finally {
                main { client.destroy(); application.unregisterActivityLifecycleCallbacks(callbacks) }
                instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            }
        }
    }

    @Test fun destroyingDuringContextSnapshotCannotRetainNewContext() {
        withHost { host, _, _ ->
            lateinit var client: FeedbackClient
            main { client = FeedbackClient(host.get().application) { _, _ -> fail("No submission expected") } }
            val copying = CountDownLatch(1)
            val release = CountDownLatch(1)
            val error = AtomicReference<Throwable>()
            val input = object : Map<String, Any?> by mapOf("account" to "private") {
                override val entries: Set<Map.Entry<String, Any?>>
                    get() { copying.countDown(); release.await(5, TimeUnit.SECONDS); return mapOf<String, Any?>("account" to "private").entries }
            }
            val setter = thread { try { client.setContext(input) } catch (failure: Throwable) { error.set(failure) } }
            try {
                assertTrue(copying.await(3, TimeUnit.SECONDS))
                main { client.destroy() }
                release.countDown(); setter.join(5_000)
                assertFalse(setter.isAlive)
                assertTrue(error.get() is IllegalStateException)
                assertFalse(client.isOpen)
            } finally { release.countDown(); main { client.destroy() } }
        }
    }

    private fun open(client: FeedbackClient, activity: Activity, options: FeedbackOpenOptions = FeedbackOpenOptions()) {
        val opened = CountDownLatch(1)
        val error = AtomicReference<Throwable>()
        main { client.open(activity, options) { it.exceptionOrNull()?.let(error::set); opened.countDown() } }
        assertTrue("Feedback presentation did not settle", opened.await(12, TimeUnit.SECONDS))
        error.get()?.let { throw AssertionError("Feedback failed to open", it) }
        await { findText("Submit") != null }
    }

    private fun typeMessage(message: String) {
        await { findEditable() != null }
        assertTrue(findEditable()!!.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, message)
        }))
    }
    private fun click(text: String) {
        await { findText(text)?.isEnabled == true }
        assertTrue("Could not click $text", findText(text)!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
    }
    private fun findText(text: String): AccessibilityNodeInfo? = instrumentation.uiAutomation.rootInActiveWindow
        ?.findAccessibilityNodeInfosByText(text)?.firstOrNull { it.text?.toString()?.equals(text, ignoreCase = true) == true }
    private fun findEditable(): AccessibilityNodeInfo? {
        fun visit(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
            if (node.className?.toString() == "android.widget.EditText") return node
            for (index in 0 until node.childCount) node.getChild(index)?.let { visit(it)?.let { found -> return found } }
            return null
        }
        return instrumentation.uiAutomation.rootInActiveWindow?.let(::visit)
    }
    private fun main(action: () -> Unit) = instrumentation.runOnMainSync(action)
    private fun await(condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 12_000
        while (!condition()) {
            if (SystemClock.uptimeMillis() >= deadline) fail("Timed out waiting for feedback UI state")
            SystemClock.sleep(40)
        }
    }

    private fun withHost(block: (AtomicReference<MainActivity>, ActivityScenario<MainActivity>, AtomicInteger) -> Unit) {
        val host = AtomicReference<MainActivity>()
        val scenario = ActivityScenario.launch(MainActivity::class.java)
        scenario.onActivity { host.set(it) }
        await { var focused = false; main { focused = host.get().hasWindowFocus() }; focused }
        val pauses = AtomicInteger()
        val application = host.get().application
        val callbacks = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityPaused(activity: Activity) { if (activity is MainActivity) pauses.incrementAndGet() }
            override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityResumed(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        }
        application.registerActivityLifecycleCallbacks(callbacks)
        try { block(host, scenario, pauses) }
        finally { application.unregisterActivityLifecycleCallbacks(callbacks); scenario.close() }
    }
}
