package app.feedbackrelay.sdk

import android.net.Uri
import java.io.File

/** Explicit multipart fields and attachments. File/Uri inputs must stay readable until completion. */
class RelayFormData {
    private val parts = mutableListOf<RelayPart>()

    fun append(name: String, value: String): RelayFormData = add(RelayPart.Text(name, value))
    fun append(name: String, bytes: ByteArray, filename: String, contentType: String = "application/octet-stream"): RelayFormData =
        add(RelayPart.Binary(name, filename, contentType, RelaySource.Bytes(bytes.copyOf())))
    fun append(name: String, file: File, filename: String = file.name, contentType: String = "application/octet-stream"): RelayFormData =
        add(RelayPart.Binary(name, filename, contentType, RelaySource.LocalFile(file)))
    fun append(name: String, uri: Uri, filename: String, contentType: String = "application/octet-stream"): RelayFormData =
        add(RelayPart.Binary(name, filename, contentType, RelaySource.ContentUri(uri)))

    private fun add(part: RelayPart): RelayFormData { synchronized(parts) { parts.add(part) }; return this }

    internal fun snapshot(): RelayMultipart {
        val selected = synchronized(parts) {
            require(parts.size <= 1000) { "Multipart data cannot contain more than 1,000 parts." }
            parts.toList()
        }
        var textBytes = 0L
        selected.forEach { part ->
            header(part.name, 128, "Field name")
            require(!part.name.startsWith("_relay_", ignoreCase = true)) { "Field names starting with _relay_ are reserved." }
            textBytes += part.name.toByteArray(Charsets.UTF_8).size
            when (part) {
                is RelayPart.Text -> {
                    require(part.value.length <= 64 * 1024 && JsonSnapshot.validUnicode(part.value)) { "Multipart text exceeds 64 KiB or contains invalid Unicode." }
                    textBytes += part.value.toByteArray(Charsets.UTF_8).size
                }
                is RelayPart.Binary -> {
                    header(part.filename, 255, "Filename"); header(part.contentType, 127, "Content type")
                    require(part.filename.isNotEmpty() && part.contentType.isNotBlank()) { "Attachments require a filename and content type." }
                    val path = when (val source = part.source) {
                        is RelaySource.LocalFile -> source.value.path
                        is RelaySource.ContentUri -> source.value.toString()
                        is RelaySource.Bytes -> null
                    }
                    require(path == null || JsonSnapshot.validUnicode(path)) { "Attachment paths must contain valid Unicode." }
                }
            }
            require(textBytes <= 64 * 1024) { "Multipart text and field names exceed 64 KiB." }
        }
        return RelayMultipart(selected)
    }

    private fun header(value: String, max: Int, label: String) {
        require(value.length <= max && JsonSnapshot.validUnicode(value) && value.none { it == '\r' || it == '\n' || it == '\u0000' } && value.toByteArray(Charsets.UTF_8).size <= max) { "$label is too long or contains invalid Unicode or a forbidden control character." }
    }

}

internal sealed class RelaySource {
    class Bytes(val value: ByteArray, val owned: Boolean = false) : RelaySource()
    class LocalFile(val value: File) : RelaySource()
    class ContentUri(val value: Uri) : RelaySource()
}
internal sealed class RelayPart(val name: String) {
    class Text(name: String, val value: String) : RelayPart(name)
    data class Binary(private val field: String, val filename: String, val contentType: String, val source: RelaySource) : RelayPart(field)
}
internal class RelayMultipart(val parts: List<RelayPart>, val prepared: Boolean = false) {
    fun clear() { if (prepared) parts.filterIsInstance<RelayPart.Binary>().forEach { (it.source as? RelaySource.Bytes)?.takeIf(RelaySource.Bytes::owned)?.value?.fill(0) } }
}
