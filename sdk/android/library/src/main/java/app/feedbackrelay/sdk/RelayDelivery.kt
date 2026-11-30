package app.feedbackrelay.sdk

import android.content.ContentResolver
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.InputStream
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.Locale
import java.text.SimpleDateFormat
import java.text.ParsePosition
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.Future

internal class RelayDeliveryError(val code: String, message: String) : IOException(message)

internal class RelayDelivery(private val configuration: RelayConfiguration, private val resolver: ContentResolver? = null) {
    private class Part(val name: String, val bytes: ByteArray, val filename: String? = null, val contentType: String? = null, val wipe: Boolean = false)
    private val endpoint: String
    private val worker = Executors.newFixedThreadPool(4) { task -> Thread(task, "RelayDelivery").apply { isDaemon = true } }

    init {
        val base = checkedUrl(configuration.baseUrl)
        require(base.userInfo == null && base.query == null && base.ref == null) { "baseUrl cannot contain credentials, a query, or a fragment." }
        require(configuration.teamId.isNotBlank() && configuration.teamId != "." && configuration.teamId != "..") { "teamId cannot be empty, '.' or '..'." }
        require(configuration.relayId.isNotBlank() && configuration.relayId != "." && configuration.relayId != ".." && configuration.relayId.length <= 128) { "relayId must contain 1–128 characters other than '.' or '..'." }
        require(JsonSnapshot.validUnicode(configuration.teamId) && JsonSnapshot.validUnicode(configuration.relayId)) { "teamId and relayId must contain valid Unicode." }
        require(configuration.publishableKey.isNotBlank() && configuration.publishableKey.none { it == '\r' || it == '\n' }) { "publishableKey must be a nonempty single line." }
        require(configuration.connectTimeoutMillis > 0 && configuration.readTimeoutMillis > 0) { "Timeouts must be positive." }
        endpoint = configuration.baseUrl.trimEnd('/') + "/v1/sdk/teams/${segment(configuration.teamId)}/relays/${segment(configuration.relayId)}"
    }

    fun shutdown() { worker.shutdownNow() }

    fun loadConfiguration(callback: (Result<RelayRuntimeConfiguration>) -> Unit): () -> Unit = execute(callback) { attempt ->
        try {
            request(URL(endpoint), attempt, null, 0, configuration.publishableKey, null,
                { RelayRuntimeConfiguration.fromJson(JSONObject(readResponse(it))) }, "GET")
        } catch (error: CancellationException) { throw error }
        catch (_: Exception) { throw RelayDeliveryError("configuration", "Could not load relay configuration. Please try again.") }
    }

    fun submit(envelope: RelayEnvelope, callback: (Result<RelayReceipt>) -> Unit): () -> Unit = execute(callback) { attempt ->
        deliver(endpoint, envelope, attempt)
    }

    fun prepareMultipart(value: RelayMultipart, limits: RelayUploadLimits?, callback: (Result<RelayMultipart>) -> Unit): () -> Unit =
        execute(callback, RelayMultipart::clear) { attempt -> prepareParts(value, limits, attempt) }

    private fun <T> execute(callback: (Result<T>) -> Unit, dispose: (T) -> Unit = {}, body: (Attempt) -> T): () -> Unit {
        val attempt = Attempt()
        try {
            attempt.attach(worker.submit {
                val result = try { Result.success(body(attempt)) }
                catch (_: CancellationException) { return@submit }
                catch (_: SocketTimeoutException) { Result.failure(RelayDeliveryError("delivery", "Sending timed out. Please try again.")) }
                catch (error: RelayDeliveryError) { Result.failure(error) }
                catch (_: Exception) { Result.failure(RelayDeliveryError("delivery", "Could not send data. Please try again.")) }
                try { attempt.check(); callback(result) } catch (_: CancellationException) { result.onSuccess(dispose) }
            })
        } catch (_: Exception) { callback(Result.failure(RelayDeliveryError("destroyed", "Relay delivery is no longer available."))) }
        return attempt::cancel
    }

    private fun deliver(endpoint: String, envelope: RelayEnvelope, attempt: Attempt): RelayReceipt {
        val metadata = envelope.toJson()
        if (JsonSnapshot.utf8(metadata.toString()).size > 128 * 1024) throw RelayDeliveryError("invalid-data", "Submission exceeds 128 KiB. Reduce the data and try again.")
        val parts = envelope.multipart?.let { value ->
            if (!value.prepared) throw RelayDeliveryError("configuration", "Prepare multipart data after loading this relay's settings.")
            value.parts.map { part -> when (part) {
                is RelayPart.Text -> Part(part.name, part.value.toByteArray(Charsets.UTF_8), wipe = true)
                is RelayPart.Binary -> Part(part.name, (part.source as RelaySource.Bytes).value, part.filename, part.contentType)
            } }.toMutableList()
        }
        try {
            val image = envelope.screenshot
            if (image != null) {
                if (image.byteSize > 8 * 1024 * 1024) throw RelayDeliveryError("screenshot-too-large", OVERSIZED_SCREENSHOT)
                val ticket = api("$endpoint/uploads", JSONObject().put("submissionId", envelope.submissionId).put("screenshot", metadata.getJSONObject("screenshot")), attempt)
                if (ticket.has("receipt")) return receipt(ticket, envelope.submissionId)
                val uploadId = requiredString(ticket, "uploadId")
                isoTimestamp(requiredString(ticket, "expiresAt"))
                val target = checkedUrl(requiredString(ticket, "url"))
                if (target.userInfo != null || target.ref != null) throw RelayDeliveryError("delivery", INVALID_RESPONSE)
                val fields = ticket.getJSONObject("fields")
                val parts = ArrayList<Pair<String, String>>()
                fields.keys().forEach { name ->
                    val value = fields.get(name)
                    if (name.isBlank() || name == "file" || !JsonSnapshot.validUnicode(name) || name.any { it == '\r' || it == '\n' || it == '"' || it == '\\' } || value !is String || !JsonSnapshot.validUnicode(value)) throw RelayDeliveryError("delivery", INVALID_RESPONSE)
                    parts.add(name to value)
                }
                val png = image.data
                try { upload(target, parts, png, attempt) } finally { png.fill(0) }
                metadata.put("uploadId", uploadId)
            }
            val response = if (parts == null) api(endpoint, metadata, attempt) else {
                val bytes = JsonSnapshot.utf8(metadata.toString())
                if (bytes.size > 128 * 1024) throw RelayDeliveryError("invalid-data", "Submission metadata exceeds 128 KiB.")
                parts.add(Part("_relay_metadata", bytes, contentType = "application/json", wipe = true))
                multipartRequest(URL(endpoint), parts, attempt, configuration.publishableKey) { JSONObject(readResponse(it)) }
            }
            return receipt(response, envelope.submissionId)
        } finally { parts?.filter(Part::wipe)?.forEach { it.bytes.fill(0) } }
    }

    private fun prepareParts(value: RelayMultipart, configuredLimits: RelayUploadLimits?, attempt: Attempt): RelayMultipart {
        val limits = configuredLimits ?: RelayUploadLimits()
        val files = value.parts.count { it is RelayPart.Binary }
        if (files > 0 && (limits.maxFiles == 0L || limits.maxFileBytes == 0L || limits.maxTotalFileBytes == 0L || files > limits.maxFiles))
            throw RelayDeliveryError("invalid-data", "Attachments exceed the file limits configured for this relay.")
        val result = ArrayList<RelayPart>(); var remaining = minOf(limits.maxTotalFileBytes, Int.MAX_VALUE.toLong() - 8)
        try {
            var knownRemaining = minOf(limits.maxTotalFileBytes, Int.MAX_VALUE.toLong() - 8)
            value.parts.filterIsInstance<RelayPart.Binary>().forEach { part ->
                attempt.check()
                val size = when (val source = part.source) {
                    is RelaySource.Bytes -> source.value.size.toLong()
                    is RelaySource.LocalFile -> {
                        if (!source.value.isFile) throw RelayDeliveryError("invalid-data", "Attachments must be readable regular files.")
                        source.value.length()
                    }
                    is RelaySource.ContentUri -> null
                }
                if (size != null) {
                    if (size < 0 || size > limits.maxFileBytes || size > knownRemaining) throw RelayDeliveryError("invalid-data", "Attachment bytes exceed this relay's file limits or the device's supported size.")
                    knownRemaining -= size
                }
            }
            for (part in value.parts) {
                attempt.check()
                when (part) {
                    is RelayPart.Text -> result.add(part)
                    is RelayPart.Binary -> {
                        val available = minOf(limits.maxFileBytes, remaining)
                        val bytes = readAttachment(part.source, available, attempt)
                        remaining -= bytes.size
                        result.add(part.copy(source = RelaySource.Bytes(bytes, part.source !is RelaySource.Bytes)))
                    }
                }
            }
            return RelayMultipart(result, prepared = true)
        } catch (error: Exception) {
            RelayMultipart(result, prepared = true).clear()
            if (error is CancellationException || error is RelayDeliveryError) throw error
            throw RelayDeliveryError("invalid-data", "Could not read an attachment. Keep files readable until the send completes.")
        } catch (_: OutOfMemoryError) {
            RelayMultipart(result, prepared = true).clear()
            throw RelayDeliveryError("invalid-data", "Attachment bytes exceed this device's available memory. Use a smaller file.")
        }
    }

    private fun readAttachment(source: RelaySource, available: Long, attempt: Attempt): ByteArray {
        attempt.check()
        if (source is RelaySource.Bytes) return source.value.also {
            if (it.size > available) throw RelayDeliveryError("invalid-data", "Attachment bytes exceed this relay's file limits.")
        }
        var signal: android.os.CancellationSignal? = null
        try {
            val input = when (source) {
                is RelaySource.LocalFile -> {
                    if (source.value.length() > available) throw RelayDeliveryError("invalid-data", "Attachment bytes exceed this relay's file limits or the device's supported size.")
                    FileInputStream(source.value)
                }
                is RelaySource.ContentUri -> {
                    val cancellation = android.os.CancellationSignal().also { signal = it; attempt.installSignal(it) }
                    val descriptor = resolver?.openAssetFileDescriptor(source.value, "r", cancellation) ?: throw IOException("Attachment unavailable")
                    try {
                        if (descriptor.length > available) throw RelayDeliveryError("invalid-data", "Attachment bytes exceed this relay's file limits.")
                        descriptor.createInputStream()
                    } catch (error: Exception) { runCatching { descriptor.close() }; throw error }
                }
                else -> throw IOException("Attachment unavailable")
            }
            return input.use {
                attempt.installInput(it)
                try {
                    val output = ByteArrayOutputStream(); val buffer = ByteArray(8192)
                    while (true) {
                        attempt.check(); val count = it.read(buffer); if (count < 0) break
                        if (count == 0) {
                            val next = it.read(); if (next < 0) break
                            if (output.size() + 1 > available) throw RelayDeliveryError("invalid-data", "Attachment bytes exceed this relay's file limits.")
                            output.write(next)
                        } else {
                            if (output.size().toLong() + count > available) throw RelayDeliveryError("invalid-data", "Attachment bytes exceed this relay's file limits.")
                            output.write(buffer, 0, count)
                        }
                    }
                    output.toByteArray()
                } finally { attempt.releaseInput(it) }
            }
        } finally { signal?.let(attempt::releaseSignal) }
    }

    private fun receipt(response: JSONObject, submissionId: String): RelayReceipt {
        val value = response.optJSONObject("receipt") ?: throw RelayDeliveryError("delivery", INVALID_RESPONSE)
        if (requiredString(value, "submissionId") != submissionId) throw RelayDeliveryError("delivery", INVALID_RESPONSE)
        return RelayReceipt(requiredString(value, "id"), submissionId, isoTimestamp(requiredString(value, "receivedAt")))
    }

    private fun api(url: String, body: JSONObject, attempt: Attempt): JSONObject {
        val bytes = JsonSnapshot.utf8(body.toString())
        if (bytes.size > 128 * 1024) throw RelayDeliveryError("invalid-data", "Submission exceeds 128 KiB. Reduce the data and try again.")
        return request(URL(url), attempt, "application/json", bytes.size.toLong(), configuration.publishableKey,
            { it.write(bytes) }, { JSONObject(readResponse(it)) })
    }

    private fun upload(target: URL, fields: List<Pair<String, String>>, png: ByteArray, attempt: Attempt) {
        val parts = fields.map { (name, value) -> Part(name, value.toByteArray(Charsets.UTF_8)) } + Part("file", png, "relay.png", "image/png")
        multipartRequest(target, parts, attempt, null) { Unit }
    }

    private fun <T> multipartRequest(target: URL, parts: List<Part>, attempt: Attempt, key: String?, receive: (HttpURLConnection) -> T): T {
        val boundary = "Relay-${UUID.randomUUID()}"
        val headers = parts.map { part -> buildString {
            append("--$boundary\r\nContent-Disposition: form-data; name=\"${part.name.replace("\"", "%22")}\"")
            part.filename?.let { append("; filename=\"${it.replace("\"", "%22")}\"") }
            append("\r\n"); part.contentType?.let { append("Content-Type: $it\r\n") }; append("\r\n")
        }.toByteArray(Charsets.UTF_8) }
        val suffix = "--$boundary--\r\n".toByteArray(Charsets.UTF_8)
        val size = suffix.size.toLong() + parts.indices.sumOf { headers[it].size.toLong() + parts[it].bytes.size + 2 }
        return request(target, attempt, "multipart/form-data; boundary=$boundary", size, key,
            { output ->
                for (index in parts.indices) {
                    attempt.check(); output.write(headers[index]); val bytes = parts[index].bytes; var offset = 0
                    while (offset < bytes.size) { attempt.check(); val count = minOf(16 * 1024, bytes.size - offset); output.write(bytes, offset, count); offset += count }
                    output.write(byteArrayOf(13, 10))
                }
                output.write(suffix)
            }, receive)
    }

    private fun <T> request(url: URL, attempt: Attempt, contentType: String?, size: Long, key: String?, write: ((OutputStream) -> Unit)?, receive: (HttpURLConnection) -> T, method: String = "POST"): T {
        attempt.check()
        val connection = url.openConnection() as HttpURLConnection
        attempt.install(connection)
        try {
            connection.requestMethod = method; connection.instanceFollowRedirects = false
            connection.connectTimeout = configuration.connectTimeoutMillis; connection.readTimeout = configuration.readTimeoutMillis
            connection.useCaches = false
            if (write != null) { connection.doOutput = true; connection.setFixedLengthStreamingMode(size) }
            if (contentType != null) connection.setRequestProperty("Content-Type", contentType)
            if (key != null) connection.setRequestProperty("X-Relay-Key", key)
            attempt.check(); if (write != null) connection.outputStream.use(write)
            attempt.check()
            val status = connection.responseCode
            if (status !in 200..299) throw RelayDeliveryError(if (status == 413 && key == null) "screenshot-too-large" else "delivery", when (status) {
                401, 403 -> "Relay delivery is not authorized. Check the team configuration."
                409 -> "This submission conflicts with an earlier request. Use the original data or a new submissionId."
                413 -> if (key == null) OVERSIZED_SCREENSHOT else "Submission exceeds 128 KiB. Reduce the data and try again."
                429 -> "Too many relay requests. Please try again later."
                else -> "Could not send data. Please try again."
            })
            attempt.check(); return receive(connection)
        } finally { attempt.release(connection); connection.disconnect() }
    }

    private fun readResponse(connection: HttpURLConnection): String = connection.inputStream.use { input ->
        val output = ByteArrayOutputStream(); val buffer = ByteArray(4096)
        while (true) { val count = input.read(buffer); if (count < 0) break; if (output.size() + count > 64 * 1024) throw RelayDeliveryError("delivery", INVALID_RESPONSE); output.write(buffer, 0, count) }
        output.toString("UTF-8")
    }

    private fun requiredString(value: JSONObject, key: String): String = (value.opt(key) as? String)?.takeIf { it.isNotBlank() } ?: throw RelayDeliveryError("delivery", INVALID_RESPONSE)

    private fun isoTimestamp(value: String): String {
        val match = ISO_TIMESTAMP.matchEntire(value) ?: throw RelayDeliveryError("delivery", INVALID_RESPONSE)
        val fraction = match.groupValues[2].take(3).padEnd(3, '0')
        val normalized = match.groupValues[1].replace('t', 'T') + "." + fraction + match.groupValues[3].replace('z', 'Z')
        val position = ParsePosition(0)
        val parser = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.ROOT).apply { isLenient = false }
        if (parser.parse(normalized, position) == null || position.index != normalized.length) throw RelayDeliveryError("delivery", INVALID_RESPONSE)
        return value
    }

    private class Attempt {
        private val lock = Any()
        private var cancelled = false
        private var connection: HttpURLConnection? = null
        private var future: Future<*>? = null
        private var input: InputStream? = null
        private var signal: android.os.CancellationSignal? = null
        fun check() { synchronized(lock) { if (cancelled || Thread.currentThread().isInterrupted) throw CancellationException() } }
        fun install(value: HttpURLConnection) { synchronized(lock) { check(); connection = value } }
        fun release(value: HttpURLConnection) { synchronized(lock) { if (connection === value) connection = null } }
        fun attach(value: Future<*>) { val cancel = synchronized(lock) { if (cancelled) true else { future = value; false } }; if (cancel) value.cancel(true) }
        fun installInput(value: InputStream) { synchronized(lock) { check(); input = value } }
        fun releaseInput(value: InputStream) { synchronized(lock) { if (input === value) input = null } }
        fun installSignal(value: android.os.CancellationSignal) { synchronized(lock) { check(); signal = value } }
        fun releaseSignal(value: android.os.CancellationSignal) { synchronized(lock) { if (signal === value) signal = null } }
        fun cancel() {
            val activeSignal = synchronized(lock) { cancelled = true; signal }
            runCatching { activeSignal?.cancel() }
            val current = synchronized(lock) { Triple(connection, future, input) }
            current.second?.cancel(true); runCatching { current.third?.close() }; current.first?.disconnect()
        }
    }

    companion object {
        private const val INVALID_RESPONSE = "Relay service returned an invalid response. Please try again."
        internal const val OVERSIZED_SCREENSHOT = "Screenshot exceeds 8 MiB. Retry with screenshotEnabled: false and the same submissionId."
        private val ISO_TIMESTAMP = Regex("^(\\d{4}-\\d{2}-\\d{2}[Tt]\\d{2}:\\d{2}:\\d{2})(?:\\.(\\d{1,9}))?([Zz]|[+-]\\d{2}:\\d{2})$")
        private fun segment(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
        private fun checkedUrl(value: String): URL {
            require(JsonSnapshot.validUnicode(value)) { "Delivery URLs must contain valid Unicode." }
            val uri = URI(value)
            require((uri.scheme.equals("https", ignoreCase = true) || uri.scheme.equals("http", ignoreCase = true)) && !uri.host.isNullOrBlank()) { "Delivery requires an absolute HTTP(S) URL." }
            return uri.toURL()
        }
    }
}
