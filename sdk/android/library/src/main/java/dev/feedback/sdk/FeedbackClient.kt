package dev.feedback.sdk

import android.app.Activity
import android.app.Application
import android.os.Handler
import android.os.Looper
import java.lang.ref.WeakReference
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.CancellationException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

private class TriggerInvocation(
    val id: String, activity: Activity?, val screenshotEnabled: Boolean,
    val callback: (Result<FeedbackInvocationResult>) -> Unit,
) {
    val source = WeakReference(activity)
    var report: FeedbackReport? = null
    // Disabling capture is permanent for this invocation, including while settings load.
    var captureAllowed = true
    var capture: CaptureHandle? = null
    var timeout: Runnable? = null
    var image: FeedbackScreenshot? = null
    var completion: FeedbackCompletion? = null
    var sending = false
}

internal class FeedbackDraft(
    val id: String,
    val invokedAt: String,
    val trigger: String,
    val app: FeedbackApp,
    val sdk: FeedbackSdk,
    val device: Map<String, Any?>,
    val context: Map<String, Any?>,
    source: Activity,
    val data: FeedbackPayload? = null,
) {
    var source = WeakReference(source)
    var sourceClassName = source.javaClass.name
    var awaitingRecreation = false
    val submission = SubmissionState()
    var message = ""
    var screenshot: FeedbackScreenshot? = null
    var completion: FeedbackCompletion? = null
    var submissionScreenshot: FeedbackScreenshot? = null
    var capture: CaptureHandle? = null
    var captureTimeout: Runnable? = null
    var presented = false
    var presentationStarted = false
    var form: FeedbackForm? = null
    var changed: (() -> Unit)? = null
    val presentationCallbacks = mutableListOf<(Result<Unit>) -> Unit>()
}

/**
 * In-app feedback. Choose a host callback or built-in delivery; keep the client alive until [destroy].
 * [onSubmit] runs on the main thread and must start asynchronous work without blocking it.
 */
class FeedbackClient private constructor(
    private val application: Application,
    configuration: FeedbackConfiguration,
    onSubmit: ((FeedbackReport, FeedbackCompletion) -> Unit)?,
    delivery: FeedbackDeliveryConfiguration?,
    private val remoteConfiguration: FeedbackDeliveryConfiguration?,
) {
    constructor(
        application: Application,
        configuration: FeedbackConfiguration = FeedbackConfiguration(),
        onSubmit: (FeedbackReport, FeedbackCompletion) -> Unit,
    ) : this(application, configuration, onSubmit, null, null)

    constructor(
        application: Application,
        configuration: FeedbackConfiguration = FeedbackConfiguration(),
        remoteConfiguration: FeedbackDeliveryConfiguration?,
        onSubmit: (FeedbackReport, FeedbackCompletion) -> Unit,
    ) : this(application, configuration, onSubmit, null, remoteConfiguration)

    constructor(
        application: Application,
        configuration: FeedbackConfiguration = FeedbackConfiguration(),
        delivery: FeedbackDeliveryConfiguration,
    ) : this(application, configuration, null, delivery, delivery)

    private val config = configuration.copy(context = emptyMap())
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { task -> Thread(task, "FeedbackScreenshot").apply { isDaemon = true } }
    private val capturer = ScreenshotCapturer(main, worker)
    private val sender = (delivery ?: remoteConfiguration)?.let(::FeedbackDelivery)
    private val tracker: ForegroundShake
    private var submissionHandler: ((FeedbackReport, FeedbackCompletion) -> Unit)? = onSubmit ?: sender!!::submit
    private val contextLock = Any()
    @Volatile private var context = JsonSnapshot.copyMap(configuration.context)
    @Volatile private var screenshotsAllowed = config.screenshotEnabled
    @Volatile private var runtime: FeedbackRuntimeConfiguration? = null
    private var localShakeEnabled = config.shakeEnabled
    private var shakeAllowed = true
    private var cancelConfiguration: (() -> Unit)? = null
    private val configurationCallbacks = mutableListOf<(Result<Unit>) -> Unit>()
    private val invocation = AtomicReference<TriggerInvocation?>()
    private val screenshotEnabled get() = screenshotsAllowed && (remoteConfiguration == null || runtime?.screenshotEnabled == true)
    @Volatile private var destroyed = false
    @Volatile internal var draft: FeedbackDraft? = null
        private set
    val isOpen: Boolean get() = draft != null

    init {
        require(config.appId == null || config.appId.isNotBlank()) { "appId cannot be blank." }
        require(config.sdkPlatform == "android" || config.sdkPlatform == "react-native") { "Unsupported native SDK platform." }
        tracker = ForegroundShake(application,
            onShake = { openInternal(it, FeedbackOpenOptions(), "shake", {}) },
            onResumed = { activity -> rebind(activity) },
            onPaused = { activity ->
                invocation.get()?.takeIf { it.source.get() === activity && !it.sending }?.let { operation ->
                    operation.captureAllowed = false
                    if (operation.capture != null) { operation.capture?.cancel(); operation.capture = null; sendEvent(operation) }
                }
                draft?.takeIf { it.source.get() === activity }?.let { current ->
                    if (!current.presentationStarted) discard(current, IllegalStateException("The invoking Activity left the foreground before feedback opened."))
                    else hideForm(current)
                }
            },
            onDestroyed = { activity ->
                draft?.takeIf { it.source.get() === activity }?.let { current ->
                    if (activity.isChangingConfigurations && current.presentationStarted) {
                        hideForm(current); current.awaitingRecreation = true; current.source.clear()
                    } else discard(current, CancellationException("The invoking Activity was destroyed."))
                }
            },
        )
        runOnMain {
            updateShake()
            if (remoteConfiguration != null) refreshConfiguration()
        }
    }

    /** Completion reports presentation, never delivery. Existing drafts are reused. */
    fun open(
        activity: Activity,
        options: FeedbackOpenOptions = FeedbackOpenOptions(),
        onPresented: (Result<Unit>) -> Unit = {},
    ) {
        val detached = options.copy(context = JsonSnapshot.copyMap(options.context ?: context), screenshotEnabled = options.screenshotEnabled && screenshotsAllowed)
        runOnMain { openInternal(activity, detached, "code", onPresented) }
    }

    fun invoke(value: Any? = null, activity: Activity? = null, options: FeedbackInvocationOptions = FeedbackInvocationOptions(),
               onResult: (Result<FeedbackInvocationResult>) -> Unit) = prepareInvocation(activity, options, onResult) { FeedbackPayload.snapshot(value) }

    fun invokePayload(payload: FeedbackPayload, activity: Activity? = null, options: FeedbackInvocationOptions = FeedbackInvocationOptions(),
                      onResult: (Result<FeedbackInvocationResult>) -> Unit) = prepareInvocation(activity, options, onResult) { payload }

    private fun prepareInvocation(activity: Activity?, options: FeedbackInvocationOptions, onResult: (Result<FeedbackInvocationResult>) -> Unit,
                                  payload: () -> FeedbackPayload) {
        if (destroyed) { runOnMain { onResult(Result.failure(CancellationException("The client was destroyed."))) }; return }
        if (draft != null) { runOnMain { onResult(Result.success(FeedbackInvocationResult("alreadyOpen"))) }; return }
        val id = options.reportId ?: UUID.randomUUID().toString()
        if (!id.matches(Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"))) {
            runOnMain { onResult(Result.failure(IllegalArgumentException("reportId must be a UUID."))) }; return
        }
        val operation = TriggerInvocation(id, activity, options.screenshotEnabled && screenshotsAllowed, onResult)
        if (!invocation.compareAndSet(null, operation)) {
            runOnMain { onResult(Result.failure(IllegalStateException("A trigger invocation is already in progress."))) }; return
        }
        try {
            val data = payload()
            val snapshotContext = JsonSnapshot.copyMap(options.context ?: context)
            val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
            runOnMain {
                if (invocation.get() !== operation) return@runOnMain
                if (destroyed) { finishInvocation(operation, Result.failure(CancellationException("The client was destroyed."))); return@runOnMain }
                if (draft != null) { finishInvocation(operation, Result.success(FeedbackInvocationResult("alreadyOpen"))); return@runOnMain }
                operation.report = FeedbackReport(id, timestamp, "code", "", AndroidDiagnostics.app(application, config),
                    FeedbackSdk(platform = config.sdkPlatform), AndroidDiagnostics.collect(activity ?: application), snapshotContext, null, "event", data)
                tracker.suppressed = true
                if (remoteConfiguration != null && runtime == null) refreshConfiguration { loaded ->
                    loaded.fold({ beginInvocation(operation) }, { finishInvocation(operation, Result.failure(it)) })
                } else beginInvocation(operation)
            }
        } catch (error: Exception) { runOnMain { finishInvocation(operation, Result.failure(error)) } }
    }

    private fun beginInvocation(operation: TriggerInvocation) {
        if (invocation.get() !== operation) return
        if (runtime?.enabled == false) { finishInvocation(operation, Result.failure(IllegalStateException("The trigger is disabled by the service."))); return }
        val host = operation.source.get()
        if (runtime?.type != "event") {
            val report = operation.report!!
            invocation.compareAndSet(operation, null); tracker.suppressed = draft != null
            if (host == null) { operation.callback(Result.failure(IllegalStateException("A foreground Activity is required for form triggers."))); return }
            openInternal(host, FeedbackOpenOptions(report.context, operation.captureAllowed && operation.screenshotEnabled), "code", { result ->
                operation.callback(result.map { FeedbackInvocationResult("presented") })
            }, report)
            return
        }
        operation.captureAllowed = operation.captureAllowed && screenshotEnabled && operation.screenshotEnabled
        if (!operation.captureAllowed || host == null || !tracker.canPresent(host) || !host.window.decorView.isAttachedToWindow) { sendEvent(operation); return }
        val timeout = Runnable {
            if (invocation.get() === operation && !operation.sending) {
                operation.capture?.cancel(); operation.capture = null; sendEvent(operation)
            }
        }
        operation.timeout = timeout; main.postDelayed(timeout, 5_000)
        val capture = capturer.capture(host) { image ->
            if (invocation.get() !== operation || operation.sending) { image?.clear(); return@capture }
            operation.capture = null
            if (operation.captureAllowed && tracker.canPresent(host)) operation.image = image else image?.clear()
            sendEvent(operation)
        }
        if (invocation.get() === operation && !operation.sending) operation.capture = capture else capture.cancel()
    }

    private fun sendEvent(operation: TriggerInvocation) {
        if (invocation.get() !== operation || operation.sending) return
        operation.sending = true
        operation.timeout?.let(main::removeCallbacks); operation.timeout = null
        val report = operation.report!!.copy(screenshot = if (operation.captureAllowed) operation.image else null)
        if ((report.screenshot?.byteSize ?: 0) > 8 * 1024 * 1024) {
            finishInvocation(operation, Result.failure(FeedbackInvocationException(operation.id, "Event screenshot exceeds 8 MiB. Retry with screenshotEnabled: false and the same reportId.")))
            return
        }
        val completion = FeedbackCompletion { error ->
            runOnMain {
                if (invocation.get() === operation) {
                    operation.completion = null
                    finishInvocation(operation, if (error == null) Result.success(FeedbackInvocationResult("submitted", operation.id))
                        else Result.failure(FeedbackInvocationException(operation.id)))
                }
            }
        }
        operation.completion = completion
        try { submissionHandler?.invoke(report, completion) ?: completion.failure("Submission is unavailable.") }
        catch (_: Exception) { completion.failure("Could not submit the event.") }
    }

    private fun finishInvocation(operation: TriggerInvocation, result: Result<FeedbackInvocationResult>) {
        if (!invocation.compareAndSet(operation, null)) return
        operation.capture?.cancel(); operation.capture = null
        operation.timeout?.let(main::removeCallbacks); operation.timeout = null
        operation.completion?.cancel(); operation.completion = null
        operation.image?.clear(); operation.image = null
        operation.report = null; operation.source.clear()
        tracker.suppressed = draft != null || invocation.get() != null
        runCatching { operation.callback(result) }
    }

    /** Seed a resumed host when initializing after its onResume; later lifecycle events update it. */
    fun setHostActivity(activity: Activity) { checkAlive(); runOnMain { if (!destroyed) tracker.attach(activity) } }

    fun setContext(value: Map<String, Any?>) {
        checkAlive()
        val detached = JsonSnapshot.copyMap(value)
        synchronized(contextLock) { checkAlive(); context = detached }
    }
    fun clearContext() { setContext(emptyMap()) }
    fun setScreenshotEnabled(enabled: Boolean) {
        checkAlive(); screenshotsAllowed = enabled
        if (!enabled) {
            val operation = invocation.get(); val current = draft
            runOnMain { removeScreenshot(operation, current) }
        }
    }
    private fun removeScreenshot(operation: TriggerInvocation? = invocation.get(), current: FeedbackDraft? = draft) {
        operation?.takeIf { invocation.get() === it }?.let { operation ->
            operation.captureAllowed = false
            if (!operation.sending && operation.capture != null) { operation.capture?.cancel(); operation.capture = null; sendEvent(operation) }
        }
        current?.takeIf { draft === it }?.let { current ->
            current.capture?.cancel(); current.capture = null
            current.screenshot?.clear(); current.screenshot = null
            if (!current.presentationStarted) {
                current.captureTimeout?.let(main::removeCallbacks); current.captureTimeout = null
                present(current)
            } else current.changed?.invoke()
        }
    }
    fun setShakeEnabled(enabled: Boolean) {
        checkAlive(); runOnMain {
            if (!destroyed) {
                if (remoteConfiguration == null) localShakeEnabled = enabled else shakeAllowed = enabled
                updateShake()
            }
        }
    }
    private fun updateShake() {
        tracker.enabled = if (remoteConfiguration == null) localShakeEnabled
            else runtime?.type == "form" && runtime?.enabled == true && runtime?.shakeEnabled == true && shakeAllowed
    }

    /** Initialization loads automatically. Use this callback to observe failures or reload settings. */
    fun refreshConfiguration(onComplete: (Result<Unit>) -> Unit = {}) {
        runOnMain {
            if (destroyed) { onComplete(Result.failure(CancellationException("Feedback client was destroyed."))); return@runOnMain }
            if (remoteConfiguration == null) { onComplete(Result.success(Unit)); return@runOnMain }
            configurationCallbacks.add(onComplete)
            if (cancelConfiguration != null) return@runOnMain
            cancelConfiguration = sender!!.loadConfiguration { result ->
                main.post {
                    if (destroyed) return@post
                    cancelConfiguration = null
                    val callbacks = configurationCallbacks.toList(); configurationCallbacks.clear()
                    result.onSuccess { settings ->
                        val previouslyLoaded = runtime != null
                        val changedType = previouslyLoaded && runtime?.type != settings.type
                        runtime = settings; updateShake()
                        if (changedType || (!settings.enabled && previouslyLoaded)) close() else if (!settings.screenshotEnabled) removeScreenshot()
                    }
                    callbacks.forEach { callback ->
                        runCatching { callback(if (destroyed) Result.failure(CancellationException("Feedback client was destroyed.")) else result.map { Unit }) }
                    }
                }
            }
        }
    }
    fun close() { runOnMain {
        // Cancellation callbacks can open a replacement form.
        val current = draft
        invocation.get()?.let { finishInvocation(it, Result.failure(CancellationException("Trigger invocation was cancelled."))) }
        current?.let { discard(it, CancellationException("Feedback was closed.")) }
    } }
    fun destroy() {
        runOnMain {
            if (!destroyed) {
                synchronized(contextLock) { destroyed = true; context = emptyMap() }
                invocation.get()?.let { finishInvocation(it, Result.failure(CancellationException("The client was destroyed."))) }
                cancelConfiguration?.invoke(); cancelConfiguration = null
                val callbacks = configurationCallbacks.toList(); configurationCallbacks.clear()
                callbacks.forEach { callback -> runCatching { callback(Result.failure(CancellationException("Feedback client was destroyed."))) } }
                draft?.let { discard(it, CancellationException("Feedback client was destroyed.")) }
                tracker.destroy(); worker.shutdown(); sender?.shutdown(); submissionHandler = null
            }
        }
    }

    private fun checkAlive() { check(!destroyed) { "FeedbackClient has been destroyed." } }
    private fun runOnMain(action: () -> Unit) { if (Looper.myLooper() == Looper.getMainLooper()) action() else main.post(action) }

    private fun rebind(activity: Activity) {
        // A posted bind runs after the host's onResume has finished.
        activity.window.decorView.post {
            val current = draft
            if (current != null && current.presentationStarted && tracker.isResumed(activity)) {
                if (current.source.get() === activity || (current.awaitingRecreation && current.sourceClassName == activity.javaClass.name)) {
                    current.source = WeakReference(activity); current.awaitingRecreation = false
                    showForm(current, activity)
                } else {
                    discard(current, CancellationException("The app moved to a different host Activity."))
                }
            }
        }
    }

    private fun openInternal(activity: Activity, options: FeedbackOpenOptions, trigger: String, presented: (Result<Unit>) -> Unit, prepared: FeedbackReport? = null) {
        if (destroyed) { presented(Result.failure(IllegalStateException("FeedbackClient has been destroyed."))); return }
        if (invocation.get() != null) { presented(Result.failure(IllegalStateException("A trigger invocation is already in progress."))); return }
        if (runtime?.type == "event") { presented(Result.failure(IllegalStateException("Use invoke(data) for an event trigger."))); return }
        if (remoteConfiguration != null && runtime?.enabled != true) {
            presented(Result.failure(IllegalStateException(if (runtime == null) "Feedback configuration is not loaded. Wait for refreshConfiguration() and try again." else "Feedback is disabled by the service.")))
            return
        }
        draft?.let {
            if (it.presented) presented(Result.success(Unit)) else {
                it.presentationCallbacks.add(presented)
                if (it.presentationStarted && tracker.canPresent(activity)) {
                    it.source = WeakReference(activity); it.sourceClassName = activity.javaClass.name; it.awaitingRecreation = false
                    showForm(it, activity)
                }
            }
            return
        }
        if (!tracker.canPresent(activity) || !activity.window.decorView.isAttachedToWindow) {
            presented(Result.failure(IllegalStateException("Feedback requires a live, attached foreground host Activity."))); return
        }
        tracker.attach(activity)
        val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
        val current = FeedbackDraft(
            prepared?.id ?: UUID.randomUUID().toString(), prepared?.invokedAt ?: timestamp, trigger, AndroidDiagnostics.app(application, config),
            FeedbackSdk(platform = config.sdkPlatform), prepared?.device ?: AndroidDiagnostics.collect(activity),
            options.context ?: context, activity, prepared?.data,
        )
        current.presentationCallbacks.add(presented)
        draft = current; tracker.suppressed = true
        if (!screenshotEnabled || !options.screenshotEnabled) { present(current); return }
        val timeout = Runnable {
            if (draft === current && !current.presentationStarted) {
                current.capture?.cancel(); current.capture = null; present(current)
            }
        }
        current.captureTimeout = timeout
        main.postDelayed(timeout, 5_000)
        val capture = capturer.capture(activity) { screenshot ->
            if (draft !== current || current.presentationStarted) { screenshot?.clear(); return@capture }
            current.captureTimeout?.let(main::removeCallbacks); current.captureTimeout = null
            current.capture = null
            if (screenshotEnabled) current.screenshot = screenshot else screenshot?.clear()
            present(current)
        }
        if (draft === current && !current.presentationStarted) current.capture = capture else capture.cancel()
    }

    private fun present(current: FeedbackDraft) {
        if (draft !== current || current.presentationStarted) return
        val host = current.source.get()
        if (host == null || !tracker.canPresent(host)) {
            discard(current, IllegalStateException("The invoking Activity is no longer available.")); return
        }
        current.presentationStarted = true
        showForm(current, host)
    }

    private fun showForm(current: FeedbackDraft, host: Activity) {
        if (draft !== current || current.form != null || host.isFinishing || host.isDestroyed) return
        try {
            val form = FeedbackForm(host, this, current)
            current.form = form
            form.show()
        } catch (error: Exception) { discard(current, error) }
    }

    private fun hideForm(current: FeedbackDraft) {
        current.form?.dispose(); current.form = null; current.changed = null; current.presented = false
    }

    internal fun presented(id: String) {
        val current = draft?.takeIf { it.id == id } ?: return
        if (current.form?.isShowing != true) return
        current.presented = true
        current.captureTimeout?.let(main::removeCallbacks); current.captureTimeout = null
        val callbacks = current.presentationCallbacks.toList(); current.presentationCallbacks.clear()
        callbacks.forEach { runCatching { it(Result.success(Unit)) } }
    }

    internal fun removeScreenshot(id: String) {
        val current = draft?.takeIf { it.id == id && !it.submission.pending } ?: return
        current.screenshot?.clear(); current.screenshot = null; current.changed?.invoke()
    }

    internal fun submit(id: String) {
        val current = draft?.takeIf { it.id == id } ?: return
        val message = current.submission.begin(current.message)
        if (message == null) { current.changed?.invoke(); return }
        current.submissionScreenshot = current.screenshot?.let { FeedbackScreenshot(it.data, it.width, it.height) }
        val report = FeedbackReport(current.id, current.invokedAt, current.trigger, message, current.app, current.sdk, current.device, current.context, current.submissionScreenshot, data = current.data)
        val completion = FeedbackCompletion { error ->
            runOnMain {
                if (draft !== current || current.completion == null) return@runOnMain
                current.completion = null
                current.submissionScreenshot?.clear(); current.submissionScreenshot = null
                if (error == null) discard(current, null) else { current.submission.failed(error); current.changed?.invoke() }
            }
        }
        current.completion = completion; current.changed?.invoke()
        try { submissionHandler?.invoke(report, completion) } catch (_: Exception) {
            completion.failure(application.getString(R.string.feedback_sdk_submission_failed))
        }
    }

    private fun discard(current: FeedbackDraft, error: Throwable?) {
        if (draft !== current) return
        draft = null
        current.captureTimeout?.let(main::removeCallbacks); current.captureTimeout = null
        current.capture?.cancel(); current.capture = null
        current.completion?.cancel(); current.completion = null
        current.submissionScreenshot?.clear(); current.submissionScreenshot = null
        current.screenshot?.clear(); current.screenshot = null
        hideForm(current); current.source.clear()
        current.presentationCallbacks.toList().forEach { callback ->
            runCatching { callback(Result.failure(error ?: CancellationException("Feedback ended before presentation."))) }
        }
        current.presentationCallbacks.clear()
        tracker.suppressed = draft != null || invocation.get() != null
    }

}
