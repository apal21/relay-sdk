package app.feedbackrelay.reactnative

import android.app.Instrumentation
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import com.facebook.react.bridge.Promise
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Credentials
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.Buffer
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import java.net.URLDecoder
import java.net.URLEncoder
import java.net.InetSocketAddress
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.util.UUID
import java.util.IdentityHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/** Runs against the installed SDK helper; TLS trust is limited to the ephemeral test certificate. */
internal class MultipartTransportCases(private val test: Instrumentation, arguments: Bundle) {
    private val resolver = test.targetContext.contentResolver
    private val provider = Uri.parse("content://app.feedbackrelay.reactnative.inspection-tests/")
    private val port = arguments.getString("relayTlsPort")?.toIntOrNull() ?: error("Run scripts/test-android.mjs to start the native HTTP harness.")
    private val proxyPort = arguments.getString("relayProxyPort")?.toIntOrNull() ?: error("Missing local proxy port.")
    private val certificate = arguments.getString("relayCertificate") ?: error("Missing ephemeral native HTTP certificate.")
    private val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("local-test", CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(Base64.decode(certificate, Base64.DEFAULT))))
        }
        init(store)
    }.trustManagers.filterIsInstance<X509TrustManager>().single()
    private val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    private val retirements = IdentityHashMap<RelayMultipartTransport, CountDownLatch>()
    private val hostBytes = "Host-owned fixture\n".toByteArray()

    private class Completion(private val onSettled: (() -> Unit)? = null) {
        val done = CountDownLatch(1)
        val callbacks = AtomicInteger()
        val value = AtomicReference<String?>()
        val error = AtomicReference<String?>()
        val assertion = AtomicReference<Throwable?>()
        val promise = Proxy.newProxyInstance(Promise::class.java.classLoader, arrayOf(Promise::class.java)) { _, method, args ->
            if (method.name == "resolve" || method.name == "reject") {
                try { onSettled?.invoke() } catch (failure: Throwable) { assertion.set(failure) }
            }
            when (method.name) {
                "resolve" -> { callbacks.incrementAndGet(); value.set(args?.get(0) as? String); done.countDown() }
                "reject" -> { callbacks.incrementAndGet(); error.set(args?.get(0) as? String); done.countDown() }
            }
            null
        } as Promise
        fun await(): Completion {
            check(done.await(15, TimeUnit.SECONDS)) { "Native multipart promise did not settle." }
            check(callbacks.get() == 1) { "Native multipart promise settled more than once." }
            assertion.get()?.let { throw it }
            return this
        }
        fun json(): JSONObject {
            await(); check(error.get() == null) { "Native multipart failed: ${error.get()}" }
            return JSONObject(requireNotNull(value.get()))
        }
    }

    fun run(): Pair<Int, Int> {
        val cases = listOf<Pair<String, () -> Unit>>(
            "repeat-body-known-pipe-and-multipart-parity" to ::repeatBody,
            "file-uri-empty-file-and-caller-ownership" to ::fileURI,
            "large-valid-descriptor-is-not-an-upload-byte-limit" to ::largeDescriptor,
            "http1-idle-pool-close" to ::stalePool,
            "http1-drop-after-complete-body" to { recover("/drop-after-body-once", false) },
            "http1-drop-during-body" to { recover("/drop-during-body-once", true) },
            "http1-fresh-drop-requires-explicit-retry" to ::freshConnectionFailure,
            "http1-truncated-response-manual-retry" to ::truncatedResponse,
            "http2-negotiation" to { h2("/h2", 1) },
            "http2-refused-stream-recovery" to { h2("/refused-stream-once", 2) },
            "http2-goaway-recovery" to { h2("/goaway-once", 2) },
            "response-limit" to { boundedResponse("/oversized-response") },
            "decompressed-response-limit" to { boundedResponse("/gzip-oversized-response") },
            "empty-storage-response" to ::emptyResponse,
            "unknown-content-length-rejected" to { badURI("unknown-size", hostBytes.size.toLong()) },
            "changed-content-length-rejected" to { badURI("wrong-size", hostBytes.size.toLong()) },
            "unknown-declared-length-rejected" to { badURI("regular", -1) },
            "changed-file-size-rejected" to ::changedFile,
            "cancel-before-network-completion" to ::cancelImmediately,
            "cancel-closes-provider-reader" to { cancelReader(false) },
            "invalidate-closes-provider-reader" to { cancelReader(true) },
            "retired-transport-rejects-new-request" to ::retired,
            "call-timeout-is-bounded" to ::timeout,
            "host-dispatcher-queues-do-not-starve-sdk" to ::hostDispatcher,
            "proxy-authentication-is-preserved-origin-auth-is-not" to ::proxyAuthentication,
        )
        var failures = 0
        cases.forEachIndexed { index, (name, action) ->
            val status = Bundle().apply {
                putString("class", MultipartTransportCases::class.java.name); putString("test", name)
                putInt("numtests", cases.size); putInt("current", index + 1)
            }
            test.sendStatus(1, status)
            try {
                check(call("resetTransport").getBoolean("ok"))
                action()
                check(call("filesIntact").getBoolean("ok")) { "Transport changed caller-owned content." }
                test.sendStatus(0, status)
            } catch (error: Throwable) {
                failures++; status.putString("stack", error.stackTraceToString()); test.sendStatus(-2, status)
            } finally { call("releaseBlocked") }
        }
        return cases.size to failures
    }

    private fun client(protocol: Protocol, interceptor: Interceptor? = null): OkHttpClient {
        val protocols = if (protocol == Protocol.HTTP_2) listOf(Protocol.HTTP_2, Protocol.HTTP_1_1) else listOf(Protocol.HTTP_1_1)
        return OkHttpClient.Builder().sslSocketFactory(ssl.socketFactory, trust).protocols(protocols)
            .connectTimeout(5, TimeUnit.SECONDS).readTimeout(5, TimeUnit.SECONDS).writeTimeout(5, TimeUnit.SECONDS)
            .apply { if (interceptor != null) addInterceptor(interceptor) }.build()
    }
    private fun withTransport(protocol: Protocol = Protocol.HTTP_1_1, interceptor: Interceptor? = null, action: (RelayMultipartTransport, OkHttpClient) -> Unit) {
        val client = client(protocol, interceptor)
        val transport = RelayMultipartTransport(test.targetContext.applicationContext, client)
        try { action(transport, client) }
        finally {
            val idle = retire(transport)
            call("releaseBlocked")
            check(idle.await(10, TimeUnit.SECONDS)) { "Transport still owns a reader/call after teardown." }
            retirements.remove(transport)
            client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown()
        }
    }
    private fun retire(transport: RelayMultipartTransport): CountDownLatch = retirements.getOrPut(transport) {
        CountDownLatch(1).also { idle -> test.runOnMainSync { transport.invalidate { idle.countDown() } } }
    }
    private fun url(route: String, id: String = UUID.randomUUID().toString()) = "https://127.0.0.1:$port$route?case=$id"
    private fun parts(vararg values: Pair<String, Any>): JSONArray = JSONArray().apply {
        values.forEach { (name, value) -> put(JSONArray().put(name).put(value)) }
    }
    private fun file(path: String = "regular", length: Long = hostBytes.size.toLong(), name: String = "fixture.txt") = JSONObject()
        .put("uri", provider.toString() + path).put("name", name).put("type", "application/octet-stream").put("byteSize", length)
    private fun request(transport: RelayMultipartTransport, endpoint: String, parts: JSONArray = parts("file" to file()), timeout: Int = 5000, id: String = UUID.randomUUID().toString(), onSettled: (() -> Unit)? = null): Completion {
        val completion = Completion(onSettled)
        val options = JSONObject().put("requestId", id).put("url", endpoint).put("headers", JSONObject())
            .put("timeoutMs", timeout).put("parts", parts)
        test.runOnMainSync { transport.start(options.toString(), completion.promise) }
        return completion
    }
    private fun echo(completion: Completion): JSONObject {
        val response = completion.json()
        check(response.getInt("status") == 200) { "Unexpected native HTTP status: $response" }
        return JSONObject(response.getString("body"))
    }
    private fun call(method: String, arg: String? = null): Bundle = requireNotNull(resolver.call(provider, method, arg, null))
    private fun state(client: OkHttpClient): JSONObject = client.newCall(Request.Builder().url("https://127.0.0.1:$port/state").build()).execute().use {
        check(it.isSuccessful); JSONObject(requireNotNull(it.body).string())
    }
    private fun records(client: OkHttpClient, id: String): List<JSONObject> {
        val rows = state(client).getJSONArray("requests")
        return (0 until rows.length()).map(rows::getJSONObject).filter { it.getString("case") == id }
    }
    private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }

    private fun repeatBody() {
        val expected = AtomicReference<ByteArray>()
        val original = "नमस्ते 100%2F+☃.txt"
        val encoded = URLEncoder.encode(original, "UTF-8").replace("+", "%20")
        val interceptor = Interceptor { chain ->
            try {
                val body = requireNotNull(chain.request().body)
                val first = Buffer().also(body::writeTo).readByteArray()
                val second = Buffer().also(body::writeTo).readByteArray()
                check(first.contentEquals(second)) { "A replayed multipart body changed bytes or reused a closed stream." }
                val text = first.toString(Charsets.UTF_8)
                val emptyField = text.indexOf("name=\"\"")
                check(emptyField >= 0 && text.substring(emptyField).substringBefore("\r\n--").contains("\r\n\r\nempty-name value"))
                check(text.contains("filename=\"$encoded\"")) { "Native multipart changed RN filename encoding." }
                check(URLDecoder.decode(encoded, "UTF-8") == original)
                val firstTag = text.indexOf("\r\n\r\none\r\n")
                val secondTag = text.indexOf("\r\n\r\ntwo\r\n")
                check(firstTag >= 0 && secondTag > firstTag)
                expected.set(first)
            } catch (error: Exception) { throw IOException("Multipart replay assertion failed.", error) }
            chain.proceed(chain.request())
        }
        withTransport(interceptor = interceptor) { transport, _ ->
            val response = echo(request(transport, url("/echo"), parts("tag" to "one", "tag" to "two", "" to "empty-name value", "empty" to "",
                "file" to file("known-pipe", name = encoded), "file" to file("empty", 0, "empty.txt"))))
            val body = requireNotNull(expected.get())
            check(response.getString("sha256") == digest(body))
            check(response.getInt("byteSize") == body.size)
            check(response.getString("contentType").startsWith("multipart/form-data; boundary="))
            check(!response.getJSONObject("headers").has("expect"))
            check(!response.getJSONObject("headers").optString("connection").equals("close", true))
            check(call("stats", "known-pipe").getInt("opens") >= 3) { "Each write must reopen the URI." }
        }
    }
    private fun fileURI() {
        val source = File.createTempFile("relay-http-caller-", ".bin", test.targetContext.cacheDir).apply { writeBytes(hostBytes) }
        val empty = File.createTempFile("relay-http-empty-", ".bin", test.targetContext.cacheDir)
        try {
            withTransport { transport, _ ->
                val regular = file().put("uri", Uri.fromFile(source).toString())
                val zero = file(length = 0, name = "empty.bin").put("uri", Uri.fromFile(empty).toString())
                check(echo(request(transport, url("/echo"), parts("attachment" to regular, "attachment" to zero))).getInt("byteSize") > hostBytes.size)
                check(source.readBytes().contentEquals(hostBytes) && empty.exists() && empty.length() == 0L)
            }
        } finally { source.delete(); empty.delete() }
    }
    private fun largeDescriptor() = withTransport { transport, _ ->
        val values = JSONArray()
        val encoded = URLEncoder.encode("न".repeat(80), "UTF-8")
        repeat(70) {
            values.put(JSONArray().put("file").put(file(name = encoded).put("uri", provider.toString() + "regular?padding=" + "x".repeat(7900))))
        }
        check(values.toString().toByteArray(Charsets.UTF_8).size > 512 * 1024)
        check(echo(request(transport, url("/echo"), values, timeout = 10_000)).getInt("byteSize") > 70 * hostBytes.size)
    }
    private fun stalePool() = withTransport { transport, _ ->
        echo(request(transport, url("/http1-close-idle")))
        Thread.sleep(100)
        check(echo(request(transport, url("/echo"))).getString("protocol") == "http/1.1")
    }
    private fun recover(route: String, partial: Boolean) = withTransport { transport, client ->
        // OkHttp can recover a failed pooled connection by selecting a fresh route.
        // A first-use connection with its sole route exhausted is a separate failure case.
        echo(request(transport, url("/echo"), parts("prime" to "warm connection")))
        val id = UUID.randomUUID().toString()
        val source = if (partial) file("large", 256 * 1024L) else file("known-pipe")
        val response = echo(request(transport, url(route, id), parts("file" to source)))
        check(response.getInt("attempts") == 2) { "Expected one native connection recovery: $response" }
        val attempts = records(client, id)
        check(attempts.size == 2 && attempts.last().getBoolean("complete"))
        if (!partial) check(attempts[0].getString("sha256") == attempts[1].getString("sha256")) { "Recovery did not replay identical multipart bytes." }
        check(call("stats", if (partial) "large" else "known-pipe").getInt("opens") >= 2)
    }
    private fun freshConnectionFailure() = withTransport { transport, client ->
        val id = UUID.randomUUID().toString(); val endpoint = url("/drop-after-body-once", id)
        check(request(transport, endpoint).await().error.get() == "E_RELAY")
        check(records(client, id).size == 1) { "A fresh failed route must not create an SDK retry loop." }
        check(echo(request(transport, endpoint)).getInt("attempts") == 2)
        check(call("stats", "regular").getInt("opens") >= 2) { "Explicit retry must reopen the original URI." }
    }
    private fun truncatedResponse() = withTransport { transport, client ->
        val id = UUID.randomUUID().toString(); val endpoint = url("/drop-response-once", id)
        check(request(transport, endpoint).await().error.get() == "E_RELAY")
        check(records(client, id).size == 1) { "SDK must not add a response-read retry loop." }
        check(echo(request(transport, endpoint)).getInt("attempts") == 2)
    }
    private fun h2(route: String, attempts: Int) = withTransport(Protocol.HTTP_2) { transport, _ ->
        val response = request(transport, url(route)).json()
        check(response.getString("protocol") == "h2") { "TLS did not negotiate HTTP/2." }
        val body = JSONObject(response.getString("body"))
        check(body.getString("protocol") == "h2" && body.getInt("attempts") == attempts)
    }
    private fun boundedResponse(route: String) = withTransport { transport, _ ->
        check(request(transport, url(route)).await().error.get() == "E_RELAY")
        echo(request(transport, url("/echo"))) // The oversized response must release the connection/call.
    }
    private fun emptyResponse() = withTransport { transport, _ ->
        val response = request(transport, url("/empty204"), parts("file" to file("empty", 0))).json()
        check(response.getInt("status") == 204 && response.getString("body").isEmpty())
    }
    private fun badURI(path: String, length: Long) = withTransport { transport, _ ->
        check(request(transport, url("/echo"), parts("file" to file(path, length))).await().error.get() == "E_RELAY")
    }
    private fun changedFile() {
        val source = File.createTempFile("relay-http-changed-", ".bin", test.targetContext.cacheDir).apply { writeBytes(hostBytes + byteArrayOf(1)) }
        try { withTransport { transport, _ ->
            check(request(transport, url("/echo"), parts("file" to file().put("uri", Uri.fromFile(source).toString()))).await().error.get() == "E_RELAY")
            check(source.length() == hostBytes.size + 1L)
        } } finally { source.delete() }
    }
    private fun cancelImmediately() = withTransport { transport, _ ->
        val id = UUID.randomUUID().toString()
        val completion = request(transport, url("/wait"), id = id)
        test.runOnMainSync { transport.cancel(id) }
        check(completion.await().error.get() == "E_CANCELLED")
    }
    private fun cancelReader(invalidate: Boolean) {
        val writing = AtomicBoolean()
        val interceptor = Interceptor { chain ->
            val body = requireNotNull(chain.request().body)
            val tracked = object : RequestBody() {
                override fun contentType() = body.contentType()
                override fun contentLength() = body.contentLength()
                override fun writeTo(sink: BufferedSink) {
                    writing.set(true)
                    try { body.writeTo(sink) } finally { writing.set(false) }
                }
            }
            chain.proceed(chain.request().newBuilder().post(tracked).build())
        }
        withTransport(interceptor = interceptor) { transport, _ ->
            val id = UUID.randomUUID().toString()
            val completion = request(transport, url("/echo"), parts("file" to file("blocked")), id = id,
                onSettled = { check(!writing.get()) { "Native promise settled while its multipart reader was active." } })
            check(call("awaitBlocked").getBoolean("ok")) { "Transport never opened the provider reader." }
            check(writing.get()) { "The blocked provider must be inside the multipart body write." }
            val idle = if (invalidate) retire(transport) else null
            if (!invalidate) test.runOnMainSync { transport.cancel(id) }
            Thread.sleep(100)
            call("releaseBlocked")
            check(completion.await().error.get() == "E_CANCELLED")
            check(call("blockedClosed").getBoolean("ok")) { "Cancellation left a provider reader open." }
            if (idle != null) check(idle.await(5, TimeUnit.SECONDS)) { "Invalidation did not wait for active I/O cleanup." }
            Thread.sleep(50); check(completion.callbacks.get() == 1)
        }
    }
    private fun retired() = withTransport { transport, _ ->
        retire(transport)
        check(request(transport, url("/echo")).await().error.get() == "E_RELAY")
    }
    private fun timeout() = withTransport { transport, _ ->
        val result = request(transport, url("/wait"), timeout = 150).await()
        check(result.error.get() in setOf("E_RELAY", "E_CANCELLED"))
    }

    private fun hostDispatcher() {
        val entered = CountDownLatch(1); val release = CountDownLatch(1); val completed = CountDownLatch(2)
        val interceptor = Interceptor { chain ->
            if (chain.request().header("X-Relay-Host-Block") == "1") {
                entered.countDown()
                if (!release.await(10, TimeUnit.SECONDS)) throw IOException("Host fixture was not released.")
            }
            chain.proceed(chain.request())
        }
        withTransport(interceptor = interceptor) { transport, source ->
            source.dispatcher.maxRequests = 1; source.dispatcher.maxRequestsPerHost = 1
            val callback = object : Callback {
                override fun onFailure(call: Call, error: IOException) { completed.countDown() }
                override fun onResponse(call: Call, response: Response) { response.close(); completed.countDown() }
            }
            val hosts = List(2) {
                source.newCall(Request.Builder().url(url("/echo")).header("X-Relay-Host-Block", "1").post("host".toRequestBody()).build())
            }
            try {
                hosts.forEach { it.enqueue(callback) }
                check(entered.await(5, TimeUnit.SECONDS)) { "Host request did not occupy its dispatcher." }
                check(source.dispatcher.runningCallsCount() == 1 && source.dispatcher.queuedCallsCount() == 1)
                check(echo(request(transport, url("/echo"), timeout = 3000)).getInt("byteSize") > hostBytes.size)
                val id = UUID.randomUUID().toString()
                val cancelled = request(transport, url("/wait"), id = id, timeout = 1500)
                test.runOnMainSync { transport.cancel(id) }
                check(cancelled.done.await(2, TimeUnit.SECONDS)) { "Host queue starved SDK cancellation." }
                check(cancelled.await().error.get() == "E_CANCELLED")
                check(completed.count == 2L) { "Host work must remain blocked while SDK completion and cancellation settle." }
            } finally {
                release.countDown(); hosts.forEach(Call::cancel)
                check(completed.await(5, TimeUnit.SECONDS)) { "Host fixture calls did not finish." }
            }
        }
    }

    private fun proxyAuthentication() {
        val proxyCalls = AtomicInteger(); val originCalls = AtomicInteger()
        val source = client(Protocol.HTTP_1_1).newBuilder()
            .proxy(java.net.Proxy(java.net.Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", proxyPort)))
            .proxyAuthenticator { _, response ->
                if (response.request.header("Proxy-Authorization") != null || response.challenges().none { it.scheme.equals("Basic", true) }) null
                else { proxyCalls.incrementAndGet(); response.request.newBuilder().header("Proxy-Authorization", Credentials.basic("relay-proxy", "local-test")).build() }
            }
            .authenticator { _, response ->
                originCalls.incrementAndGet()
                if (response.request.header("Authorization") != null) null
                else response.request.newBuilder().header("Authorization", "Bearer synthetic-origin-secret").build()
            }.build()
        val transport = RelayMultipartTransport(test.targetContext.applicationContext, source)
        try {
            val body = echo(request(transport, url("/echo")))
            check(proxyCalls.get() >= 1) { "The host proxy authenticator was not preserved." }
            check(!body.getBoolean("hasAuthorization") && !body.getBoolean("hasProxyAuthorization")) { "Host credentials reached the origin." }
            check(request(transport, url("/origin-auth")).json().getInt("status") == 401)
            check(originCalls.get() == 0) { "The SDK invoked the host's origin authenticator." }
            val state = state(source)
            check(state.getInt("proxyChallenges") >= 1 && state.getInt("proxyTunnels") >= 1) { "A real 407 challenge and TLS tunnel are required." }
        } finally {
            check(retire(transport).await(10, TimeUnit.SECONDS))
            retirements.remove(transport)
            source.connectionPool.evictAll(); source.dispatcher.executorService.shutdown()
        }
    }
}
