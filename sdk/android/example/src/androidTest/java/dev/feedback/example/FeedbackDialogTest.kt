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
import kotlin.concurrent.thread

/** Real-window regressions: a separate SDK Activity used to pause RN's JS timers. */
@RunWith(AndroidJUnit4::class)
class FeedbackDialogTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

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
