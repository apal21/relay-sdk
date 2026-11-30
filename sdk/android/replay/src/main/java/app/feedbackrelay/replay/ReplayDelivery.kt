package app.feedbackrelay.replay

import app.feedbackrelay.sdk.RelayReplayDestination
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.util.UUID

/** The event has already been accepted. Failures here never change its receipt. */
internal class ReplayDelivery(private val destination: RelayReplayDestination) {
    private val endpoint = destination.baseUrl.trimEnd('/') + "/v1/sdk/teams/${segment(destination.teamId)}/relays/${segment(destination.relayId)}/replays"

    fun send(submissionId: String, media: RelayReplayMedia, job: ReplayJob) {
        job.check()
        val body = JSONObject().put("protocolVersion", 1).put("submissionId", submissionId)
        if (media.file == null) body.put("omitted", media.omitted ?: "no-history")
        else body.put("video", JSONObject().put("mimeType", "video/mp4").put("byteSize", media.file.length())
            .put("width", media.width).put("height", media.height).put("durationMs", media.durationMs)
            .put("startedBeforeEventMs", media.startedBeforeEventMs).put("endedBeforeEventMs", media.endedBeforeEventMs))
        val ticket = api(endpoint, body, job)
        val id = string(ticket, "id")
        if (status(ticket) != "pending") return
        val upload = ticket.getJSONObject("upload")
        val target = checkedUrl(string(upload, "url"))
        val fields = upload.getJSONObject("fields")
        require(fields.length() <= 64 && media.file != null)
        val values = fields.keys().asSequence().map { name ->
            val value = fields.get(name)
            require(name.isNotBlank() && name != "file" && name.none { it == '\r' || it == '\n' || it == '"' || it == '\\' || it == '\u0000' } && validUnicode(name))
            require(value is String && validUnicode(value)); name to value
        }.toList()
        upload(target, values, media.file, job)
        val complete = api("$endpoint/${segment(id)}/complete", JSONObject(), job)
        require(string(complete, "id") == id && status(complete) == "ready") { "Invalid replay completion acknowledgement" }
    }

    private fun api(url: String, body: JSONObject, job: ReplayJob): JSONObject {
        val bytes = body.toString().toByteArray(Charsets.UTF_8)
        require(bytes.size <= 128 * 1024)
        return request(checkedUrl(url), "application/json", bytes.size.toLong(), destination.publishableKey, job, { it.write(bytes) }) { connection ->
            connection.inputStream.use { input ->
                job.input = input; job.check()
                try {
                    val output = ByteArrayOutputStream(); val buffer = ByteArray(4096)
                    while (true) { job.check(); val count = input.read(buffer); if (count < 0) break; require(output.size() + count <= 64 * 1024); output.write(buffer, 0, count) }
                    JSONObject(output.toString("UTF-8"))
                } finally { job.input = null }
            }
        }
    }

    private fun upload(target: URL, fields: List<Pair<String, String>>, file: File, job: ReplayJob) {
        val boundary = "RelayReplay-${UUID.randomUUID()}"
        val prefix = buildString {
            fields.forEach { (name, value) -> append("--$boundary\r\nContent-Disposition: form-data; name=\"$name\"\r\n\r\n$value\r\n") }
            append("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"relay.mp4\"\r\nContent-Type: video/mp4\r\n\r\n")
        }.toByteArray(Charsets.UTF_8)
        require(prefix.size <= 64 * 1024)
        val suffix = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
        val length = file.length(); require(length > 0 && length <= ReplayBuffer.MAX_BYTES.toLong() + 128 * 1024)
        request(target, "multipart/form-data; boundary=$boundary", prefix.size + length + suffix.size, null, job, { output ->
            output.write(prefix)
            file.inputStream().use { input ->
                job.input = input; job.check()
                try {
                    val bytes = ByteArray(16 * 1024); var sent = 0L
                    while (true) { job.check(); val count = input.read(bytes); if (count < 0) break; sent += count; require(sent <= length); output.write(bytes, 0, count) }
                    require(sent == length)
                } finally { job.input = null }
            }
            job.check(); output.write(suffix)
        }) { Unit }
    }

    private fun <T> request(url: URL, type: String, size: Long, key: String?, job: ReplayJob, write: (java.io.OutputStream) -> Unit, read: (HttpURLConnection) -> T): T {
        job.check()
        val connection = url.openConnection() as HttpURLConnection
        job.disconnect = connection::disconnect
        try {
            job.check(); val remaining = (job.deadline - android.os.SystemClock.elapsedRealtime()).coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
            connection.requestMethod = "POST"; connection.instanceFollowRedirects = false; connection.useCaches = false
            connection.connectTimeout = minOf(destination.connectTimeoutMillis, remaining)
            connection.readTimeout = minOf(destination.readTimeoutMillis, remaining)
            connection.doOutput = true; connection.setFixedLengthStreamingMode(size)
            connection.setRequestProperty("Content-Type", type)
            if (key != null) connection.setRequestProperty("X-Relay-Key", key)
            connection.outputStream.use(write); job.check()
            require(connection.responseCode in 200..299)
            job.check(); return read(connection)
        } finally { job.disconnect = null; connection.disconnect() }
    }

    private fun status(value: JSONObject): String = string(value, "status").also { require(it in setOf("pending", "ready", "omitted", "failed", "expired")) }
    private fun string(value: JSONObject, key: String): String = (value.opt(key) as? String)?.also { require(it.isNotBlank() && validUnicode(it)) } ?: throw IllegalArgumentException("Invalid replay response")
    private fun checkedUrl(value: String): URL {
        require(validUnicode(value))
        val uri = URI(value)
        require((uri.scheme.equals("https", true) || uri.scheme.equals("http", true)) && !uri.host.isNullOrBlank() && uri.rawUserInfo == null && uri.rawFragment == null)
        return uri.toURL()
    }
    private fun validUnicode(value: String) = Charsets.UTF_8.newEncoder().canEncode(value)
    private fun segment(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
