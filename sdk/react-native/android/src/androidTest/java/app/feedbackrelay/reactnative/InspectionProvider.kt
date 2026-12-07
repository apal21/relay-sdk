package app.feedbackrelay.reactnative

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Exported only by the test APK; every byte is a synthetic host-owned fixture. */
class InspectionProvider : ContentProvider() {
    private val contents = "Host-owned fixture\n".toByteArray()
    private lateinit var regular: File
    private lateinit var empty: File
    private lateinit var large: File
    private var closed = CountDownLatch(0)
    private var pipeDone = CountDownLatch(0)
    @Volatile private var pipeReaderClosed = false
    private var blockedOpened = CountDownLatch(1)
    private var blockedRelease = CountDownLatch(1)
    private var blockedDone = CountDownLatch(1)
    @Volatile private var blockedReaderClosed = false
    private val opens = ConcurrentHashMap<String, AtomicInteger>()
    private val writers = mutableListOf<ParcelFileDescriptor.AutoCloseOutputStream>()

    override fun onCreate(): Boolean {
        val cache = requireNotNull(context).cacheDir
        regular = File(cache, "inspection-host.txt").apply { writeBytes(contents) }
        empty = File(cache, "inspection-empty.txt").apply { writeBytes(byteArrayOf()) }
        large = File(cache, "inspection-large.bin").apply { writeBytes(ByteArray(256 * 1024) { (it % 251).toByte() }) }
        return true
    }
    override fun getType(uri: Uri): String = "application/octet-stream"
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val size: Long? = when (uri.lastPathSegment) {
            "known-pipe", "regular", "blocked", "wrong-size" -> contents.size.toLong()
            "empty-pipe", "empty" -> 0L
            "large" -> large.length()
            else -> null
        }
        return MatrixCursor(arrayOf(OpenableColumns.SIZE)).apply { addRow(arrayOf<Any?>(size)) }
    }
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") throw FileNotFoundException("Read-only test files.")
        val path = uri.lastPathSegment ?: throw FileNotFoundException("No fixture path.")
        opens.getOrPut(path) { AtomicInteger() }.incrementAndGet()
        return when (path) {
            "regular", "empty", "large" -> {
                val readerClosed = CountDownLatch(1); closed = readerClosed
                val source = when (path) { "regular" -> regular; "empty" -> empty; else -> large }
                ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY, Handler(Looper.getMainLooper())) { readerClosed.countDown() }
            }
            "known-pipe", "empty-pipe", "unknown-size", "wrong-size", "blocked" -> pipe(path)
            else -> throw FileNotFoundException("Unknown test file.")
        }
    }
    private fun pipe(path: String): ParcelFileDescriptor {
        val handles = ParcelFileDescriptor.createPipe()
        val output = ParcelFileDescriptor.AutoCloseOutputStream(handles[1])
        synchronized(writers) { writers.add(output) }
        val done = CountDownLatch(1)
        val release = blockedRelease; val blockedCompletion = blockedDone
        if (path == "blocked") blockedOpened.countDown()
        else { pipeDone = done; pipeReaderClosed = false }
        Thread({
            var readerClosed = false
            try {
                if (path == "blocked") check(release.await(15, TimeUnit.SECONDS))
                else Thread.sleep(150) // Known length does not imply available() is already positive.
                val bytes = when (path) {
                    "empty-pipe" -> byteArrayOf(1) // Inspection must close its zero-length descriptor before this probe.
                    "wrong-size" -> contents + byteArrayOf(1)
                    else -> contents
                }
                output.write(bytes)
            } catch (_: java.io.IOException) { readerClosed = true }
            catch (_: Exception) { /* Test teardown can interrupt the synthetic producer. */ }
            finally {
                runCatching { output.close() }
                synchronized(writers) { writers.remove(output) }
                if (path == "blocked") { blockedReaderClosed = readerClosed; blockedCompletion.countDown() }
                else { pipeReaderClosed = readerClosed; done.countDown() }
            }
        }, "RelayFixturePipe").apply { isDaemon = true; start() }
        return handles[0]
    }
    override fun call(method: String, arg: String?, extras: Bundle?): Bundle = Bundle().apply {
        when (method) {
            "stats" -> putInt("opens", opens[arg]?.get() ?: 0)
            "resetTransport" -> {
                blockedRelease.countDown()
                synchronized(writers) { writers.toList().forEach { runCatching { it.close() } }; writers.clear() }
                opens.clear(); blockedOpened = CountDownLatch(1); blockedRelease = CountDownLatch(1)
                blockedDone = CountDownLatch(1); blockedReaderClosed = false
                putBoolean("ok", true)
            }
            "awaitBlocked" -> putBoolean("ok", blockedOpened.await(5, TimeUnit.SECONDS))
            "releaseBlocked" -> { blockedRelease.countDown(); putBoolean("ok", true) }
            "blockedClosed" -> putBoolean("ok", blockedDone.await(5, TimeUnit.SECONDS) && blockedReaderClosed)
            "filesIntact" -> putBoolean("ok", regular.exists() && regular.readBytes().contentEquals(contents) && empty.exists() && empty.length() == 0L && large.length() == 256 * 1024L)
            "regularClosed" -> putBoolean("ok", closed.await(2, TimeUnit.SECONDS))
            "pipeClosed" -> putBoolean("ok", pipeDone.await(2, TimeUnit.SECONDS) && pipeReaderClosed)
            else -> putBoolean("ok", false)
        }
    }
    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
}
