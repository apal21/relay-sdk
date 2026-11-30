package app.feedbackrelay.replay

import org.junit.Assert.*
import org.junit.Test

class ReplayBufferTest {
    @Test fun tenSecondBoundaryIsInclusiveAndExpiredGopIsRemovedThroughTheNextKeyframe() {
        val buffer = ReplayBuffer()
        val first = frame(0, true)
        val dependent = frame(500_000)
        val nextKeyframe = frame(1_000_000, true)
        listOf(first, dependent, nextKeyframe, frame(9_000_000), frame(10_000_000)).forEach(buffer::add)
        assertEquals(listOf(0L, 500_000L, 1_000_000L, 9_000_000L, 10_000_000L), timestamps(buffer, 10_000_000))

        buffer.add(frame(10_000_001))
        assertEquals(listOf(1_000_000L, 9_000_000L, 10_000_000L, 10_000_001L), timestamps(buffer, 10_000_001))
        assertErased(first); assertErased(dependent)
        assertTrue(nextKeyframe.bytes.any { it != 0.toByte() })
        assertEquals(4 * FRAME_BYTES.toLong(), buffer.byteSize)
    }

    @Test fun twoMiBBudgetKeepsOnlyIndependentlyDecodableHistory() {
        val buffer = ReplayBuffer()
        val frames = (0..32).map { frame(it * 100_000L, it == 0 || it == 16) }
        frames.take(32).forEach(buffer::add)
        assertEquals(2 * 1024 * 1024L, buffer.byteSize)
        assertEquals(32, buffer.eligible(3_100_000).size)

        buffer.add(frames.last())
        assertEquals((16..32).map { it * 100_000L }, timestamps(buffer, 3_200_000))
        assertTrue(buffer.eligible(3_200_000).first().keyframe)
        assertEquals(17 * FRAME_BYTES.toLong(), buffer.byteSize)
        frames.take(16).forEach(::assertErased)
        assertTrue(frames.drop(16).all { frame -> frame.bytes.any { it != 0.toByte() } })

        val oversized = ReplayFrame(ByteArray(2 * 1024 * 1024 + 1) { 7 }, 3_300_000, true)
        buffer.add(oversized)
        assertErased(oversized)
        assertEquals(17 * FRAME_BYTES.toLong(), buffer.byteSize)
        assertEquals(17, buffer.eligible(3_300_000).size)

        buffer.add(frame(3_400_000, true), FRAME_BYTES * 2)
        assertEquals(listOf(3_400_000L), timestamps(buffer, 3_400_000))
        assertTrue(buffer.byteSize <= FRAME_BYTES * 2)
        frames.forEach(::assertErased)
        buffer.add(frame(3_500_000, true), 0)
        assertEquals(0L, buffer.byteSize)
    }

    @Test fun initialNonKeyframesAreDiscardedUntilDecodableHistoryStarts() {
        val buffer = ReplayBuffer()
        val undecodable = frame(100_000)
        buffer.add(undecodable)
        assertErased(undecodable)
        assertEquals(0L, buffer.byteSize)
        assertTrue(buffer.eligible(100_000).isEmpty())

        buffer.add(frame(200_000, true)); buffer.add(frame(300_000))
        assertEquals(listOf(200_000L, 300_000L), timestamps(buffer, 300_000))
    }

    @Test fun duplicateAndBackwardsTimestampsCannotReplaceAcceptedFrames() {
        val buffer = ReplayBuffer()
        buffer.add(frame(1_000_000, true)); buffer.add(frame(2_000_000))
        val duplicate = frame(2_000_000, true)
        val backwards = frame(1_500_000, true)
        buffer.add(duplicate); buffer.add(backwards)
        assertErased(duplicate); assertErased(backwards)
        assertEquals(listOf(1_000_000L, 2_000_000L), timestamps(buffer, 3_000_000))
        assertEquals(2 * FRAME_BYTES.toLong(), buffer.byteSize)
    }

    @Test fun clearErasesEveryRetainedFrameAndRequiresANewKeyframe() {
        val buffer = ReplayBuffer()
        val first = frame(1_000_000, true)
        val last = frame(2_000_000)
        buffer.add(first); buffer.add(last); buffer.clear()
        assertErased(first); assertErased(last)
        assertEquals(0L, buffer.byteSize)
        assertTrue(buffer.eligible(2_000_000).isEmpty())

        val dependent = frame(3_000_000)
        buffer.add(dependent); assertErased(dependent)
        buffer.add(frame(500_000, true))
        assertEquals(listOf(500_000L), timestamps(buffer, 500_000))
    }

    @Test fun eventSnapshotExcludesFutureKeyframesAndDeltasWithoutDestroyingLaterHistory() {
        val buffer = ReplayBuffer()
        val frames = listOf(frame(1_000_000, true), frame(1_100_000), frame(2_000_000, true), frame(2_100_000))
        frames.forEach(buffer::add)
        assertTrue(buffer.eligible(500_000).isEmpty())
        assertEquals(listOf(1_000_000L, 1_100_000L), timestamps(buffer, 1_500_000))
        assertEquals(listOf(1_000_000L, 1_100_000L, 2_000_000L), timestamps(buffer, 2_000_000))
        assertEquals(frames.map(ReplayFrame::timestampUs), timestamps(buffer, 2_100_000))
        assertEquals(4 * FRAME_BYTES.toLong(), buffer.byteSize)
        assertTrue(frames.all { frame -> frame.bytes.any { it != 0.toByte() } })
    }

    @Test fun aFutureKeyframeCannotMakeAnOlderEventDecodableAfterItsGopExpired() {
        val buffer = ReplayBuffer()
        val oldKeyframe = frame(0, true)
        val oldDependent = frame(1_000_000)
        val futureKeyframe = frame(11_000_000, true)
        buffer.add(oldKeyframe); buffer.add(oldDependent); buffer.add(futureKeyframe)
        assertErased(oldKeyframe); assertErased(oldDependent)
        assertTrue(buffer.eligible(10_000_000).isEmpty())
        assertEquals(listOf(11_000_000L), timestamps(buffer, 11_000_000))
        assertTrue(futureKeyframe.bytes.any { it != 0.toByte() })
    }

    private fun frame(timestampUs: Long, keyframe: Boolean = false) = ReplayFrame(ByteArray(FRAME_BYTES) { 1 }, timestampUs, keyframe)
    private fun timestamps(buffer: ReplayBuffer, eventUs: Long) = buffer.eligible(eventUs).map(ReplayFrame::timestampUs)
    private fun assertErased(frame: ReplayFrame) = assertTrue("Discarded replay bytes must be erased", frame.bytes.all { it == 0.toByte() })

    companion object { private const val FRAME_BYTES = 64 * 1024 }
}
