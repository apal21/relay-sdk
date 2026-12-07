package app.feedbackrelay.reactnative

import android.app.Activity
import android.app.Application
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.CancellationSignal
import android.provider.OpenableColumns
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import app.feedbackrelay.sdk.RelayCapture
import app.feedbackrelay.sdk.RelayNativeSupport
import app.feedbackrelay.sdk.RelayScreenshot
import org.json.JSONObject
import org.json.JSONArray
import java.io.File
import java.util.UUID
import java.lang.ref.WeakReference
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

@ReactModule(name = RelaySDKModule.NAME)
class RelaySDKModule(private val context: ReactApplicationContext) : NativeRelaySDKSpec(context) {
    companion object { const val NAME = "RelaySDK" }
    private class Operation(activity: Activity?, var promise: Promise? = null) {
        val host = WeakReference(activity)
        var capture: RelayCapture? = null
        var file: File? = null
        var bytes: ByteArray? = null
        var work: Future<*>? = null
        var io: CancellationSignal? = null
        @Volatile var cancelled = false
    }
    private val main = Handler(Looper.getMainLooper())
    private val support = RelayNativeSupport()
    private val multipart = RelayMultipartTransport(context)
    private val files = ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, ArrayBlockingQueue(4)) { task ->
        Thread(task, "RelayFiles").apply { isDaemon = true }
    }
    private val operations = mutableMapOf<String, Operation>()
    private var directory: File? = null
    private var invalidated = false

    override fun createId(): String = UUID.randomUUID().toString()
    override fun getAppId(): String = runCatching { context.applicationContext.packageName }.getOrNull() ?: "unknown"
    override fun uploadMultipart(optionsJson: String, promise: Promise) = onMain(promise) { multipart.start(optionsJson, promise) }
    override fun cancelMultipart(requestId: String) {
        val action = Runnable { multipart.cancel(requestId) }
        if (Looper.myLooper() == Looper.getMainLooper()) action.run() else main.post(action)
    }

    override fun collect(optionsJson: String, promise: Promise) = onMain(promise) {
        val options = JSONObject(optionsJson)
        val id = options.getString("operationId")
        require(id.matches(Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"))) { "Invalid operation ID." }
        check(!operations.containsKey(id)) { "Relay operation already exists." }
        val activity = context.currentActivity
        val appId = options.getString("appId")
        val metadata = try {
            RelayNativeSupport.snapshot(context.applicationContext as Application, activity,
                appId, options.stringOrNull("appVersion"), options.stringOrNull("appBuild"))
        } catch (_: Exception) { JSONObject().put("app", JSONObject().put("id", appId)).put("device", JSONObject()) }
        val operation = Operation(activity, promise)
        operations[id] = operation
        resolve(operation, metadata.toString())
    }

    override fun inspectFiles(optionsJson: String, promise: Promise) = onMain(promise) {
        val options = JSONObject(optionsJson)
        val id = options.getString("operationId")
        val operation = checkNotNull(operations[id]) { "Relay operation was cancelled." }
        check(operation.promise == null) { "A Relay native operation is already pending." }
        val uris = options.getJSONArray("attachmentURIs")
        val limits = options.getJSONObject("uploadLimits")
        val maxFiles = limits.getLong("maxFiles")
        val maxFileBytes = limits.getLong("maxFileBytes")
        val maxTotalFileBytes = limits.getLong("maxTotalFileBytes")
        require(maxFiles >= 0 && maxFileBytes >= 0 && maxTotalFileBytes >= 0 && uris.length() <= 1000 && uris.length() <= maxFiles)
        require(uris.length() == 0 || (maxFiles > 0 && maxFileBytes > 0 && maxTotalFileBytes > 0))
        val attachments = List(uris.length()) { uris.getString(it) }
        operation.promise = promise
        val cancellation = CancellationSignal(); operation.io = cancellation
        try {
            operation.work = files.submit {
                val sizes = runCatching { attachmentSizes(attachments, maxFileBytes, maxTotalFileBytes, operation, cancellation) }
                main.post {
                    if (operations[id] !== operation || invalidated) return@post
                    operation.work = null; operation.io = null
                    sizes.fold(onSuccess = { resolve(operation, JSONObject().put("attachments", JSONArray(it)).toString()) },
                        onFailure = { reject(operation, "E_ATTACHMENTS", "Files must be readable, have a known size and fit the relay upload limits. Copy unavailable files into your app cache.") })
                }
            }
        } catch (_: RejectedExecutionException) {
            operation.io = null; operation.promise = null
            quietly { promise.reject("E_BUSY", "Relay file processing is busy. Try again after the current work finishes.") }
        }
    }

    private fun attachmentSizes(uris: List<String>, maxFileBytes: Long, maxTotalFileBytes: Long, operation: Operation, cancellation: CancellationSignal): List<Long> {
        var total = 0L
        return uris.map { value ->
            check(!operation.cancelled)
            require(value.length <= 8192)
            val uri = Uri.parse(value)
            require(uri.fragment == null)
            val size = when (uri.scheme) {
                "file" -> {
                    require(uri.query == null)
                    require(uri.authority.isNullOrEmpty() || uri.authority == "localhost")
                    val file = File(requireNotNull(uri.path))
                    require(file.isFile && file.canRead())
                    file.inputStream().use { file.length() }
                }
                "content" -> {
                    context.contentResolver.openAssetFileDescriptor(uri, "r", cancellation)?.use { descriptor ->
                        val length = when {
                            descriptor.declaredLength >= 0 -> descriptor.declaredLength
                            descriptor.parcelFileDescriptor.statSize >= descriptor.startOffset -> descriptor.parcelFileDescriptor.statSize - descriptor.startOffset
                            else -> context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null, cancellation)?.use { cursor ->
                                val column = cursor.getColumnIndex(OpenableColumns.SIZE)
                                if (cursor.moveToFirst() && column >= 0 && !cursor.isNull(column)) cursor.getLong(column) else -1
                            } ?: -1
                        }
                        length
                    } ?: -1
                }
                else -> -1
            }
            require(size >= 0 && size <= maxFileBytes && size <= maxTotalFileBytes - total)
            total += size; size
        }
    }

    override fun capture(optionsJson: String, promise: Promise) = onMain(promise) {
        val options = JSONObject(optionsJson)
        val id = options.getString("operationId")
        val operation = checkNotNull(operations[id]) { "Relay operation was cancelled." }
        check(operation.promise == null) { "Relay capture is already pending." }
        operation.promise = promise
        val activity = operation.host.get()
        val remaining = (options.optLong("captureDeadline", 0) - System.currentTimeMillis()).coerceIn(0, 5_000)
        if (activity != null && remaining > 0) {
            val capture = support.capture(activity, remaining) { image ->
                try { prepare(id, operation, image) }
                catch (_: Exception) {
                    quietly { image?.clear() }; operation.bytes?.fill(0); operation.bytes = null
                    resolve(operation, "null")
                }
            }
            if (operations[id] === operation && operation.promise != null) operation.capture = capture else capture.cancel()
        } else prepare(id, operation, null)
    }

    private fun prepare(id: String, operation: Operation, image: RelayScreenshot?) {
        operation.capture = null
        if (operations[id] !== operation || invalidated) { image?.clear(); return }
        if (image == null) { resolve(operation, "null"); return }
        val folder = try {
            directory ?: File(context.cacheDir, "relay-rn-${UUID.randomUUID()}").also {
                check(it.mkdirs() || it.isDirectory); directory = it
            }
        } catch (_: Exception) { image.clear(); resolve(operation, "null"); return }
        val bytes = image.data
        operation.bytes = bytes
        val descriptor = JSONObject().put("mimeType", image.mimeType).put("width", image.width)
            .put("height", image.height).put("byteSize", image.byteSize)
        image.clear()
        try {
            operation.work = files.submit {
                val file = File(folder, "$id.png")
                val written = try { file.writeBytes(bytes); true } catch (_: Exception) { quietly { file.delete() }; false }
                finally { bytes.fill(0) }
                main.post {
                    if (operations[id] !== operation || invalidated) { quietly { file.delete() }; if (directory !== folder) quietly { folder.delete() }; return@post }
                    operation.work = null; operation.bytes = null
                    if (written) {
                        operation.file = file
                        descriptor.put("uri", Uri.fromFile(file).toString())
                    }
                    resolve(operation, if (written) descriptor.toString() else "null")
                }
            }
        } catch (_: RejectedExecutionException) { bytes.fill(0); operation.bytes = null; resolve(operation, "null") }
    }

    private fun resolve(operation: Operation, result: String) {
        val promise = operation.promise ?: return
        operation.promise = null
        quietly { promise.resolve(result) }
    }
    private fun reject(operation: Operation, code: String, message: String) {
        val promise = operation.promise ?: return
        operation.promise = null
        quietly { promise.reject(code, message) }
    }
    override fun release(operationId: String, promise: Promise) = onMain(promise) { releaseOperation(operationId); quietly { promise.resolve(null) } }
    private fun releaseOperation(id: String, keepFile: Boolean = false) {
        val operation = operations.remove(id) ?: return
        operation.cancelled = true
        quietly { operation.io?.cancel() }; operation.io = null
        quietly { operation.work?.cancel(true) }; operation.work = null; quietly { files.purge() }
        operation.bytes?.fill(0); operation.bytes = null
        quietly { operation.capture?.cancel() }; operation.capture = null
        if (!keepFile) quietly { operation.file?.delete() }; operation.file = null; operation.host.clear()
        reject(operation, "E_CANCELLED", "Relay operation was cancelled.")
        if (operations.isEmpty()) { quietly { directory?.delete() }; directory = null }
    }
    override fun invalidate() {
        main.post {
            if (invalidated) return@post
            invalidated = true
            val folder = directory
            operations.keys.toList().forEach { releaseOperation(it, keepFile = true) }
            multipart.invalidate { main.post { quietly { folder?.deleteRecursively() } } }
            quietly { support.destroy() }; quietly { files.shutdown() }
            directory = null
        }
        quietly { super.invalidate() }
    }
    private fun onMain(promise: Promise, action: () -> Unit) {
        val work = Runnable {
            try { check(!invalidated) { "Relay module was invalidated." }; action() }
            catch (_: Exception) { quietly { promise.reject("E_RELAY", "Could not collect Relay diagnostics.") } }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) work.run() else main.post(work)
    }
    private inline fun quietly(action: () -> Unit) { try { action() } catch (_: Exception) { /* Runtime teardown must not crash the host. */ } }
}
private fun JSONObject.stringOrNull(key: String): String? = if (has(key) && !isNull(key)) getString(key) else null
