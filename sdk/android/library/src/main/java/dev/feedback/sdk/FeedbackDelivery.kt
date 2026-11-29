package dev.feedback.sdk

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.Future

/** No automatic retries: every UI retry receives a new attempt and preserves the report ID. */
internal class FeedbackDelivery(private val configuration: FeedbackDeliveryConfiguration) {
    private val endpoint: String
    private val worker = Executors.newSingleThreadExecutor { task -> Thread(task, "FeedbackDelivery").apply { isDaemon = true } }

    init {
        val base = checkedUrl(configuration.baseUrl)
        require(base.userInfo == null && base.query == null && base.ref == null) { "Delivery baseUrl cannot contain credentials, a query, or a fragment." }
        require(configuration.projectId.isNotBlank() && configuration.triggerId.isNotBlank()) { "Delivery projectId and triggerId are required." }
        require(configuration.publishableKey.isNotBlank() && configuration.publishableKey.none { it == '\r' || it == '\n' }) { "Delivery publishableKey is required and must be a single line." }
        require(configuration.connectTimeoutMillis > 0 && configuration.readTimeoutMillis > 0) { "Delivery timeouts must be positive." }
        fun segment(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
        endpoint = configuration.baseUrl.trimEnd('/') + "/v1/sdk/projects/${segment(configuration.projectId)}/triggers/${segment(configuration.triggerId)}"
    }

    fun submit(report: FeedbackReport, completion: FeedbackCompletion) {
        val attempt = Attempt()
        completion.onCancel(attempt::cancel)
        try {
            attempt.attach(worker.submit {
                try {
                    deliver(report, attempt)
                    attempt.check()
                    completion.success()
                } catch (_: CancellationException) {
                    // The completion is already cancelled, so the dismissed form is never updated.
                } catch (_: SocketTimeoutException) {
                    completion.failure("Submission timed out. Please try again.")
                } catch (error: DeliveryError) {
                    completion.failure(error.message!!)
                } catch (_: Exception) {
                    completion.failure("Could not submit feedback. Please try again.")
                }
            })
        } catch (_: Exception) {
            completion.failure("Feedback delivery is no longer available.")
        }
    }

    fun shutdown() { worker.shutdownNow() }

    fun loadConfiguration(completion: (Result<FeedbackRuntimeConfiguration>) -> Unit): () -> Unit {
        val attempt = Attempt()
        try {
            attempt.attach(worker.submit {
                val result = try {
                    Result.success(request(URL(endpoint), attempt, null, 0, configuration.publishableKey,
                        write = null, receive = { FeedbackRuntimeConfiguration.fromJson(JSONObject(readResponse(it, 16 * 1024))) }, method = "GET"))
                } catch (_: Exception) { Result.failure(IOException("Could not load feedback configuration. Please try again.")) }
                try {
                    attempt.check()
                    completion(result)
                } catch (_: CancellationException) {
                    // The owner settles its waiting callers during shutdown.
                }
            })
        } catch (_: Exception) { completion(Result.failure(IOException("Feedback configuration is no longer available."))) }
        return attempt::cancel
    }

    private fun deliver(report: FeedbackReport, attempt: Attempt) {
        val metadata = report.toJson()
        val image = report.screenshot
        if (image != null) {
            if (image.byteSize > 8 * 1024 * 1024) throw DeliveryError("Screenshot too large. Remove it and try again.")
            val ticket = api("uploads", JSONObject().put("reportId", report.id).put("screenshot", metadata.getJSONObject("screenshot")), attempt)
            if (ticket.has("receipt")) { validateReceipt(ticket, report.id); return }
            val uploadId = requiredString(ticket, "uploadId")
            val target = checkedUrl(ticket.getString("url"))
            if (target.userInfo != null || target.ref != null) throw DeliveryError(INVALID_RESPONSE)
            val fields = ticket.getJSONObject("fields")
            val parts = ArrayList<Pair<String, String>>()
            val names = fields.keys()
            while (names.hasNext()) {
                val name = names.next()
                val value = fields.get(name)
                if (name.isBlank() || name == "file" || name.any { it == '\r' || it == '\n' || it == '"' || it == '\\' } || value !is String) throw DeliveryError(INVALID_RESPONSE)
                parts.add(name to value)
            }
            val png = image.data
            try { upload(target, parts, png, attempt) } finally { png.fill(0) }
            metadata.put("uploadId", uploadId)
        }
        validateReceipt(api("", metadata, attempt), report.id)
    }

    private fun validateReceipt(response: JSONObject, reportId: String) {
        val receipt = response.optJSONObject("receipt") ?: throw DeliveryError(INVALID_RESPONSE)
        if (requiredString(receipt, "reportId") != reportId) {
            throw DeliveryError(INVALID_RESPONSE)
        }
        requiredString(receipt, "eventId"); requiredString(receipt, "receivedAt")
    }

    private fun api(path: String, body: JSONObject, attempt: Attempt): JSONObject {
        val bytes = body.toString().toByteArray(Charsets.UTF_8)
        return request(URL(endpoint + if (path.isEmpty()) "" else "/$path"), attempt, "application/json", bytes.size.toLong(), configuration.publishableKey,
            write = { it.write(bytes) }, receive = { connection -> JSONObject(readResponse(connection)) })
    }

    private fun upload(target: URL, fields: List<Pair<String, String>>, png: ByteArray, attempt: Attempt) {
        val boundary = "Feedback-${UUID.randomUUID()}"
        val prefix = buildString {
            fields.forEach { (name, value) ->
                append("--$boundary\r\nContent-Disposition: form-data; name=\"$name\"\r\n\r\n$value\r\n")
            }
            append("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"feedback.png\"\r\nContent-Type: image/png\r\n\r\n")
        }.toByteArray(Charsets.UTF_8)
        val suffix = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
        request(target, attempt, "multipart/form-data; boundary=$boundary", prefix.size.toLong() + png.size + suffix.size, null,
            write = { output ->
                output.write(prefix)
                var offset = 0
                while (offset < png.size) {
                    attempt.check()
                    val size = minOf(16 * 1024, png.size - offset)
                    output.write(png, offset, size); offset += size
                }
                output.write(suffix)
            }, receive = { Unit })
    }

    private fun <T> request(url: URL, attempt: Attempt, contentType: String?, size: Long, key: String?,
                            write: ((OutputStream) -> Unit)?, receive: (HttpURLConnection) -> T, method: String = "POST"): T {
        attempt.check()
        val connection = url.openConnection() as HttpURLConnection
        attempt.install(connection)
        try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.connectTimeout = configuration.connectTimeoutMillis
            connection.readTimeout = configuration.readTimeoutMillis
            connection.useCaches = false
            if (write != null) {
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(size)
            }
            if (contentType != null) connection.setRequestProperty("Content-Type", contentType)
            if (key != null) connection.setRequestProperty("X-Feedback-Key", key)
            attempt.check()
            if (write != null) connection.outputStream.use(write)
            attempt.check()
            val status = connection.responseCode
            if (status !in 200..299) throw DeliveryError(when (status) {
                401, 403 -> "Feedback delivery is not authorized. Check the project configuration."
                409 -> "Feedback could not be accepted. Please close this draft and try again."
                413 -> if (key == null) "Screenshot too large. Remove it and try again." else "Feedback report is too large. Please shorten it and try again."
                429 -> "Too many feedback requests. Please try again later."
                else -> "Could not submit feedback. Please try again."
            })
            attempt.check()
            return receive(connection)
        } finally {
            attempt.release(connection)
            connection.disconnect()
        }
    }

    private fun readResponse(connection: HttpURLConnection, limit: Int = 256 * 1024): String = connection.inputStream.use { input ->
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            if (output.size() + count > limit) throw DeliveryError(INVALID_RESPONSE)
            output.write(buffer, 0, count)
        }
        output.toString("UTF-8")
    }

    private class DeliveryError(message: String) : IOException(message)

    private fun requiredString(value: JSONObject, key: String): String =
        (value.opt(key) as? String)?.takeIf { it.isNotBlank() } ?: throw DeliveryError(INVALID_RESPONSE)

    private class Attempt {
        private val lock = Any()
        private var cancelled = false
        private var connection: HttpURLConnection? = null
        private var future: Future<*>? = null

        fun check() { synchronized(lock) { if (cancelled || Thread.currentThread().isInterrupted) throw CancellationException() } }
        fun install(value: HttpURLConnection) { synchronized(lock) { check(); connection = value } }
        fun release(value: HttpURLConnection) { synchronized(lock) { if (connection === value) connection = null } }
        fun attach(value: Future<*>) {
            val cancel = synchronized(lock) { if (cancelled) true else { future = value; false } }
            if (cancel) value.cancel(true)
        }
        fun cancel() {
            val current = synchronized(lock) { cancelled = true; connection to future }
            current.second?.cancel(true)
            current.first?.disconnect()
        }
    }

    companion object {
        private const val INVALID_RESPONSE = "Feedback service returned an invalid response. Please try again."
        private fun checkedUrl(value: String): URL {
            val uri = URI(value)
            require((uri.scheme == "https" || uri.scheme == "http") && !uri.host.isNullOrBlank()) { "Delivery requires an absolute HTTP(S) URL." }
            return uri.toURL()
        }
    }
}
