package app.feedbackrelay.example

import android.app.Application
import android.graphics.Color
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.feedbackrelay.replay.RelayReplayCapture
import app.feedbackrelay.replay.RelayReplayMedia
import app.feedbackrelay.sdk.RelayReplayDestination
import app.feedbackrelay.sdk.RelayReplayAttachment
import app.feedbackrelay.sdk.RelayReplayLease
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class RelayReplayTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val application get() = instrumentation.targetContext.applicationContext as Application

    @Test fun offlinePreviewProducesPrivateAvcMp4AndReleasePermitsAnotherPreview() = withHost { host ->
        assumeTrue(Build.VERSION.SDK_INT >= 26)
        val capture = RelayReplayCapture(application, fps = 5)
        val attachment = attachWhenAvailable(capture)
        var file: File? = null
        var firstPreview: RelayReplayMedia? = null
        var secondPreview: RelayReplayMedia? = null
        try {
            main { capture.observe(host) }
            instrumentation.waitForIdleSync(); SystemClock.sleep(2_200)
            assertEquals(5, capture.currentFps)
            val media = preview(capture).also { firstPreview = it }
            assertNull("Foreground replay was omitted: ${media.omitted}", media.omitted)
            val output = requireNotNull(media.file); file = output
            assertEquals(File(application.cacheDir, "relay-replay").canonicalFile, output.parentFile?.canonicalFile)
            assertTrue(output.exists()); assertTrue(output.length() > 0)
            assertEquals(output.length(), media.byteSize)
            assertTrue(media.width in 2..720 && media.width % 2 == 0)
            assertTrue(media.height in 2..720 && media.height % 2 == 0)
            assertTrue(media.durationMs > 0 && media.durationMs <= 10_000)
            assertEquals(5, capture.currentFps)
            assertTrue(media.startedBeforeEventMs >= 0 && media.endedBeforeEventMs >= 0)
            val busy = preview(capture)
            assertEquals("busy", busy.omitted); assertNull(busy.file)
            busy.release(); busy.close()
            val stillBusy = preview(capture)
            assertEquals("busy", stillBusy.omitted); assertNull(stillBusy.file); stillBusy.release()
            assertTrue("An omitted preview must not release the borrowed file", output.isFile)

            val extractor = MediaExtractor()
            try {
                extractor.setDataSource(output.absolutePath)
                assertEquals(1, extractor.trackCount)
                val format = extractor.getTrackFormat(0)
                assertEquals("video/avc", format.getString(MediaFormat.KEY_MIME))
                assertEquals(media.width, format.getInteger(MediaFormat.KEY_WIDTH))
                assertEquals(media.height, format.getInteger(MediaFormat.KEY_HEIGHT))
                assertTrue("MP4 video duration must be positive", format.getLong(MediaFormat.KEY_DURATION) > 0)
                extractor.selectTrack(0)
                assertTrue((extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0)
                var samples = 0
                var previous = -1L
                while (extractor.sampleTime >= 0) {
                    assertTrue("Replay sample timestamps must increase", extractor.sampleTime > previous)
                    previous = extractor.sampleTime; samples++
                    if (!extractor.advance()) break
                }
                assertTrue("Two seconds of sampling must produce multiple frames", samples >= 2)
            } finally { extractor.release() }

            val otherCapture = RelayReplayCapture(application, fps = 5)
            val otherAttachment = otherCapture.attach(destination())
            try {
                main { otherCapture.observe(host) }
                instrumentation.waitForIdleSync()
                lateinit var otherLease: RelayReplayLease
                main { otherLease = otherAttachment.freeze(UUID.randomUUID().toString(), host, true, false) }
                val otherMedia = materialize(otherCapture, otherLease)
                assertEquals("configuration-conflict", otherMedia.omitted); assertNull(otherMedia.file)
                assertEquals(0, otherMedia.width); assertEquals(0, otherMedia.height)
                assertTrue("Another scope must leave the original replay intact", output.isFile)
            } finally { otherAttachment.detach(); otherCapture.destroy() }

            media.release(); media.release(); media.close()
            awaitDeleted(output)
            val replacement = previewWhenAvailable(capture).also { secondPreview = it }
            assertNull("Releasing a borrowed preview must permit a new preview", replacement.omitted)
            val replacementFile = requireNotNull(replacement.file); file = replacementFile
            assertTrue(replacementFile.isFile); assertTrue(replacementFile.length() > 0)
            assertNotEquals(output.absolutePath, replacementFile.absolutePath)
            main { capture.clear() }
            awaitDeleted(replacementFile)
            replacement.release(); replacement.close()
        } finally {
            firstPreview?.release(); secondPreview?.release()
            attachment.detach(); capture.destroy(); file?.delete()
        }
    }

    @Test fun clearDestroyAndHandleCloseCancelPendingPreviewOnceWithoutReturningAMediaFile() = withHost { host ->
        assumeTrue(Build.VERSION.SDK_INT >= 26)
        for (cancellation in listOf("clear", "destroy", "handle")) {
            val capture = RelayReplayCapture(application, fps = 5)
            val attachment = attachWhenAvailable(capture)
            val result = AtomicReference<RelayReplayMedia>(); val callbackThread = AtomicReference<Looper>()
            val calls = AtomicInteger(); val done = CountDownLatch(1)
            try {
                main {
                    capture.observe(host)
                    val handle = capture.preview { media ->
                        result.set(media); callbackThread.set(Looper.myLooper()); calls.incrementAndGet(); done.countDown()
                    }
                    when (cancellation) {
                        "clear" -> capture.clear()
                        "destroy" -> capture.destroy()
                        else -> handle.close()
                    }
                }
                assertTrue("Cancelled preview did not call back", done.await(12, TimeUnit.SECONDS))
                instrumentation.waitForIdleSync()
                assertEquals(Looper.getMainLooper(), callbackThread.get()); assertEquals(1, calls.get())
                val media = requireNotNull(result.get())
                assertEquals("cancelled", media.omitted); assertNull(media.file)
                if (cancellation == "destroy") assertNull(capture.currentFps)
                media.release(); media.release(); media.close()
                if (cancellation != "destroy") {
                    val next = previewWhenAvailable(capture)
                    assertNotEquals("busy", next.omitted)
                    val nextFile = next.file
                    next.release()
                    if (nextFile != null) awaitDeleted(nextFile)
                }
            } finally { attachment.detach(); capture.destroy() }
        }
    }

    @Test fun repeatedObservationOfTheSameHostCannotExceedOneFramePerSecond() = withHost { host ->
        assumeTrue(Build.VERSION.SDK_INT >= 26)
        val capture = RelayReplayCapture(application, fps = 1)
        val attachment = attachWhenAvailable(capture)
        var file: File? = null
        try {
            main { capture.observe(host) }
            instrumentation.waitForIdleSync(); SystemClock.sleep(2_000)
            assertEquals(1, capture.currentFps)
            val observeUntil = SystemClock.uptimeMillis() + 1_500
            while (SystemClock.uptimeMillis() < observeUntil) {
                main { capture.observe(host) }
                SystemClock.sleep(50)
            }
            instrumentation.waitForIdleSync()
            lateinit var lease: RelayReplayLease
            main { lease = attachment.freeze(UUID.randomUUID().toString(), host, true, false) }
            val media = materialize(capture, lease)
            assertNull("Fixed-rate replay was omitted: ${media.omitted}", media.omitted)
            assertEquals(1, capture.currentFps)
            val output = requireNotNull(media.file); file = output
            val extractor = MediaExtractor()
            try {
                extractor.setDataSource(output.absolutePath); extractor.selectTrack(0)
                val timestamps = mutableListOf<Long>()
                while (extractor.sampleTime >= 0) {
                    timestamps.add(extractor.sampleTime)
                    if (!extractor.advance()) break
                }
                assertTrue("Sampling must produce actual encoded frames", timestamps.size >= 2)
                assertTrue("Repeated observe calls must preserve the configured capture cadence: $timestamps",
                    timestamps.zipWithNext().all { (first, second) -> second - first >= 900_000 })
            } finally { extractor.release() }
        } finally { attachment.detach(); capture.destroy(); file?.delete() }
    }

    @Test fun delayedSourceCompletionCannotAppearBeforeAnEarlierEvent() = withHost { host ->
        assumeTrue(Build.VERSION.SDK_INT >= 26)
        val requested = CountDownLatch(1)
        val pending = AtomicReference<(() -> Unit)?>(null)
        val calls = AtomicInteger()
        val capture = RelayReplayCapture(application, 5, { 320 to 480 }, { _, bitmap, done ->
            val complete = { bitmap.eraseColor(Color.RED); done(true) }
            if (calls.getAndIncrement() == 0) { pending.set(complete); requested.countDown() } else complete()
        }, Any())
        val attachment = attachWhenAvailable(capture)
        var control: RelayReplayMedia? = null
        var lease: RelayReplayLease? = null
        try {
            main { capture.observe(host) }
            assertTrue("Custom capture did not start", requested.await(12, TimeUnit.SECONDS))
            SystemClock.sleep(50)
            val event = System.currentTimeMillis()
            SystemClock.sleep(50)
            main { checkNotNull(pending.getAndSet(null)).invoke() }
            SystemClock.sleep(2_200)
            val actual = previewWhenAvailable(capture).also { control = it }
            assertNull("The delayed source must produce actual video", actual.omitted)
            assertTrue(requireNotNull(actual.file).length() > 0)
            actual.release(); control = null
            main { lease = capture.freezeAt(attachment, UUID.randomUUID().toString(), host, true, false, event) }
            val historical = materialize(capture, requireNotNull(lease))
            assertNull("Pixels completed after the event must never enter its clip", historical.file)
            assertEquals("no-history", historical.omitted)
        } finally {
            main { pending.getAndSet(null)?.invoke() }
            control?.release(); lease?.let(attachment::cancel)
            attachment.detach(); capture.destroy()
        }
    }

    @Test fun sourceLossBeforeTheNextSampleOmitsNewClipsAndPreservesFrozenHistory() = withHost { host ->
        assumeTrue(Build.VERSION.SDK_INT >= 26)
        val available = AtomicBoolean(true)
        val capture = RelayReplayCapture(application, 5,
            { if (available.get()) 320 to 480 else null },
            { _, bitmap, done -> bitmap.eraseColor(Color.RED); done(true) }, Any())
        val attachment = attachWhenAvailable(capture)
        val leases = mutableListOf<RelayReplayLease>()
        try {
            main { capture.observe(host) }
            instrumentation.waitForIdleSync(); SystemClock.sleep(2_200)
            main {
                leases.add(attachment.freeze(UUID.randomUUID().toString(), host, true, false))
                available.set(false)
                // There is no main-loop tick between losing the source and freezing again.
                leases.add(attachment.freeze(UUID.randomUUID().toString(), host, true, false))
                assertNull(capture.currentFps)
            }
            val retained = materialize(capture, leases.first())
            assertNull("Losing the source must preserve an already-frozen submission", retained.omitted)
            assertTrue(requireNotNull(retained.file).length() > 0)
            val missing = materialize(capture, leases.last())
            assertEquals("capture-unavailable", missing.omitted); assertNull(missing.file)
            val preview = preview(capture)
            assertEquals("capture-unavailable", preview.omitted); assertNull(preview.file); preview.release()
            main {
                capture.invalidateCaptureSource()
                assertNull(capture.currentFps)
                leases.add(attachment.freeze(UUID.randomUUID().toString(), null, true, false))
            }
            assertEquals("no-foreground-window", materialize(capture, leases.last()).omitted)
            assertTrue("Host detachment must not delete an existing submission's file", requireNotNull(retained.file).isFile)
        } finally {
            leases.forEach(attachment::cancel); attachment.detach(); capture.destroy()
        }
    }

    @Test fun secureWindowReturnsProtectedContentOmissionWithoutAMediaFile() = withHost { host ->
        assumeTrue(Build.VERSION.SDK_INT >= 26)
        val capture = RelayReplayCapture(application, fps = 5)
        val attachment = attachWhenAvailable(capture)
        try {
            main { host.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE); capture.observe(host) }
            instrumentation.waitForIdleSync(); SystemClock.sleep(300)
            lateinit var lease: RelayReplayLease
            main { lease = attachment.freeze(UUID.randomUUID().toString(), host, true, false) }
            val media = materialize(capture, lease)
            assertEquals("protected-content", media.omitted); assertNull(media.file)
            assertNull(capture.currentFps)
            assertEquals(0, media.width); assertEquals(0, media.height); assertEquals(0L, media.durationMs)
        } finally {
            main { host.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
            attachment.detach(); capture.destroy()
        }
    }

    @Test fun disabledDestinationNeverProducesFramesOrAMediaFile() = withHost { host ->
        val capture = RelayReplayCapture(application, fps = 5)
        val attachment = capture.attach(destination().copy(captureEnabled = false))
        try {
            main { capture.observe(host) }
            instrumentation.waitForIdleSync()
            lateinit var lease: RelayReplayLease
            main { lease = attachment.freeze(UUID.randomUUID().toString(), host, true, false) }
            val media = materialize(capture, lease)
            assertEquals("capture-disabled", media.omitted); assertNull(media.file)
            assertNull(capture.currentFps)
            assertEquals(0, media.width); assertEquals(0, media.height); assertEquals(0L, media.durationMs)
        } finally { attachment.detach(); capture.destroy() }
    }

    @Test fun detachedRecorderRetainsItsGlobalSlotUntilInFlightPixelCopyReleasesItsBitmap() = withHost { host ->
        assumeTrue(Build.VERSION.SDK_INT >= 26)
        val first = RelayReplayCapture(application, fps = 5)
        val firstAttachment = attachWhenAvailable(first)
        val second = AtomicReference<RelayReplayCapture>()
        val secondAttachment = AtomicReference<RelayReplayAttachment>()
        val result = AtomicReference<RelayReplayMedia>()
        val failure = AtomicReference<Throwable>()
        val done = CountDownLatch(1)
        try {
            main {
                first.observe(host)
                val handler = Handler(Looper.getMainLooper())
                handler.post {
                    // observe -> this post -> capture tick -> next post -> PixelCopy callback.
                    handler.post {
                        try {
                            firstAttachment.detach(); first.destroy()
                            val capture = RelayReplayCapture(application, fps = 5).also(second::set)
                            val attachment = capture.attach(destination()).also(secondAttachment::set)
                            val lease = attachment.freeze(UUID.randomUUID().toString(), host, true, false)
                            capture.materialize(lease) { media ->
                                try { assertEquals(Looper.getMainLooper(), Looper.myLooper()); result.set(media) }
                                catch (error: Throwable) { failure.set(error) }
                                finally { done.countDown() }
                            }
                        } catch (error: Throwable) { failure.set(error); done.countDown() }
                    }
                }
            }
            assertTrue("Retirement result did not arrive", done.await(12, TimeUnit.SECONDS))
            failure.get()?.let { throw AssertionError("Retirement callback failed", it) }
            val media = requireNotNull(result.get())
            assertEquals("configuration-conflict", media.omitted); assertNull(media.file)
            assertEquals(0, media.width); assertEquals(0, media.height)
        } finally {
            secondAttachment.get()?.detach(); second.get()?.destroy()
            firstAttachment.detach(); first.destroy()
        }
    }

    private fun destination() = RelayReplayDestination("http://127.0.0.1:1", "replay-test-team", "replay-test-relay", "pk_test", "${application.packageName}.${UUID.randomUUID()}")
    private fun main(action: () -> Unit) = instrumentation.runOnMainSync(action)
    private fun attachWhenAvailable(capture: RelayReplayCapture): RelayReplayAttachment {
        val deadline = SystemClock.uptimeMillis() + 12_000
        while (true) {
            val attachment = capture.attach(destination())
            val probe = attachment.freeze(UUID.randomUUID().toString(), null, true, false)
            val media = try { materialize(capture, probe) } finally { attachment.cancel(probe) }
            if (media.omitted != "configuration-conflict") return attachment
            attachment.detach()
            assertTrue("Previous replay resources did not retire", SystemClock.uptimeMillis() < deadline)
            SystemClock.sleep(20)
        }
    }
    private fun materialize(capture: RelayReplayCapture, lease: RelayReplayLease): RelayReplayMedia {
        val result = AtomicReference<RelayReplayMedia>(); val done = CountDownLatch(1)
        capture.materialize(lease) { assertEquals(Looper.getMainLooper(), Looper.myLooper()); result.set(it); done.countDown() }
        assertTrue("Replay materialization did not finish", done.await(12, TimeUnit.SECONDS))
        return result.get()
    }
    private fun preview(capture: RelayReplayCapture): RelayReplayMedia {
        val result = AtomicReference<RelayReplayMedia>(); val callbackThread = AtomicReference<Looper>()
        val calls = AtomicInteger(); val done = CountDownLatch(1)
        capture.preview { media -> result.set(media); callbackThread.set(Looper.myLooper()); calls.incrementAndGet(); done.countDown() }
        assertTrue("Offline preview did not finish", done.await(12, TimeUnit.SECONDS))
        instrumentation.waitForIdleSync()
        assertEquals(Looper.getMainLooper(), callbackThread.get()); assertEquals(1, calls.get())
        return requireNotNull(result.get())
    }
    private fun previewWhenAvailable(capture: RelayReplayCapture): RelayReplayMedia {
        val deadline = SystemClock.uptimeMillis() + 2_000
        while (true) {
            val media = preview(capture)
            if (media.omitted != "busy") return media
            media.release()
            assertTrue("Previous preview cleanup did not release its slot", SystemClock.uptimeMillis() < deadline)
            SystemClock.sleep(20)
        }
    }
    private fun awaitDeleted(file: File) {
        val deadline = SystemClock.uptimeMillis() + 2_000
        while (file.exists() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(20)
        assertFalse("Releasing or clearing preview must delete its borrowed file", file.exists())
    }
    private fun withHost(action: (MainActivity) -> Unit) {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            lateinit var host: MainActivity
            scenario.onActivity {
                host = it
                it.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                it.setContentView(FrameLayout(it).apply { setBackgroundColor(Color.rgb(36, 108, 220)) })
            }
            instrumentation.waitForIdleSync()
            val deadline = SystemClock.uptimeMillis() + 12_000
            while (true) {
                var focused = false; main { focused = host.hasWindowFocus() }
                if (focused) break
                assertTrue("Replay host did not gain focus", SystemClock.uptimeMillis() < deadline); SystemClock.sleep(40)
            }
            action(host)
        }
    }
}
