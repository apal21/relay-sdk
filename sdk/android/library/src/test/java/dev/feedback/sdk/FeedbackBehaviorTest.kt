package dev.feedback.sdk

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class FeedbackBehaviorTest {
    @Test fun contextIsDeeplyDetachedAndReadOnly() {
        val child = mutableMapOf<String, Any?>("id" to "before")
        val items = mutableListOf<Any?>(child, null)
        val snapshot = JsonSnapshot.copyMap(mapOf("items" to items))
        child["id"] = "after"; items.clear()
        val copied = snapshot["items"] as List<*>
        assertEquals(2, copied.size)
        assertEquals("before", (copied[0] as Map<*, *>)["id"])
        try { (copied as MutableList<Any?>).clear(); fail("Expected immutable snapshot") } catch (_: UnsupportedOperationException) { }
    }

    @Test fun contextRejectsNonJsonValuesAndNonFiniteNumbers() {
        listOf(Any(), Double.NaN, Double.POSITIVE_INFINITY, mapOf(1 to "bad key")).forEach { invalid ->
            try { JsonSnapshot.copyMap(mapOf("value" to invalid)); fail("Expected invalid JSON") } catch (_: IllegalArgumentException) { }
        }
    }

    @Test fun reportJsonContainsDescriptorWithoutImageBytesAndRetainsNulls() {
        val screenshot = FeedbackScreenshot(byteArrayOf(1, 2, 3), 10, 20)
        val report = FeedbackReport("stable-id", "2026-01-01T00:00:00.000Z", "code", "message", FeedbackApp("dev.test", null, "4"), FeedbackSdk(), emptyMap(), mapOf("nullable" to null), screenshot)
        val json = report.toJson()
        assertEquals("stable-id", json.getString("id"))
        assertEquals("image/png", json.getJSONObject("screenshot").getString("mimeType"))
        assertEquals(3, json.getJSONObject("screenshot").getInt("byteSize"))
        assertEquals(4, json.getJSONObject("screenshot").length())
        assertTrue(json.getJSONObject("context").isNull("nullable"))
        assertFalse(json.getJSONObject("app").has("version"))
    }

    @Test fun screenshotDetachesInputAndGetter() {
        val source = byteArrayOf(1, 2)
        val screenshot = FeedbackScreenshot(source, 1, 2)
        source[0] = 8
        val firstRead = screenshot.data; firstRead[0] = 9
        assertArrayEquals(byteArrayOf(1, 2), screenshot.data)
    }

    @Test fun submitTrimsIgnoresBlankAndBlocksRepeatedTapsUntilFailure() {
        val state = SubmissionState()
        assertNull(state.begin(" \n ")); assertFalse(state.pending)
        assertEquals("hello", state.begin("  hello \n")); assertTrue(state.pending)
        assertNull(state.begin("duplicate"))
        state.failed("offline"); assertFalse(state.pending); assertEquals("offline", state.error)
        assertEquals("retry", state.begin("retry")); assertNull(state.error)
    }

    @Test fun completionOnlyAcceptsFirstResultAcrossThreads() {
        val called = AtomicInteger()
        val completion = FeedbackCompletion { called.incrementAndGet() }
        val ready = CountDownLatch(1)
        val threads = (1..8).map { thread { ready.await(); completion.success(); completion.failure("late") } }
        ready.countDown(); threads.forEach { it.join() }
        assertEquals(1, called.get())
    }

    @Test fun closeCancelsWorkAndIgnoresLateOrDuplicateCompletions() {
        var finished = false; var cancelled = 0
        val completion = FeedbackCompletion { finished = true }
        completion.onCancel { cancelled++ }
        completion.cancel(); completion.cancel(); completion.success(); completion.failure("late")
        assertEquals(1, cancelled); assertFalse(finished)
    }

    @Test fun cancellationHookRegisteredAfterCloseRunsImmediately() {
        var cancelled = false
        val completion = FeedbackCompletion { fail("Cancelled work must not complete") }
        completion.cancel(); completion.onCancel { cancelled = true }
        assertTrue(cancelled)
    }

    @Test fun completedWorkDoesNotReceiveCancellation() {
        var cancelled = false
        val completion = FeedbackCompletion { }
        completion.success(); completion.onCancel { cancelled = true }; completion.cancel()
        assertFalse(cancelled)
    }

    @Test fun completionAndCancellationHaveOnlyOneWinner() {
        repeat(25) {
            val terminal = AtomicInteger()
            val completion = FeedbackCompletion { terminal.incrementAndGet() }
            completion.onCancel { terminal.incrementAndGet() }
            val ready = CountDownLatch(1)
            val success = thread { ready.await(); completion.success() }
            val cancel = thread { ready.await(); completion.cancel() }
            ready.countDown(); success.join(); cancel.join()
            assertEquals(1, terminal.get())
        }
    }

    @Test fun cancelledCaptureReleasesItsCallbackAndErasesLateImage() {
        val capture = CaptureHandle { fail("Cancelled capture cannot deliver") }
        capture.cancel()
        val late = FeedbackScreenshot(byteArrayOf(1, 2, 3), 1, 1)
        capture.finish(late)
        assertArrayEquals(byteArrayOf(0, 0, 0), late.data)
    }

    @Test fun captureOnlyDeliversItsFirstResult() {
        var calls = 0
        val capture = CaptureHandle { calls++ }
        capture.finish(null)
        val duplicate = FeedbackScreenshot(byteArrayOf(9), 1, 1)
        capture.finish(duplicate)
        assertEquals(1, calls)
        assertArrayEquals(byteArrayOf(0), duplicate.data)
    }

    @Test fun shakeRequiresTwoPeaksAndEnforcesCooldown() {
        val filter = ShakeFilter()
        assertFalse(filter.sample(1.0, 0))
        assertFalse(filter.sample(3.0, 100))
        assertFalse(filter.sample(3.0, 150))
        assertTrue(filter.sample(3.0, 300))
        assertFalse(filter.sample(3.0, 400))
        assertFalse(filter.sample(3.0, 2_500))
        assertTrue(filter.sample(3.0, 2_700))
    }
}
