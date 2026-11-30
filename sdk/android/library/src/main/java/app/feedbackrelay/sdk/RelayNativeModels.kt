package app.feedbackrelay.sdk

internal data class RelayApp(val id: String, val version: String?, val build: String?)

/** PNG bytes belong to the active send. The getter returns a detached copy. */
class RelayScreenshot(data: ByteArray, val width: Int, val height: Int) {
    private val bytes = data.copyOf()
    val data: ByteArray get() = bytes.copyOf()
    val mimeType: String get() = "image/png"
    val byteSize: Int get() = bytes.size
    fun clear() { bytes.fill(0) }
}
