package app.feedbackrelay.replay

/** Conservative rate control; elapsed capture cost is a budget hint, not CPU attribution. */
internal class ReplayAutoPolicy {
    var fps = 1
        private set
    private var healthy = 0

    fun update(pressure: Boolean, elevatedCpu: Boolean, frameMillis: Double, missed: Boolean) {
        val costCap = if (frameMillis > 0 && frameMillis.isFinite()) (50.0 / frameMillis).toInt().coerceIn(1, 5) else 1
        var cap = minOf(costCap, if (pressure) 1 else if (elevatedCpu) 2 else 5)
        if (missed) cap = minOf(cap, maxOf(1, fps - 1))
        when {
            cap < fps -> { fps = cap; healthy = 0 }
            pressure || elevatedCpu || missed || cap == fps -> healthy = 0
            ++healthy >= 3 -> { fps++; healthy = 0 }
        }
    }
}

/** Owned by the recorder lock. Leases copy bytes before the rolling buffer can erase them. */
internal class ReplayBuffer {
    private val frames = ArrayDeque<ReplayFrame>()
    var byteSize = 0L
        private set

    fun add(frame: ReplayFrame, maxBytes: Int = MAX_BYTES) {
        val budget = maxBytes.coerceIn(0, MAX_BYTES)
        if (frame.bytes.size > budget || (frames.isEmpty() && !frame.keyframe)) { frame.bytes.fill(0); trim(frame.timestampUs, budget); return }
        if (frames.lastOrNull()?.timestampUs?.let { frame.timestampUs <= it } == true) { frame.bytes.fill(0); return }
        frames.addLast(frame); byteSize += frame.bytes.size
        trim(frame.timestampUs, budget)
    }

    fun trim(nowUs: Long, maxBytes: Int = MAX_BYTES) {
        while (frames.isNotEmpty() && (frames.first().timestampUs < nowUs - HISTORY_US || byteSize > maxBytes.coerceIn(0, MAX_BYTES))) removeFirst()
        while (frames.firstOrNull()?.keyframe == false) removeFirst()
    }

    fun eligible(eventUs: Long): List<ReplayFrame> {
        trim(eventUs)
        return frames.filter { it.timestampUs <= eventUs }
    }

    fun clear() { while (frames.isNotEmpty()) removeFirst() }

    private fun removeFirst() { val frame = frames.removeFirst(); byteSize -= frame.bytes.size; frame.bytes.fill(0) }

    companion object {
        const val MAX_BYTES = 2 * 1024 * 1024
        const val HISTORY_US = 10_000_000L
    }
}
