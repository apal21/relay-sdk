package app.feedbackrelay.example

import android.content.ContentProvider
import android.content.ContentValues
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.SystemClock
import java.io.FileNotFoundException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Debug-only attachment fixture whose opens require provider cancellation to finish. */
class BlockingAttachmentProvider : ContentProvider() {
    class Probe(expected: Int) {
        val opened = CountDownLatch(expected)
        val cancelled = CountDownLatch(expected)
        val finished = CountDownLatch(expected)
        val opens = AtomicInteger()
        val cancellationSignals = AtomicInteger()
        val fallbacks = AtomicInteger()
        val deletes = AtomicInteger()
        private val released = AtomicBoolean(false)
        private val gates = CopyOnWriteArrayList<CountDownLatch>()

        internal fun register(gate: CountDownLatch) {
            gates.add(gate)
            if (released.get()) gate.countDown()
        }
        internal fun remove(gate: CountDownLatch) { gates.remove(gate) }
        fun release() { released.set(true); gates.forEach(CountDownLatch::countDown) }
    }

    override fun onCreate() = true
    override fun getType(uri: Uri) = "application/octet-stream"
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int { probe.deletes.incrementAndGet(); return 0 }

    // ContentResolver routes read-only content URIs through typed opens.
    override fun openTypedAssetFile(uri: Uri, mimeTypeFilter: String, opts: Bundle?, signal: CancellationSignal?): AssetFileDescriptor =
        openAssetFile(uri, "r", signal)

    override fun openAssetFile(uri: Uri, mode: String, signal: CancellationSignal?): AssetFileDescriptor {
        val current = probe
        val gate = CountDownLatch(1)
        current.register(gate)
        current.opens.incrementAndGet()
        signal?.setOnCancelListener {
            current.cancellationSignals.incrementAndGet()
            current.cancelled.countDown()
            gate.countDown()
        }
        current.opened.countDown()
        var interrupted = false
        try {
            val deadline = SystemClock.uptimeMillis() + 10_000
            while (gate.count > 0) {
                val remaining = deadline - SystemClock.uptimeMillis()
                if (remaining <= 0) { current.fallbacks.incrementAndGet(); break }
                // A remote provider need not observe interruption of the caller's worker.
                try { gate.await(remaining, TimeUnit.MILLISECONDS) }
                catch (_: InterruptedException) { interrupted = true }
            }
            signal?.throwIfCanceled()
            throw FileNotFoundException("Debug attachment was released without cancellation.")
        } finally {
            signal?.setOnCancelListener(null)
            current.remove(gate)
            current.finished.countDown()
            if (interrupted) Thread.currentThread().interrupt()
        }
    }

    companion object {
        @Volatile private var probe = Probe(0)
        fun reset(expected: Int): Probe {
            probe.release()
            return Probe(expected).also { probe = it }
        }
    }
}
