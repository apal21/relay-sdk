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

internal class FeedbackDraft(
    val id: String,
    val invokedAt: String,
    val trigger: String,
    val app: FeedbackApp,
    val sdk: FeedbackSdk,
    val device: Map<String, Any?>,
    val context: Map<String, Any?>,
    source: Activity,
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
) {
    constructor(
        application: Application,
        configuration: FeedbackConfiguration = FeedbackConfiguration(),
        onSubmit: (FeedbackReport, FeedbackCompletion) -> Unit,
    ) : this(application, configuration, onSubmit, null)

    constructor(
        application: Application,
        configuration: FeedbackConfiguration = FeedbackConfiguration(),
        delivery: FeedbackDeliveryConfiguration,
    ) : this(application, configuration, null, delivery)

    private val config = configuration.copy(context = emptyMap())
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { task -> Thread(task, "FeedbackScreenshot").apply { isDaemon = true } }
    private val capturer = ScreenshotCapturer(main, worker)
    private val sender = delivery?.let(::FeedbackDelivery)
    private val tracker: ForegroundShake
    private var submissionHandler: ((FeedbackReport, FeedbackCompletion) -> Unit)? = onSubmit ?: sender!!::submit
    private val contextLock = Any()
    @Volatile private var context = JsonSnapshot.copyMap(configuration.context)
    @Volatile private var screenshotEnabled = config.screenshotEnabled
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
        runOnMain { tracker.enabled = config.shakeEnabled }
    }

    /** Completion reports presentation, never delivery. Existing drafts are reused. */
    fun open(
        activity: Activity,
        options: FeedbackOpenOptions = FeedbackOpenOptions(),
        onPresented: (Result<Unit>) -> Unit = {},
    ) {
        val detached = options.copy(context = JsonSnapshot.copyMap(options.context ?: context))
        runOnMain { openInternal(activity, detached, "code", onPresented) }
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
        checkAlive(); screenshotEnabled = enabled
        if (!enabled) runOnMain {
            draft?.let { current ->
                current.capture?.cancel(); current.capture = null
                current.screenshot?.clear(); current.screenshot = null
                if (!current.presentationStarted) {
                    current.captureTimeout?.let(main::removeCallbacks); current.captureTimeout = null
                    present(current)
                } else current.changed?.invoke()
            }
        }
    }
    fun setShakeEnabled(enabled: Boolean) { checkAlive(); runOnMain { if (!destroyed) tracker.enabled = enabled } }
    fun close() { runOnMain { draft?.let { discard(it, CancellationException("Feedback was closed.")) } } }
    fun destroy() {
        runOnMain {
            if (!destroyed) {
                synchronized(contextLock) { destroyed = true; context = emptyMap() }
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

    private fun openInternal(activity: Activity, options: FeedbackOpenOptions, trigger: String, presented: (Result<Unit>) -> Unit) {
        if (destroyed) { presented(Result.failure(IllegalStateException("FeedbackClient has been destroyed."))); return }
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
            UUID.randomUUID().toString(), timestamp, trigger, AndroidDiagnostics.app(application, config),
            FeedbackSdk(platform = config.sdkPlatform), AndroidDiagnostics.collect(activity),
            options.context ?: context, activity,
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
        val report = FeedbackReport(current.id, current.invokedAt, current.trigger, message, current.app, current.sdk, current.device, current.context, current.submissionScreenshot)
        val completion = FeedbackCompletion { error ->
            runOnMain {
                if (draft !== current || current.completion == null) return@runOnMain
                current.completion = null
                current.submissionScreenshot?.clear(); current.submissionScreenshot = null
                if (error == null) discard(current, null) else { current.submission.failed(error); current.changed?.invoke() }
            }
        }
        current.completion = completion; current.changed?.invoke()
        try { submissionHandler?.invoke(report, completion) } catch (error: Exception) {
            completion.failure(error.message ?: application.getString(R.string.feedback_sdk_submission_failed))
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
        tracker.suppressed = draft != null
    }

}
