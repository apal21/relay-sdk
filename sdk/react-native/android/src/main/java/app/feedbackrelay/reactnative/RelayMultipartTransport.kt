package app.feedbackrelay.reactnative

import android.content.Context
import android.net.Uri
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import com.facebook.react.bridge.Promise
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.Dispatcher
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Multipart only. Reopening each source makes native connection recovery safe. */
internal class RelayMultipartTransport(
    private val context: Context,
    client: OkHttpClient = OkHttpClientProvider.getOkHttpClient(),
) {
    // Keep SDK dispatch independent of host queue limits; reuse its executor.
    private val client = client.newBuilder()
        .dispatcher(Dispatcher(client.dispatcher.executorService).apply {
            maxRequests = 8
            maxRequestsPerHost = 8
        })
        .cookieJar(CookieJar.NO_COOKIES).cache(null)
        .followRedirects(false).followSslRedirects(false)
        .authenticator(Authenticator.NONE)
        .callTimeout(30, TimeUnit.SECONDS).build()
    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private val jobs = mutableMapOf<String, Job>()
    private var invalidated = false
    private var whenIdle: (() -> Unit)? = null

    private class Job(val id: String, val promise: Promise) {
        val signal = CancellationSignal()
        @Volatile var cancelled = false
        var call: Call? = null
        var timeout: Runnable? = null
        var input: InputStream? = null
    }

    fun start(optionsJson: String, promise: Promise) {
        var owner: Job? = null
        try {
            // Covers 1,000 escaped 8,192-unit URIs, encoded filenames and metadata.
            require(optionsJson.length <= 64 * 1024 * 1024 && optionsJson.toByteArray(Charsets.UTF_8).size <= 64 * 1024 * 1024)
            val options = JSONObject(optionsJson)
            val id = options.getString("requestId"); require(UUID.fromString(id).toString().equals(id, true))
            val timeout = options.getInt("timeoutMs"); require(timeout in 1..30_000)
            val url = options.getString("url").toHttpUrl()
            require(url.username.isEmpty() && url.password.isEmpty() && url.fragment == null)
            val job = Job(id, promise)
            synchronized(lock) {
                check(!invalidated && !jobs.containsKey(id))
                if (jobs.size >= 8) { quietly { promise.reject("E_BUSY", "Relay uploads are busy.") }; return }
                jobs[id] = job; owner = job
            }
            val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
            val parts = options.getJSONArray("parts"); require(parts.length() in 1..1001)
            for (index in 0 until parts.length()) {
                val part = parts.getJSONArray(index); require(part.length() == 2)
                val name = part.getString(0)
                require(name.toByteArray(Charsets.UTF_8).size <= 128 && name.none { it == '\r' || it == '\n' || it == '\u0000' })
                val value = part.get(1)
                if (value is String) multipart.addFormDataPart(name, value)
                else {
                    require(value is JSONObject)
                    val filename = value.getString("name")
                    require(filename.toByteArray(Charsets.UTF_8).size <= 765 && filename.none { it == '\r' || it == '\n' || it == '\u0000' })
                    multipart.addFormDataPart(name, filename, fileBody(value, job))
                }
            }
            val request = Request.Builder().url(url).post(multipart.build())
            val headers = options.getJSONObject("headers"); require(headers.length() <= 32)
            for (name in headers.keys()) {
                require(name.lowercase() !in forbiddenHeaders)
                val value = headers.get(name); require(value is String)
                request.header(name, value)
            }
            val call = client.newCall(request.build()); job.call = call
            call.timeout().timeout(timeout.toLong(), TimeUnit.MILLISECONDS)
            job.timeout = Runnable { cancel(job.id) }.also { main.postDelayed(it, timeout.toLong()) }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, error: IOException) { finish(job, null) }
                override fun onResponse(call: Call, response: Response) {
                    val result = try {
                        response.use {
                            val source = it.body?.source()
                            source?.request(65_537)
                            require(source == null || source.buffer.size <= 65_536)
                            JSONObject().put("status", it.code).put("body", source?.readUtf8() ?: "")
                                .put("protocol", it.protocol.toString()).toString()
                        }
                    } catch (_: Exception) { null }
                    finish(job, result)
                }
            })
        } catch (_: Exception) {
            val job = owner
            if (job == null) quietly { promise.reject("E_RELAY", "Could not prepare Relay multipart upload.") }
            else finish(job, null)
        }
    }

    private fun fileBody(value: JSONObject, job: Job): RequestBody {
        val uri = Uri.parse(value.getString("uri"))
        require(uri.toString().length <= 8192 && uri.fragment == null)
        require(uri.scheme == "content" || uri.scheme == "file" && uri.query == null && (uri.authority.isNullOrEmpty() || uri.authority == "localhost"))
        val size = value.get("byteSize"); require(size is Number)
        val bytes = size.toDouble(); require(bytes.isFinite() && bytes >= 0 && bytes <= 9_007_199_254_740_991.0 && bytes % 1.0 == 0.0)
        val length = bytes.toLong()
        val type = value.getString("type").toMediaType()
        return object : RequestBody() {
            override fun contentType() = type
            override fun contentLength() = length
            override fun writeTo(sink: BufferedSink) {
                try {
                    checkActive(job)
                    if (uri.scheme == "file") {
                        val file = File(requireNotNull(uri.path)); require(file.isFile && file.length() == length)
                        file.inputStream().use { copy(it, sink, length, job) }
                    } else context.contentResolver.openAssetFileDescriptor(uri, "r", job.signal)?.use { descriptor ->
                        val known = when {
                            descriptor.declaredLength >= 0 -> descriptor.declaredLength
                            descriptor.parcelFileDescriptor.statSize >= descriptor.startOffset -> descriptor.parcelFileDescriptor.statSize - descriptor.startOffset
                            else -> context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null, job.signal)?.use { cursor ->
                                val column = cursor.getColumnIndex(OpenableColumns.SIZE)
                                if (cursor.moveToFirst() && column >= 0 && !cursor.isNull(column)) cursor.getLong(column) else -1
                            } ?: -1
                        }
                        require(known == length)
                        descriptor.createInputStream().use { copy(it, sink, length, job) }
                    } ?: throw IOException("Relay attachment is unavailable.")
                } catch (error: IOException) { throw error }
                catch (_: Exception) { throw IOException("Could not read Relay attachment.") }
            }
        }
    }

    private fun copy(input: InputStream, sink: BufferedSink, length: Long, job: Job) {
        synchronized(job) { checkActive(job); check(job.input == null); job.input = input }
        try {
            val buffer = ByteArray(8192); var count = 0L
            while (true) {
                checkActive(job)
                val read = input.read(buffer)
                if (read < 0) break
                if (read == 0 || read > length - count) throw IOException("Relay attachment length changed.")
                sink.write(buffer, 0, read); count += read
            }
            if (count != length) throw IOException("Relay attachment length changed.")
        } finally { synchronized(job) { if (job.input === input) job.input = null } }
    }

    fun cancel(id: String) {
        val job = synchronized(lock) { jobs[id] } ?: return
        val input = synchronized(job) { if (job.cancelled) return; job.cancelled = true; job.input.also { job.input = null } }
        job.call?.cancel()
        // A provider's close/cancellation can block; never run it on the UI thread.
        quietly { client.dispatcher.executorService.execute { quietly { job.signal.cancel() } } }
        if (input != null) quietly { client.dispatcher.executorService.execute { quietly { input.close() } } }
    }

    fun invalidate(onIdle: () -> Unit = {}) {
        val ids = synchronized(lock) { if (invalidated) return; invalidated = true; whenIdle = onIdle; jobs.keys.toList() }
        ids.forEach(::cancel)
        if (ids.isEmpty()) { synchronized(lock) { whenIdle = null }; quietly(onIdle) }
    }

    private fun finish(job: Job, response: String?) {
        val idle = synchronized(lock) {
            if (jobs[job.id] !== job) return
            jobs.remove(job.id)
            if (jobs.isEmpty()) whenIdle.also { whenIdle = null } else null
        }
        job.timeout?.let(main::removeCallbacks); job.timeout = null
        quietly {
            if (response != null && !job.cancelled) job.promise.resolve(response)
            else job.promise.reject(if (job.cancelled) "E_CANCELLED" else "E_RELAY", "Could not complete Relay multipart upload.")
        }
        if (idle != null) quietly(idle)
    }

    private fun checkActive(job: Job) { if (job.cancelled) throw IOException("Relay upload was cancelled.") }
    private inline fun quietly(action: () -> Unit) { try { action() } catch (_: Exception) {} }
    private companion object {
        val forbiddenHeaders = setOf("authorization", "proxy-authorization", "cookie", "content-type", "content-length", "transfer-encoding", "expect", "connection", "host")
    }
}
