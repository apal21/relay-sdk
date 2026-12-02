package app.feedbackrelay.flutter

import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import app.feedbackrelay.sdk.RelayCapture
import app.feedbackrelay.sdk.RelayNativeSupport
import app.feedbackrelay.sdk.RelayScreenshot
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import io.flutter.embedding.engine.renderer.FlutterRenderer
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.lang.ref.WeakReference
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Future
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Platform data and temporary files only. Dart owns normalization and delivery. */
class FeedbackrelayPlugin : FlutterPlugin, MethodChannel.MethodCallHandler, ActivityAware {
    private class Operation(activity: Activity?) {
        val host = WeakReference(activity)
        val ownedFiles = mutableListOf<File>()
        var result: MethodChannel.Result? = null
        var capture: RelayCapture? = null
        var work: Future<*>? = null
        var io: CancellationSignal? = null
        var bytes: ByteArray? = null
        @Volatile var input: InputStream? = null
        @Volatile var cancelled = false
    }

    private val main = Handler(Looper.getMainLooper())
    private val operations = mutableMapOf<String, Operation>()
    private var files = fileExecutor()
    private var context: Context? = null
    private var activity: Activity? = null
    private var frames: FlutterFrames? = null
    private var support: RelayNativeSupport? = null
    private var directory: File? = null
    private var channel: MethodChannel? = null
    private var invalidated = true

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext
        frames = FlutterFrames(binding.textureRegistry as? FlutterRenderer)
        if (files.isShutdown) files = fileExecutor()
        invalidated = false
        support = checkNotNull(frames).let { RelayNativeSupport(it::dimensions, it::capture) }
        channel = MethodChannel(binding.binaryMessenger, "app.feedbackrelay/sdk").also { it.setMethodCallHandler(this) }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        invalidated = true
        channel?.setMethodCallHandler(null); channel = null
        reset(); files.shutdownNow()
        frames = null; context = null; activity = null
    }

    override fun onAttachedToActivity(binding: ActivityPluginBinding) { activity = binding.activity }
    override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) = onAttachedToActivity(binding)
    override fun onDetachedFromActivityForConfigChanges() { activity = null }
    override fun onDetachedFromActivity() { activity = null }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        try {
            check(!invalidated)
            val args = call.arguments as? Map<*, *> ?: emptyMap<String, Any?>()
            when (call.method) {
                "reset" -> { reset(); success(result, null) }
                "collect" -> collect(args, result)
                "capture" -> capture(args, result)
                "inspectFiles" -> inspectFiles(args, result)
                "release" -> { release(args.id()); success(result, null) }
                else -> result.notImplemented()
            }
        } catch (_: Exception) { failure(result, "E_RELAY", "Relay platform data is unavailable or its arguments are invalid.") }
    }

    private fun collect(args: Map<*, *>, result: MethodChannel.Result) {
        val id = args.id(); require(!operations.containsKey(id))
        val owner = checkNotNull(context)
        val appId = (args["appId"] as? String)?.takeIf { it.isNotBlank() } ?: owner.packageName
        val snapshot = try {
            val application = owner.applicationContext as? Application
            if (application == null) null else RelayNativeSupport.snapshot(application, activity, appId,
                args["appVersion"] as? String, args["appBuild"] as? String).asMap()
        } catch (_: Exception) { null }
        operations[id] = Operation(activity)
        success(result, snapshot ?: mapOf("app" to mapOf("id" to appId), "device" to emptyMap<String, Any>()))
    }

    private fun inspectFiles(args: Map<*, *>, result: MethodChannel.Result) {
        val id = args.id(); val operation = checkNotNull(operations[id]); check(operation.result == null)
        val uris = (args["uris"] as? List<*>)?.map { it as? String ?: throw IllegalArgumentException() } ?: throw IllegalArgumentException()
        val limits = args["uploadLimits"] as? Map<*, *> ?: throw IllegalArgumentException()
        val maxFiles = limits.number("maxFiles"); val maxFileBytes = limits.number("maxFileBytes"); val maxTotal = limits.number("maxTotalFileBytes")
        require(uris.size <= 1000 && uris.size <= maxFiles && (uris.isEmpty() || maxFiles > 0 && maxFileBytes > 0 && maxTotal > 0))
        if (uris.isEmpty()) { success(result, emptyList<Any>()); return }
        val owner = checkNotNull(context)
        val folder = if (uris.any { it.startsWith("content:") }) folder() else null
        val copies = uris.mapIndexed { index, value -> if (value.startsWith("content:")) File(checkNotNull(folder), "$id-$index.bin") else null }
        operation.ownedFiles.addAll(copies.filterNotNull())
        val cancellation = CancellationSignal(); operation.io = cancellation; operation.result = result
        try {
            operation.work = files.submit {
                val inspected = runCatching {
                    var total = 0L
                    uris.mapIndexed { index, value ->
                        check(!operation.cancelled && !Thread.currentThread().isInterrupted)
                        require(value.length <= 8192)
                        val uri = Uri.parse(value); require(uri.fragment == null)
                        val limit = minOf(maxFileBytes, maxTotal - total)
                        val file: File
                        val size: Long
                        when (uri.scheme) {
                            "file" -> {
                                require(uri.query == null && (uri.authority.isNullOrEmpty() || uri.authority == "localhost"))
                                file = File(requireNotNull(uri.path)); require(file.isFile && file.canRead())
                                size = file.inputStream().use { file.length() }
                            }
                            "content" -> {
                                file = checkNotNull(copies[index])
                                size = owner.contentResolver.openAssetFileDescriptor(uri, "r", cancellation)?.use { descriptor ->
                                    val declared = when {
                                        descriptor.declaredLength >= 0 -> descriptor.declaredLength
                                        descriptor.parcelFileDescriptor.statSize >= descriptor.startOffset -> descriptor.parcelFileDescriptor.statSize - descriptor.startOffset
                                        else -> owner.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null, cancellation)?.use { cursor ->
                                            val column = cursor.getColumnIndex(OpenableColumns.SIZE)
                                            if (cursor.moveToFirst() && column >= 0 && !cursor.isNull(column)) cursor.getLong(column) else -1
                                        } ?: -1
                                    }
                                    require(declared >= 0 && declared <= limit)
                                    descriptor.createInputStream().use { input ->
                                        operation.input = input
                                        try { file.outputStream().use { output ->
                                            val buffer = ByteArray(8192); var copied = 0L
                                            while (true) {
                                                check(!operation.cancelled && !Thread.currentThread().isInterrupted)
                                                val count = input.read(buffer); if (count < 0) break
                                                require(count <= limit - copied); output.write(buffer, 0, count); copied += count
                                            }
                                            require(copied == declared); copied
                                        } } finally { operation.input = null }
                                    }
                                } ?: throw IllegalArgumentException()
                            }
                            else -> throw IllegalArgumentException()
                        }
                        require(size >= 0 && size <= limit); total += size
                        mapOf("uri" to Uri.fromFile(file).toString(), "byteSize" to size)
                    }
                }
                if (operation.cancelled || inspected.isFailure) copies.filterNotNull().forEach { quiet { it.delete() } }
                main.post {
                    if (operations[id] !== operation || operation.result !== result || invalidated) {
                        if (directory != folder) quiet { folder?.delete() }
                        return@post
                    }
                    operation.work = null; operation.io = null
                    inspected.fold({ complete(operation, result, it) }, { reject(operation, result, "E_ATTACHMENTS", "Files must be readable, have a known size and fit the upload limits.") })
                }
            }
        } catch (_: Exception) {
            operation.io = null
            reject(operation, result, "E_BUSY", "Relay file processing is busy. Try again after current work finishes.")
        }
    }

    private fun capture(args: Map<*, *>, result: MethodChannel.Result) {
        val id = args.id(); val operation = checkNotNull(operations[id]); check(operation.result == null)
        val remaining = (args.number("deadlineMs") - System.currentTimeMillis()).coerceIn(0, 5000)
        operation.result = result
        val host = operation.host.get()
        if (host == null || remaining == 0L) { complete(operation, result, null); return }
        val handle = checkNotNull(support).capture(host, remaining) { image -> prepare(id, operation, result, image) }
        if (operations[id] === operation && operation.result === result) operation.capture = handle else handle.cancel()
    }

    private fun prepare(id: String, operation: Operation, result: MethodChannel.Result, image: RelayScreenshot?) {
        operation.capture = null
        if (operations[id] !== operation || operation.result !== result || invalidated) { image?.clear(); return }
        if (image == null) { complete(operation, result, null); return }
        val bytes = image.data; operation.bytes = bytes
        val value = mutableMapOf<String, Any>("mimeType" to image.mimeType, "width" to image.width, "height" to image.height, "byteSize" to image.byteSize)
        image.clear()
        try {
            val file = File(folder(), "$id.png"); operation.ownedFiles.add(file)
            operation.work = files.submit {
                val written = try { if (operation.cancelled) false else { file.writeBytes(bytes); true } }
                catch (_: Exception) { false }
                finally { bytes.fill(0) }
                if (!written || operation.cancelled) quiet { file.delete() }
                main.post {
                    if (operations[id] !== operation || operation.result !== result || invalidated) {
                        quiet { file.delete() }
                        if (directory != file.parentFile) quiet { file.parentFile?.delete() }
                        return@post
                    }
                    operation.work = null; operation.bytes = null
                    if (written) value["uri"] = Uri.fromFile(file).toString()
                    complete(operation, result, if (written) value else null)
                }
            }
        } catch (_: Exception) { bytes.fill(0); operation.bytes = null; complete(operation, result, null) }
    }

    private fun folder(): File = directory ?: File(checkNotNull(context).cacheDir, "relay-flutter-${UUID.randomUUID()}").also {
        check(it.mkdirs() || it.isDirectory); directory = it
    }

    private fun release(id: String) {
        val operation = operations.remove(id) ?: return
        operation.cancelled = true
        quiet { operation.io?.cancel() }; operation.io = null
        quiet { operation.input?.close() }; operation.input = null
        quiet { operation.work?.cancel(true) }; operation.work = null; files.purge()
        quiet { operation.capture?.cancel() }; operation.capture = null
        operation.bytes?.fill(0); operation.bytes = null
        operation.ownedFiles.forEach { quiet { it.delete() } }; operation.host.clear()
        operation.result?.let { reject(operation, it, "E_CANCELLED", "Relay operation was cancelled.") }
        if (operations.isEmpty()) { quiet { directory?.delete() }; directory = null }
    }

    private fun reset() {
        operations.keys.toList().forEach(::release)
        quiet { support?.destroy() }; support = null
        quiet { directory?.deleteRecursively() }; directory = null
        if (!invalidated) frames?.let { support = RelayNativeSupport(it::dimensions, it::capture) }
    }

    private fun complete(operation: Operation, expected: MethodChannel.Result, value: Any?) {
        if (operation.result !== expected) return
        operation.result = null; success(expected, value)
    }
    private fun reject(operation: Operation, expected: MethodChannel.Result, code: String, message: String) {
        if (operation.result !== expected) return
        operation.result = null; failure(expected, code, message)
    }
    private fun Map<*, *>.id() = (this["operationId"] as? String)?.takeIf { identifier.matches(it) } ?: throw IllegalArgumentException()
    private fun Map<*, *>.number(key: String): Long {
        val value = (this[key] as? Number)?.toDouble() ?: throw IllegalArgumentException()
        require(value.isFinite() && value >= 0 && value <= 9007199254740991.0 && value % 1.0 == 0.0)
        return value.toLong()
    }
    private fun JSONObject.asMap(): Map<String, Any?> = keys().asSequence().associateWith { jsonValue(get(it)) }
    private fun jsonValue(value: Any?): Any? = when (value) {
        JSONObject.NULL -> null
        is JSONObject -> value.asMap()
        is JSONArray -> (0 until value.length()).map { jsonValue(value.get(it)) }
        else -> value
    }
    private fun success(result: MethodChannel.Result, value: Any?) = quiet { result.success(value) }
    private fun failure(result: MethodChannel.Result, code: String, message: String) = quiet { result.error(code, message, null) }
    private inline fun quiet(action: () -> Unit) { try { action() } catch (_: Exception) {} }

    companion object {
        private val identifier = Regex("[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
        private fun fileExecutor() = ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, ArrayBlockingQueue(4), { task ->
            Thread(task, "RelayFlutterFiles").apply { isDaemon = true }
        }).apply { allowCoreThreadTimeOut(true) }
    }
}
