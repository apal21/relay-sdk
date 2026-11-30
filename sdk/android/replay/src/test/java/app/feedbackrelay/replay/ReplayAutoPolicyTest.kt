package app.feedbackrelay.replay

import org.junit.Assert.*
import org.junit.Test

class ReplayAutoPolicyTest {
    @Test fun increasesRequireThreeHealthyEvaluationsAndOnlyAdvanceOneStep() {
        val policy = ReplayAutoPolicy()
        assertEquals(1, policy.fps)
        repeat(2) { policy.update(false, false, 5.0, false); assertEquals(1, policy.fps) }
        policy.update(false, false, 5.0, false); assertEquals(2, policy.fps)
        repeat(2) { policy.update(false, false, 5.0, false); assertEquals(2, policy.fps) }
        policy.update(false, false, 5.0, false); assertEquals(3, policy.fps)
    }

    @Test fun devicePressureImmediatelyFallsToOneAndRequiresFreshRecovery() {
        val policy = fastPolicy()
        policy.update(true, false, 5.0, false)
        assertEquals(1, policy.fps)
        repeat(2) { policy.update(false, false, 5.0, false); assertEquals(1, policy.fps) }
        policy.update(false, false, 5.0, false); assertEquals(2, policy.fps)
    }

    @Test fun elevatedAppCpuCapsAtTwoWithoutEncouragingAnIncrease() {
        val policy = fastPolicy()
        repeat(4) { policy.update(false, true, 5.0, false); assertEquals(2, policy.fps) }
        val slow = ReplayAutoPolicy()
        repeat(4) { slow.update(false, true, 5.0, false); assertEquals(1, slow.fps) }
    }

    @Test fun measuredCaptureCostStaysWithinFiftyMillisecondsPerSecondWhenPossible() {
        val policy = fastPolicy()
        policy.update(false, false, 20.0, false)
        assertTrue(policy.fps * 20 <= 50)
        repeat(9) { policy.update(false, false, 20.0, false); assertTrue(policy.fps * 20 <= 50) }
        policy.update(false, false, 100.0, false)
        assertEquals("Recording never selects a zero FPS mode", 1, policy.fps)
    }

    @Test fun missedWorkOrLateSchedulingDropsImmediatelyAndResetsRecovery() {
        val policy = fastPolicy()
        policy.update(false, false, 5.0, true); assertEquals(4, policy.fps)
        repeat(2) { policy.update(false, false, 5.0, false); assertEquals(4, policy.fps) }
        policy.update(false, false, 5.0, true); assertEquals(3, policy.fps)
        repeat(3) { policy.update(false, false, 5.0, false) }; assertEquals(4, policy.fps)
    }

    @Test fun missingCostDataNeverCausesAnAggressiveIncrease() {
        val policy = ReplayAutoPolicy()
        listOf(0.0, Double.NaN, Double.POSITIVE_INFINITY).forEach { cost ->
            repeat(3) { policy.update(false, false, cost, false); assertEquals(1, policy.fps) }
        }
    }

    private fun fastPolicy() = ReplayAutoPolicy().apply { repeat(12) { update(false, false, 5.0, false) }; assertEquals(5, fps) }
}
