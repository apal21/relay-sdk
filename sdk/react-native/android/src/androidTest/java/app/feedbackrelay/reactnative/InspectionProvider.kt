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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Only the test APK exports this provider, containing synthetic host-owned files. */
class InspectionProvider : ContentProvider() {
    private val contents = "Host-owned fixture\n"
    private lateinit var regular: File
    private lateinit var empty: File
    private var writer: ParcelFileDescriptor? = null
    private var closed = CountDownLatch(0)

    override fun onCreate(): Boolean {
        regular = File(requireNotNull(context).cacheDir, "inspection-host.txt").apply { writeText(contents) }
        empty = File(requireNotNull(context).cacheDir, "inspection-empty.txt").apply { writeBytes(byteArrayOf()) }
        return true
    }
    override fun getType(uri: Uri): String = "application/octet-stream"
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val size = when (uri.lastPathSegment) { "known-pipe", "regular" -> contents.toByteArray().size; "empty-pipe" -> 0; else -> null }
        return MatrixCursor(arrayOf(OpenableColumns.SIZE)).apply { addRow(arrayOf(size)) }
    }
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") throw FileNotFoundException("Read only test files.")
        return when (uri.lastPathSegment) {
            "regular" -> {
                closed = CountDownLatch(1)
                ParcelFileDescriptor.open(regular, ParcelFileDescriptor.MODE_READ_ONLY, Handler(Looper.getMainLooper())) { closed.countDown() }
            }
            "known-pipe", "empty-pipe" -> {
                writer?.close()
                val pipe = ParcelFileDescriptor.createPipe()
                writer = pipe[1]
                pipe[0] // The provider knows its size before producing any stream bytes.
            }
            else -> throw FileNotFoundException("Unknown test file.")
        }
    }
    override fun call(method: String, arg: String?, extras: Bundle?): Bundle = Bundle().apply {
        putBoolean("ok", when (method) {
            "filesIntact" -> regular.exists() && regular.readText() == contents && empty.exists() && empty.length() == 0L
            "regularClosed" -> closed.await(2, TimeUnit.SECONDS)
            "pipeClosed" -> {
                val handle = writer ?: error("No test pipe."); writer = null
                try { ParcelFileDescriptor.AutoCloseOutputStream(handle).use { it.write(1) }; false }
                catch (_: java.io.IOException) { true }
            }
            else -> false
        })
    }
    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
}
