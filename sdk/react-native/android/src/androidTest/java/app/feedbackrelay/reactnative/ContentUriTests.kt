package app.feedbackrelay.reactnative

import android.app.Activity
import android.app.Instrumentation
import android.net.Uri
import android.os.Bundle
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.BridgeReactContext
import org.json.JSONArray
import org.json.JSONObject
import java.lang.reflect.Proxy
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Built-in instrumentation keeps provider coverage independent of test libraries. */
class ContentUriTests : Instrumentation() {
    private data class Reply(val value: String?, val error: String?)
    private var testArguments = Bundle()
    override fun onCreate(arguments: Bundle?) { testArguments = arguments ?: Bundle(); super.onCreate(arguments); start() }
    override fun onStart() {
        val result = Bundle()
        var failures = 0
        try {
            val module = RelaySDKModule(BridgeReactContext(targetContext.applicationContext))
            val base = "content://app.feedbackrelay.reactnative.inspection-tests/"
            val cases = listOf("app-id", "known-pipe", "regular", "empty-pipe", "throwing-resolve", "throwing-inspection-reject", "throwing-collect")
            try {
                cases.forEachIndexed { index, path ->
                    val status = Bundle().apply {
                        putString("class", ContentUriTests::class.java.name); putString("test", path)
                        putInt("numtests", cases.size); putInt("current", index + 1)
                    }
                    sendStatus(1, status)
                    val id = UUID.randomUUID().toString()
                    try {
                        if (path == "app-id") {
                            check(module.getAppId() == targetContext.applicationContext.packageName)
                            sendStatus(0, status); return@forEachIndexed
                        }
                        if (path == "throwing-collect") check(request(true) { module.collect("invalid-json", it) }.error == "E_RELAY")
                        check(request { module.collect(JSONObject().put("operationId", id).put("appId", "app.feedbackrelay.inspection.test").toString(), it) }.error == null)
                        val source = when (path) { "throwing-inspection-reject" -> "unknown-size"; "throwing-resolve", "throwing-collect" -> "regular"; else -> path }
                        val options = JSONObject().put("operationId", id).put("attachmentURIs", JSONArray(listOf(base + source)))
                            .put("uploadLimits", JSONObject().put("maxFiles", 1).put("maxFileBytes", 100).put("maxTotalFileBytes", 100))
                        val reply = request(path == "throwing-resolve" || path == "throwing-inspection-reject") { module.inspectFiles(options.toString(), it) }
                        if (source == "unknown-size") check(reply.error == "E_ATTACHMENTS") { "An unknown-size provider must still reject: $reply" }
                        else {
                            check(reply.error == null) { "Readable test file rejected: $reply" }
                            check(JSONObject(requireNotNull(reply.value)).getJSONArray("attachments").getLong(0) == if (source == "regular" || source == "known-pipe") 19L else 0L)
                        }
                        check(request(path == "throwing-resolve") { module.release(id, it) }.error == null)
                        val resolver = targetContext.contentResolver
                        check(resolver.call(Uri.parse(base), if (source == "regular") "regularClosed" else "pipeClosed", null, null)?.getBoolean("ok") == true) { "User file descriptor was not closed." }
                        check(resolver.call(Uri.parse(base), "filesIntact", null, null)?.getBoolean("ok") == true) { "SDK changed a host-owned file." }
                        sendStatus(0, status)
                    } catch (error: Throwable) {
                        failures++; status.putString("stack", error.stackTraceToString()); sendStatus(-2, status)
                    } finally { request { module.release(id, it) } }
                }
            } finally { module.invalidate(); waitForIdleSync() }
            val (transportCases, transportFailures) = MultipartTransportCases(this, testArguments).run()
            failures += transportFailures
            result.putString("stream", "Ran ${cases.size} content-URI and $transportCases native HTTP checks; $failures failed.\n")
        } catch (error: Throwable) { failures++; result.putString("stream", error.stackTraceToString()) }
        finish(if (failures == 0) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
    }
    private fun request(throwOnCallback: Boolean = false, action: (Promise) -> Unit): Reply {
        val done = CountDownLatch(1)
        var value: String? = null; var error: String? = null
        val promise = Proxy.newProxyInstance(Promise::class.java.classLoader, arrayOf(Promise::class.java)) { _, method, arguments ->
            when (method.name) {
                "resolve" -> { value = arguments?.get(0) as? String; done.countDown() }
                "reject" -> { error = arguments?.get(0) as? String; done.countDown() }
            }
            if (throwOnCallback && (method.name == "resolve" || method.name == "reject")) throw IllegalStateException("Retiring test runtime")
            null
        } as Promise
        action(promise)
        check(done.await(10, TimeUnit.SECONDS)) { "Native promise did not settle." }
        if (throwOnCallback) waitForIdleSync()
        return Reply(value, error)
    }
}
