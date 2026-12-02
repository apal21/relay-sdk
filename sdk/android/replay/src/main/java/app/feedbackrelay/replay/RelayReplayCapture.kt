package app.feedbackrelay.replay

import android.app.Activity
import android.app.Application
import android.annotation.TargetApi
import android.graphics.Bitmap
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.view.PixelCopy
import android.view.WindowManager
import app.feedbackrelay.sdk.RelayReplayAttachment
import app.feedbackrelay.sdk.RelayReplayDestination
import app.feedbackrelay.sdk.RelayReplayLease
import java.io.File
import java.io.InputStream
import java.io.IOException
import java.lang.ref.WeakReference
import java.net.URI
import java.nio.ByteBuffer
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.CancellationException
import java.util.concurrent.Future
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.UUID
import kotlin.math.roundToInt

/** A private MP4 valid only until its lease expires or is cancelled. No image crosses a JS bridge. */
data class RelayReplayMedia(
    val file: File? = null,
    val width: Int = 0,
    val height: Int = 0,
    val durationMs: Long = 0,
    val startedBeforeEventMs: Long = 0,
    val endedBeforeEventMs: Long = 0,
    val omitted: String? = null,
    val expiresAt: Long,
) : AutoCloseable {
    val byteSize: Long get() = file?.length() ?: 0
    private val releaser = AtomicReference<(() -> Unit)?>(null)
    internal fun borrowed(release: () -> Unit) { releaser.set(release) }
    internal fun forgetRelease() { releaser.set(null) }
    fun release() { releaser.getAndSet(null)?.invoke() }
    override fun close() = release()
}

/** Shared native recorder used by the optional Kotlin facade and React Native adapter. */
class RelayReplayCapture(
    private val application: Application,
    fps: Int?,
    private val sourceSize: ((Activity) -> Pair<Int, Int>?)?,
    private val sourceCapture: ((Activity, Bitmap, (Boolean) -> Unit) -> Unit)?,
    private val sourceIdentity: Any?,
) {
    constructor(application: Application, fps: Int? = null) : this(application, fps, null, null, null)
    init {
        require((sourceSize == null) == (sourceCapture == null))
        require(sourceSize == null || sourceIdentity != null)
    }
    private val fps = fps?.takeIf { it in 1..10 }
    private val owners = mutableSetOf<Owner>()
    @Volatile private var destroyed = false
    private class Preview(val owner: Owner, val lease: Lease, var callback: ((RelayReplayMedia) -> Unit)? = null)
    @Volatile private var preview: Preview? = null
    val currentFps: Int?
        get() = synchronized(this) {
            if (destroyed) null else owners.firstNotNullOfOrNull { owner ->
                val engine = owner.engine
                if (!owner.detached && owner.destination.captureEnabled && engine?.retiring == false) engine.currentFps else null
            }
        }

    @Synchronized fun attach(destination: RelayReplayDestination): RelayReplayAttachment {
        val key = Scope(application, scope(destination), destination.teamId, destination.appId, sourceIdentity)
        synchronized(registry) {
            bindWaiting()
            val engine = if (!destroyed && destination.captureEnabled && Build.VERSION.SDK_INT >= 26) {
                registry[key]?.takeIf { !it.retiring && it.fps == fps } ?: if (registry.isNotEmpty()) null else Engine(application, fps, sourceSize, sourceCapture).also { registry[key] = it }
            } else null
            return Owner(destination, key, engine).also { owner ->
                owners.add(owner); engine?.addOwner(owner)
                if (!destroyed && destination.captureEnabled && Build.VERSION.SDK_INT >= 26 && engine == null && registry.values.any { it.retiring }) waiting.add(owner)
            }
        }
    }

    /** Supplies an already-resumed host when a native bridge initializes after onResume. */
    fun observe(activity: Activity) { synchronized(this) { owners.toList() }.forEach { it.observe(activity) } }

    /** A native bridge lost its host. Discard rolling history while preserving frozen submissions. */
    fun invalidateCaptureSource() {
        val current = synchronized(this) { owners.toList() }
        current.forEach { it.observed.clear() }
        current.mapNotNull(Owner::engine).distinct().forEach { it.invalidateCaptureSource() }
    }

    /** An asynchronous bridge supplies the original event time, before its platform call was queued. */
    fun freezeAt(attachment: RelayReplayAttachment, submissionId: String, activity: Activity?, captureEnabled: Boolean, isRetry: Boolean, invokedAtEpochMs: Long): RelayReplayLease {
        val owner = attachment as? Owner ?: throw IllegalArgumentException("Replay requires this recorder's attachment.")
        require(owner.capture === this && invokedAtEpochMs >= 0)
        val age = (System.currentTimeMillis() - invokedAtEpochMs).coerceIn(0, LEASE_MILLIS)
        return owner.freezeAt(submissionId, activity, captureEnabled, isRetry, age)
    }

    /** Freezes a distinct offline lease. Native bridges can queue its materialization themselves. */
    fun freezePreview(attachment: RelayReplayAttachment): RelayReplayLease {
        val owner = attachment as? Owner ?: throw IllegalArgumentException("Preview requires this recorder's attachment.")
        require(owner.capture === this) { "Preview requires this recorder's attachment." }
        synchronized(this) {
            if (preview != null) return Lease(owner, UUID.randomUUID().toString(), SystemClock.uptimeMillis(), "busy")
            val lease = owner.freeze(UUID.randomUUID().toString(), null, true, false) as Lease
            preview = Preview(owner, lease)
            return lease
        }
    }

    fun preview(callback: (RelayReplayMedia) -> Unit): AutoCloseable {
        val owner = synchronized(this) {
            owners.firstOrNull { it.destination.captureEnabled && it.engine?.retiring == false }
                ?: owners.firstOrNull { it.destination.captureEnabled }
        }
        if (owner == null) { main.post { runCatching { callback(omission(if (destroyed) "destroyed" else "recording-disabled")) } }; return AutoCloseable {} }
        val lease = freezePreview(owner) as Lease
        val request = synchronized(this) { preview?.takeIf { it.lease === lease }?.also { it.callback = callback } }
        if (request == null) { main.post { runCatching { callback(omission(lease.reason ?: "cancelled", lease)) } }; return AutoCloseable {} }
        materialize(lease) { media ->
            if (lease.cancelled.get() || SystemClock.elapsedRealtime() >= lease.deadline) { owner.cancel(lease); return@materialize }
            val done = synchronized(this) { if (preview === request) request.callback.also { request.callback = null } else null }
            if (done == null) { owner.cancel(lease); return@materialize }
            media.borrowed { owner.cancel(lease) }
            if (!runCatching { done(media) }.isSuccess || media.file == null) media.release()
        }
        return AutoCloseable { owner.cancel(lease) }
    }

    private fun previewCancelled(lease: Lease) {
        if (preview?.lease !== lease) return
        main.post {
            val done = synchronized(this) { preview?.takeIf { it.lease === lease }?.let { it.callback.also { _ -> it.callback = null } } }
            if (done != null) runCatching { done(omission(if (SystemClock.elapsedRealtime() >= lease.deadline) "expired" else "cancelled", lease)) }
        }
    }

    private fun previewReleased(lease: Lease) {
        if (preview?.lease === lease) main.post { synchronized(this) { if (preview?.lease === lease) preview = null } }
    }

    private fun previewTimedOut(lease: Lease) {
        val request = synchronized(this) { preview?.takeIf { it.lease === lease } } ?: return
        val done = synchronized(this) { request.callback.also { request.callback = null } }
        if (done != null) runCatching { done(omission("timeout", lease)) }
        request.owner.cancel(lease)
    }

    fun materialize(lease: RelayReplayLease, callback: (RelayReplayMedia) -> Unit) {
        val value = lease as? Lease
        if (value == null || value.owner.capture !== this) { main.post { runCatching { callback(omission("cancelled")) } }; return }
        if (synchronized(value.owner) { value.owner.leases[value.id] !== value }) {
            main.post { runCatching { callback(omission(value.reason ?: "resource-pressure", value)) } }; return
        }
        run(value, { reason -> main.post { runCatching { callback(omission(reason, value)) } } }) { media, _ -> main.post { runCatching { callback(media) } } }
    }

    fun clear() {
        synchronized(this) { preview }?.let { it.owner.cancel(it.lease) }
        val current = synchronized(this) { owners.toList() }
        current.forEach { owner -> synchronized(owner) { owner.leases.values.toList() }.forEach(owner::cancel) }
        current.mapNotNull(Owner::engine).distinct().forEach { it.clear() }
    }

    fun destroy() {
        val current = synchronized(this) { if (destroyed) return; destroyed = true; owners.toList() }
        current.forEach(Owner::detach)
        synchronized(this) { preview }?.let { it.owner.cancel(it.lease) }
    }

    internal fun deliver(lease: RelayReplayLease, send: (String, RelayReplayMedia, ReplayJob) -> Unit) {
        val value = lease as? Lease ?: return
        if (value.owner.capture !== this) return
        if (synchronized(value.owner) { value.owner.leases[value.id] !== value }) return
        run(value) { media, job -> send(value.id, media, job); value.owner.cancel(value) }
    }

    private fun run(lease: Lease, rejected: ((String) -> Unit)? = null, action: (RelayReplayMedia, ReplayJob) -> Unit) {
        if (lease.cancelled.get() || SystemClock.elapsedRealtime() >= lease.deadline) { rejected?.invoke("expired"); return }
        if (!lease.started.compareAndSet(false, true)) { rejected?.invoke("already-submitted"); return }
        val engine = lease.owner.engine
        val job = ReplayJob(minOf(lease.deadline, SystemClock.elapsedRealtime() + JOB_MILLIS))
        lease.job = job
        val task = Runnable {
            if (!job.start()) return@Runnable
            var succeeded = false
            try {
                job.check()
                val media = lease.media ?: try {
                    if (lease.cancelled.get()) omission("cancelled", lease) else engine?.mux(lease, job) ?: omission(lease.reason ?: "no-history", lease)
                } catch (_: Exception) {
                    lease.file?.let { runCatching { it.delete() } }; lease.file = null
                    omission(if (job.expired()) "timeout" else "encoding-failed", lease)
                }
                lease.media = media
                val available = if (media.file != null && !media.file.isFile) omission("file-unavailable", lease) else media
                job.check(); action(available, job); succeeded = true
            } catch (_: Exception) {
                if (SystemClock.elapsedRealtime() >= lease.deadline) lease.owner.cancel(lease)
            } finally {
                job.release(); lease.timeout?.let(main::removeCallbacks); lease.timeout = null
                if (lease.cancelled.get()) lease.cleanup() else if (!succeeded) lease.started.set(false)
            }
        }
        try {
            val executor = engine?.uploads ?: fallbackUploads
            lease.future = executor.submit(task)
            lease.timeout = Runnable { if (!job.finished.get()) {
                job.cancel(); lease.future?.cancel(true)
                if (job.cancelBeforeStart()) { lease.timeout = null; lease.started.set(false) }
                previewTimedOut(lease)
            } }.also { main.postDelayed(it, (job.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0)) }
        } catch (_: Exception) {
            job.cancel(); lease.future?.cancel(true)
            if (job.cancelBeforeStart()) {
                job.release()
                if (lease.cancelled.get() || SystemClock.elapsedRealtime() >= lease.deadline) lease.owner.cancel(lease)
                else lease.started.set(false)
            }
            rejected?.invoke("busy")
        }
    }

    private inner class Owner(val destination: RelayReplayDestination, val key: Scope, @Volatile var engine: Engine?) : RelayReplayAttachment {
        val capture get() = this@RelayReplayCapture
        val leases = mutableMapOf<String, Lease>()
        @Volatile var detached = false
        @Volatile var observed = WeakReference<Activity>(null)

        fun observe(activity: Activity) { observed = WeakReference(activity); synchronized(registry) { bindWaiting() }; engine?.observe(activity) }

        override fun freeze(submissionId: String, activity: Activity?, captureEnabled: Boolean, isRetry: Boolean): RelayReplayLease {
            return freezeAt(submissionId, activity, captureEnabled, isRetry, 0)
        }

        fun freezeAt(submissionId: String, activity: Activity?, captureEnabled: Boolean, isRetry: Boolean, ageMillis: Long): RelayReplayLease {
            val now = (SystemClock.uptimeMillis() - ageMillis).coerceAtLeast(0)
            val elapsed = SystemClock.elapsedRealtime()
            val deadline = elapsed + LEASE_MILLIS - ageMillis
            synchronized(this) {
                synchronized(registry) { bindWaiting() }
                leases.values.filter { elapsed >= it.deadline }.toList().forEach(::cancel)
                leases[submissionId]?.takeIf { !it.cancelled.get() && elapsed < it.deadline }?.let { current ->
                    if (captureEnabled && destination.captureEnabled) return current
                    cancel(current)
                }
                if (leases.size >= 4) return Lease(this, submissionId, now, "resource-pressure", deadline = deadline)
                val reason = when {
                    detached || destroyed -> "destroyed"
                    !captureEnabled || !destination.captureEnabled -> "capture-disabled"
                    ageMillis >= LEASE_MILLIS -> "expired"
                    isRetry -> "retry-no-history"
                    Build.VERSION.SDK_INT < 26 -> "unsupported-platform"
                    engine == null -> "configuration-conflict"
                    else -> null
                }
                if (reason == null && activity != null) engine?.observe(activity)
                val lease = engine?.freeze(this, submissionId, now, deadline, reason, activity) ?: Lease(this, submissionId, now, reason ?: "no-history", deadline = deadline)
                leases[submissionId] = lease
                lease.expiry = Runnable { cancel(lease) }.also { main.postDelayed(it, (lease.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0)) }
                return lease
            }
        }

        override fun accepted(lease: RelayReplayLease) = Unit

        override fun cancel(lease: RelayReplayLease) {
            val value = lease as? Lease ?: return
            if (value.owner !== this || !value.cancelled.compareAndSet(false, true)) return
            previewCancelled(value)
            value.job?.cancel(); value.future?.cancel(true)
            synchronized(this) { if (leases[value.id] === value) leases.remove(value.id) }
            val job = value.job
            if (job == null || job.cancelBeforeStart() || job.finished.get()) value.cleanup()
        }

        override fun detach() {
            val current = synchronized(this) { if (detached) return; detached = true; leases.values.toList() }
            current.forEach(::cancel)
            synchronized(this@RelayReplayCapture) { owners.remove(this) }
            val retire = synchronized(registry) {
                waiting.remove(this)
                val currentEngine = engine
                if (currentEngine != null && currentEngine.removeOwner(this) && registry[key] === currentEngine) currentEngine.also { it.retiring = true } else null
            }
            retire?.destroy()
        }
    }

    private class Lease(val owner: Owner, val id: String, val invoked: Long, var reason: String?, var frames: List<ReplayFrame> = emptyList(), var format: MediaFormat? = null, val reserved: Long = 0,
                        val deadline: Long = SystemClock.elapsedRealtime() + LEASE_MILLIS) : RelayReplayLease {
        val expiresAt = System.currentTimeMillis() + (deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0)
        val cancelled = AtomicBoolean(false)
        val started = AtomicBoolean(false)
        private val cleaned = AtomicBoolean(false)
        @Volatile var job: ReplayJob? = null
        @Volatile var future: Future<*>? = null
        @Volatile var file: File? = null
        @Volatile var media: RelayReplayMedia? = null
        var expiry: Runnable? = null
        var timeout: Runnable? = null
        fun cleanup() {
            if (!cleaned.compareAndSet(false, true)) return
            expiry?.let(main::removeCallbacks); expiry = null; timeout?.let(main::removeCallbacks); timeout = null
            frames.forEach { it.bytes.fill(0) }; frames = emptyList(); format = null
            file?.let { runCatching { it.delete() } }; file = null; media?.forgetRelease(); media = null
            owner.engine?.release(this)
            owner.capture.previewReleased(this)
        }
    }

    @TargetApi(26)
    private class Engine(
        val application: Application,
        val fps: Int?,
        private val sourceSize: ((Activity) -> Pair<Int, Int>?)?,
        private val sourceCapture: ((Activity, Bitmap, (Boolean) -> Unit) -> Unit)?,
    ) {
        private val lock = Any()
        private val buffer = ReplayBuffer()
        private val owners = mutableSetOf<Owner>()
        private val leases = mutableSetOf<Lease>()
        private val thread = HandlerThread("RelayReplayCodec").apply { start() }
        private val codec = Handler(thread.looper)
        private var uploadsStopped = false
        private var codecStopped = false
        @Volatile var retiring = false
        val uploads = uploadExecutor { synchronized(lock) { uploadsStopped = true }; retireIfReady() }
        private var encoder: ReplayEncoder? = null
        private val cadences = mutableMapOf<Long, Long>()
        private var format: MediaFormat? = null
        private var host = WeakReference<Activity>(null)
        private var resumed = false
        @Volatile private var destroyed = false
        @Volatile var currentFps: Int? = null
            private set
        private var generation = 0L
        private var bitmapBusy = false
        private var bitmapBytes = 0L
        private var reason = "no-history"
        private val automatic = ReplayAutoPolicy()
        private var captureStarted = 0L
        private var frameMillis = 0.0
        private var missedSample = false
        private var budgetPressure = false
        private var nextTickAt = 0L
        private var lastSignals = SystemClock.uptimeMillis()
        private var lastCpu = Process.getElapsedCpuTime()
        private var lastKeyframeRequest = 0L
        private val lifecycle = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) = observe(activity, true)
            override fun onActivityPaused(activity: Activity) { if (host.get() === activity) { resumed = false; clear("background", false); host.clear() } }
            override fun onActivityDestroyed(activity: Activity) = onActivityPaused(activity)
            override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
        }
        private val tick = object : Runnable {
            override fun run() {
                if (destroyed) return
                if (fps == null && nextTickAt > 0 && SystemClock.uptimeMillis() - nextTickAt > 100) synchronized(lock) { missedSample = true }
                try { sample() } catch (_: Exception) { clear("capture-failed", false) }
                if (resumed) {
                    nextTickAt = SystemClock.uptimeMillis() + (1_000L / (fps ?: automatic.fps)).coerceAtLeast(100)
                    main.postAtTime(this, nextTickAt)
                }
            }
        }
        private val drain = object : Runnable {
            override fun run() {
                if (destroyed || !resumed || encoder == null) return
                try { encoder?.drain(); synchronized(lock) { format = encoder?.format } } catch (_: Exception) { clear("encoding-failed", false) }
                catch (_: OutOfMemoryError) { clear("resource-pressure", false) }
                if (!destroyed && resumed && encoder != null) codec.postDelayed(this, 100)
            }
        }

        init {
            try { application.registerActivityLifecycleCallbacks(lifecycle); codec.post { try { ReplayCache.pruneOnce(application.cacheDir) } catch (_: Exception) { } } }
            catch (error: Exception) { uploads.shutdownNow(); thread.quitSafely(); throw error }
        }

        fun addOwner(owner: Owner) { synchronized(lock) { owners.add(owner) } }
        fun removeOwner(owner: Owner): Boolean = synchronized(lock) { owners.remove(owner); owners.isEmpty() }

        fun observe(activity: Activity, fromResume: Boolean = false) {
            main.post {
                try {
                    if (destroyed || activity.isDestroyed || activity.isFinishing || activity.isChangingConfigurations || (!fromResume && !eligible(activity))) return@post
                    synchronized(lock) { owners.toList() }.forEach { owner -> synchronized(owner) { owner.leases.values.filter { SystemClock.elapsedRealtime() >= it.deadline }.toList() }.forEach(owner::cancel) }
                    if (host.get() === activity && resumed) return@post
                    if (host.get() !== activity) { clear("window-changed", false); host = WeakReference(activity) }
                    resumed = true; nextTickAt = SystemClock.uptimeMillis(); main.removeCallbacks(tick); main.post(tick)
                } catch (_: Exception) { clear("capture-failed", false) }
            }
        }

        fun invalidateCaptureSource() {
            currentFps = null
            val invalidate = {
                resumed = false; host.clear(); main.removeCallbacks(tick)
                clear("capture-unavailable", false)
            }
            if (Looper.myLooper() == main.looper) invalidate() else main.post(invalidate)
        }

        fun clear(reason: String = "cleared", cancelLeases: Boolean = true) {
            currentFps = null
            val current = synchronized(lock) { generation++; buffer.clear(); format = null; this.reason = reason; if (cancelLeases) leases.toList() else emptyList() }
            current.forEach { it.owner.cancel(it) }
            codec.post { codec.removeCallbacks(drain); val currentEncoder = encoder; encoder = null; cadences.clear(); runCatching { currentEncoder?.close() } }
        }

        fun destroy() {
            destroyed = true; resumed = false
            main.removeCallbacks(tick); host.clear()
            runCatching { application.unregisterActivityLifecycleCallbacks(lifecycle) }
            clear("destroyed"); uploads.shutdownNow()
            codec.post { codec.removeCallbacks(drain); synchronized(lock) { codecStopped = true }; thread.quitSafely(); retireIfReady() }
        }

        fun freeze(owner: Owner, id: String, invoked: Long, deadline: Long, omission: String?, activity: Activity?): Lease = synchronized(lock) {
            if (omission != null) return@synchronized Lease(owner, id, invoked, omission, deadline = deadline)
            val source = host.get()
            val unavailable = try {
                when {
                    !resumed || source == null || (activity != null && source !== activity) || !eligible(source) -> "no-foreground-window"
                    (source.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0 -> "protected-content"
                    else -> null
                }
            } catch (_: Exception) { "capture-failed" }
            if (unavailable != null) return@synchronized Lease(owner, id, invoked, unavailable, deadline = deadline)
            if (sourceSize != null && try { sourceSize.invoke(source!!)?.let { it.first > 0 && it.second > 0 } != true } catch (_: Exception) { true }) {
                clear("capture-unavailable", false)
                return@synchronized Lease(owner, id, invoked, "capture-unavailable", deadline = deadline)
            }
            val eligible = buffer.eligible(invoked * 1_000)
            val bytes = eligible.sumOf { it.bytes.size.toLong() }
            val reserve = bytes * 2 + 128 * 1024
            if (eligible.isEmpty() || format == null) return@synchronized Lease(owner, id, invoked, reason, deadline = deadline)
            if (leases.size >= 4 || buffer.byteSize + bitmapBytes + leases.sumOf(Lease::reserved) + reserve > TOTAL_BYTES)
                return@synchronized Lease(owner, id, invoked, "resource-pressure", deadline = deadline)
            val copied = ArrayList<ReplayFrame>()
            try {
                eligible.forEach { copied.add(it.copy(bytes = it.bytes.copyOf())) }
                Lease(owner, id, invoked, null, copied, copyFormat(format!!), reserve, deadline).also { leases.add(it) }
            } catch (_: Exception) { copied.forEach { it.bytes.fill(0) }; Lease(owner, id, invoked, "encoding-failed", deadline = deadline) }
            catch (_: OutOfMemoryError) { copied.forEach { it.bytes.fill(0) }; Lease(owner, id, invoked, "resource-pressure", deadline = deadline) }
        }

        fun release(lease: Lease) { synchronized(lock) { leases.remove(lease) }; retireIfReady() }

        private fun retireIfReady() {
            val settled = synchronized(lock) { destroyed && codecStopped && uploadsStopped && !bitmapBusy && leases.isEmpty() }
            if (settled) synchronized(registry) { registry.entries.removeAll { it.value === this }; bindWaiting() }
        }

        fun mux(lease: Lease, job: ReplayJob): RelayReplayMedia {
            lease.reason?.let { return omission(it, lease) }
            val frames = lease.frames
            val mediaFormat = lease.format
            if (lease.cancelled.get() || frames.isEmpty() || mediaFormat == null) return omission("no-history", lease)
            val first = frames.first().timestampUs
            val last = frames.last()
            val clipEnd = minOf(lease.invoked, last.timestampUs / 1_000 + last.cadenceUs / 1_000)
            val duration = clipEnd - first / 1_000
            if (duration <= 0 || duration > 10_000) return omission("no-history", lease)
            job.check()
            val file = ReplayCache.create(application.cacheDir, lease.expiresAt).also { lease.file = it }
            var muxer: MediaMuxer? = null
            var started = false
            try {
                val writer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4).also { muxer = it }
                val track = writer.addTrack(mediaFormat); writer.start(); started = true
                frames.forEach { frame ->
                    job.check(); val info = android.media.MediaCodec.BufferInfo().apply { set(0, frame.bytes.size, frame.timestampUs - first, if (frame.keyframe) android.media.MediaCodec.BUFFER_FLAG_KEY_FRAME else 0) }
                    writer.writeSampleData(track, ByteBuffer.wrap(frame.bytes), info)
                }
                writer.writeSampleData(track, ByteBuffer.allocate(0), android.media.MediaCodec.BufferInfo().apply { set(0, 0, clipEnd * 1_000 - first, android.media.MediaCodec.BUFFER_FLAG_END_OF_STREAM) })
                job.check(); writer.stop(); started = false
                if (file.length() + frames.sumOf { it.bytes.size.toLong() } > lease.reserved) throw IllegalStateException("Replay storage limit exceeded")
                return RelayReplayMedia(file, mediaFormat.getInteger(MediaFormat.KEY_WIDTH), mediaFormat.getInteger(MediaFormat.KEY_HEIGHT),
                    duration, lease.invoked - first / 1_000, lease.invoked - clipEnd,
                    expiresAt = lease.expiresAt)
            } finally { if (started) runCatching { muxer?.stop() }; runCatching { muxer?.release() } }
        }

        private fun sample() {
            val activity = host.get()
            if (!resumed || activity == null || !eligible(activity)) { clear("no-foreground-window", false); return }
            if ((activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0) { clear("protected-content", false); return }
            val view = activity.window.peekDecorView()
            if (view == null || view.width <= 0 || view.height <= 0) { currentFps = null; return }
            val dimensions = if (sourceSize == null) view.width to view.height else sourceSize.invoke(activity)
            if (dimensions == null || dimensions.first <= 0 || dimensions.second <= 0) { clear("capture-unavailable", false); return }
            signals()
            currentFps = fps ?: automatic.fps
            val scale = minOf(1.0, 720.0 / maxOf(dimensions.first, dimensions.second))
            val width = maxOf(2, ((dimensions.first * scale).roundToInt() / 2) * 2)
            val height = maxOf(2, ((dimensions.second * scale).roundToInt() / 2) * 2)
            val bytes = width.toLong() * height * 4
            val epoch: Long
            synchronized(lock) {
                buffer.trim(SystemClock.uptimeMillis() * 1_000)
                if (bitmapBusy) { if (fps == null) missedSample = true; return }
                if (buffer.byteSize + leases.sumOf(Lease::reserved) + bytes > TOTAL_BYTES) {
                    if (fps == null) { missedSample = true; budgetPressure = true }; return
                }
                bitmapBusy = true; bitmapBytes = bytes; epoch = generation
                if (fps == null) captureStarted = SystemClock.uptimeMillis()
            }
            val bitmap = try { Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888) }
            catch (_: Exception) { releaseBitmap(null); return }
            catch (_: OutOfMemoryError) { releaseBitmap(null); return }
            val requestedAtUs = SystemClock.uptimeMillis() * 1_000
            val cadenceUs = 1_000_000L / (fps ?: automatic.fps)
            val completed = AtomicBoolean(false)
            try {
                val captured = callback@{ ok: Boolean ->
                    if (!completed.compareAndSet(false, true)) return@callback
                    val timestampUs = if (sourceCapture == null) requestedAtUs else SystemClock.uptimeMillis() * 1_000
                    val usable = try { ok && resumed && host.get() === activity && eligible(activity) && (activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) == 0 && synchronized(lock) { epoch == generation } } catch (_: Exception) { false }
                    if (!usable) { releaseBitmap(bitmap); return@callback }
                    try { if (!codec.post {
                        try {
                            if (destroyed || !resumed || host.get() !== activity || !eligible(activity) || synchronized(lock) { epoch != generation }) return@post
                            if ((activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0) { clear("protected-content", false); return@post }
                            if (sourceSize != null && encoder?.let { it.width != width || it.height != height } == true) { clear("source-changed", false); return@post }
                            if (encoder == null) { encoder = ReplayEncoder(width, height) { frame -> synchronized(lock) {
                                val cadence = cadences.remove(frame.timestampUs) ?: cadenceUs
                                if (epoch == generation) {
                                    val available = (TOTAL_BYTES - bitmapBytes - leases.sumOf(Lease::reserved)).coerceIn(0, ReplayBuffer.MAX_BYTES.toLong()).toInt()
                                    buffer.add(frame.copy(cadenceUs = cadence), available); reason = "no-history"
                                } else frame.bytes.fill(0)
                            } }; codec.postDelayed(drain, 100) }
                            if (timestampUs / 1_000 - lastKeyframeRequest >= 1_000) { encoder?.requestKeyframe(); lastKeyframeRequest = timestampUs / 1_000 }
                            cadences[timestampUs] = cadenceUs
                            if (cadences.size > 20) cadences.remove(cadences.keys.min())
                            encoder?.encode(bitmap, timestampUs)
                            synchronized(lock) { format = encoder?.format }
                        } catch (_: Exception) { clear("encoding-failed", false) }
                        catch (_: OutOfMemoryError) { clear("resource-pressure", false) }
                        finally { releaseBitmap(bitmap) }
                    }) releaseBitmap(bitmap) } catch (_: Exception) { releaseBitmap(bitmap) }
                }
                if (sourceCapture != null) sourceCapture.invoke(activity, bitmap, captured)
                else PixelCopy.request(activity.window, bitmap, { status -> captured(status == PixelCopy.SUCCESS) }, main)
            } catch (_: Exception) { if (completed.compareAndSet(false, true)) releaseBitmap(bitmap) }
            catch (_: OutOfMemoryError) { if (completed.compareAndSet(false, true)) releaseBitmap(bitmap) }
        }

        private fun releaseBitmap(bitmap: Bitmap?) {
            runCatching { bitmap?.recycle() }
            synchronized(lock) {
                if (fps == null && captureStarted > 0) {
                    if (bitmap == null) { budgetPressure = true; missedSample = true }
                    else {
                        val elapsed = (SystemClock.uptimeMillis() - captureStarted).coerceAtLeast(1).toDouble()
                        frameMillis = if (frameMillis == 0.0) elapsed else frameMillis * 0.75 + elapsed * 0.25
                    }
                }
                captureStarted = 0; bitmapBusy = false; bitmapBytes = 0
            }
            retireIfReady()
        }

        private fun signals() {
            if (fps != null) return
            val now = SystemClock.uptimeMillis(); if (now - lastSignals < 2_500) return
            val cpu = Process.getElapsedCpuTime()
            val cost: Double; val missed: Boolean; val pressure: Boolean
            synchronized(lock) { cost = frameMillis; missed = missedSample; pressure = budgetPressure; missedSample = false; budgetPressure = false }
            try {
                val runtime = Runtime.getRuntime()
                val memoryPressure = (runtime.totalMemory() - runtime.freeMemory()).toDouble() / runtime.maxMemory() > 0.8
                val cpuPressure = lastSignals > 0 && (cpu - lastCpu).toDouble() / (now - lastSignals) > 0.7
                val power = application.getSystemService(PowerManager::class.java)
                val battery = application.getSystemService(BatteryManager::class.java)?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
                val thermal = Build.VERSION.SDK_INT >= 29 && power?.currentThermalStatus?.let { it >= PowerManager.THERMAL_STATUS_MODERATE } == true
                automatic.update(pressure || memoryPressure || power?.isPowerSaveMode == true || battery in 0..14 || thermal, cpuPressure, cost, missed)
            } catch (_: Exception) { automatic.update(true, false, cost, true) }
            lastSignals = now; lastCpu = cpu
        }

        private fun eligible(activity: Activity): Boolean = !activity.isDestroyed && !activity.isFinishing && !activity.isChangingConfigurations && activity.hasWindowFocus() && activity.window.peekDecorView()?.isAttachedToWindow == true
    }

    companion object {
        private const val LEASE_MILLIS = 60_000L
        private const val JOB_MILLIS = 30_000L
        private const val TOTAL_BYTES = 8 * 1024 * 1024L
        private val main = Handler(Looper.getMainLooper())
        private data class Scope(val application: Application, val backend: String, val teamId: String, val appId: String, val sourceIdentity: Any?)
        private val registry = mutableMapOf<Scope, Engine>()
        private val waiting = mutableSetOf<Owner>()
        private fun bindWaiting() {
            waiting.removeAll { it.detached || it.capture.destroyed || !it.destination.captureEnabled }
            if (registry.isNotEmpty()) return
            val next = waiting.firstOrNull() ?: return
            val engine = try { Engine(next.key.application, next.capture.fps, next.capture.sourceSize, next.capture.sourceCapture) } catch (_: Exception) { return }
            registry[next.key] = engine
            val cohort = waiting.filter { it.key == next.key && it.capture.fps == next.capture.fps }
            waiting.removeAll(cohort.toSet())
            var attached = false
            cohort.forEach { owner -> if (!owner.detached && !owner.capture.destroyed) {
                owner.engine = engine; engine.addOwner(owner); attached = true; owner.observed.get()?.let(engine::observe)
            } }
            if (!attached) { engine.retiring = true; engine.destroy() }
        }
        private val fallbackUploads by lazy { uploadExecutor() }
        private fun uploadExecutor(stopped: (() -> Unit)? = null) = object : ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(4), { task -> Thread(task, "RelayReplayUpload").apply { isDaemon = true } }) {
            override fun terminated() { stopped?.invoke() }
        }.apply { allowCoreThreadTimeOut(true) }
        private fun scope(value: RelayReplayDestination): String {
            val uri = URI(value.baseUrl.trimEnd('/'))
            val port = if (uri.port >= 0) uri.port else if (uri.scheme.equals("https", true)) 443 else 80
            return "${uri.scheme?.lowercase()}://${uri.host?.lowercase()}:$port${uri.rawPath}"
        }
        private fun omission(reason: String, lease: Lease? = null) = RelayReplayMedia(omitted = reason, expiresAt = lease?.expiresAt ?: System.currentTimeMillis())
        private fun copyFormat(value: MediaFormat): MediaFormat = MediaFormat.createVideoFormat("video/avc", value.getInteger(MediaFormat.KEY_WIDTH), value.getInteger(MediaFormat.KEY_HEIGHT)).apply {
            listOf("csd-0", "csd-1").forEach { key -> value.getByteBuffer(key)?.duplicate()?.let { buffer -> val bytes = ByteArray(buffer.remaining()); buffer.get(bytes); setByteBuffer(key, ByteBuffer.wrap(bytes)) } }
        }
    }
}

internal object ReplayCache {
    private val pruned = AtomicBoolean(false)
    private val ownedName = Regex("^(\\d{1,19})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.mp4$")
    fun create(cache: File, expiresAt: Long): File {
        val folder = File(cache, "relay-replay")
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("Replay cache is unavailable")
        return File(folder, "$expiresAt-${UUID.randomUUID()}.mp4").also { if (!it.createNewFile()) throw IOException("Replay cache file is unavailable") }
    }
    fun pruneOnce(cache: File) { if (pruned.compareAndSet(false, true)) runCatching { prune(cache, System.currentTimeMillis()) } }
    fun prune(cache: File, now: Long) {
        File(cache, "relay-replay").listFiles()?.forEach { file ->
            val expiry = ownedName.matchEntire(file.name)?.groupValues?.get(1)?.toLongOrNull()
            if (expiry != null && expiry <= now && file.isFile) runCatching { file.delete() }
        }
    }
}

internal class ReplayJob(val deadline: Long) {
    private val cancelled = AtomicBoolean(false)
    val finished = AtomicBoolean(false)
    private val state = AtomicInteger(0)
    @Volatile var disconnect: (() -> Unit)? = null
    @Volatile var input: InputStream? = null
    fun expired() = SystemClock.elapsedRealtime() >= deadline
    fun start() = state.compareAndSet(0, 1)
    fun cancelBeforeStart(): Boolean = state.compareAndSet(0, 2).also { if (it) finished.set(true) }
    fun check() { if (cancelled.get() || expired() || Thread.currentThread().isInterrupted) throw CancellationException() }
    fun cancel() { cancelled.set(true); runCatching { input?.close() }; runCatching { disconnect?.invoke() } }
    fun release() { state.set(2); finished.set(true); input = null; disconnect = null }
}
