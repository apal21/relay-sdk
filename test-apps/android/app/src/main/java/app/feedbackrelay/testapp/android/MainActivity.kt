package app.feedbackrelay.testapp.android

import android.app.Activity
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.Switch
import android.widget.TextView
import android.widget.VideoView
import android.widget.MediaController
import android.widget.ImageView

class MainActivity : Activity() {
    private val app get() = application as RelayTestApplication
    private lateinit var status: TextView
    private lateinit var result: TextView
    private lateinit var collected: TextView
    private lateinit var battery: TextView
    private lateinit var previewStatus: TextView
    private lateinit var previewButton: Button
    private lateinit var video: VideoView
    private var playingFile: String? = null
    private lateinit var screenshot: ImageView
    private lateinit var screenshotStatus: TextView
    private lateinit var fpsStatus: TextView
    private var fpsResumed = false
    private val fpsRefresh = object : Runnable {
        override fun run() {
            if (!fpsResumed) return
            renderFps()
            fpsStatus.postDelayed(this, 1_000)
        }
    }
    private lateinit var send: Button
    private lateinit var retry: Button
    private lateinit var cancel: Button
    private val refresh: () -> Unit = { render() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (app.secureWindow) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val gap = (16 * resources.displayMetrics.density).toInt()
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(gap, gap, gap, gap) }
        fun label(text: String) { content.addView(TextView(this).apply { this.text = text }) }
        fun input(prompt: String, value: String): EditText {
            label(prompt)
            return EditText(this).also { edit -> edit.setSingleLine(); edit.setText(value); edit.contentDescription = prompt; content.addView(edit) }
        }
        fun action(title: String, run: () -> Unit): Button = Button(this).also { button ->
            button.text = title; button.setOnClickListener { run() }; content.addView(button)
        }
        content.addView(TextView(this).apply { text = "Relay Android test"; textSize = 24f })
        label("Host app controls only. Sends synthetic data directly to the separate test server.")
        val base = input("Test server URL", app.serverUrl)
        val team = input("Team ID", app.teamId)
        val key = input("Publishable key", app.publishableKey).apply { inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD }
        val relayId = input("Relay ID", app.relayId)
        val replay = Switch(this).apply { text = "Record local replay (last 10 seconds)"; isChecked = app.replayEnabled }; content.addView(replay)
        val fps = input("Replay FPS: auto or 1–10", app.replayFps?.toString() ?: "auto")
        fpsStatus = TextView(this); content.addView(fpsStatus)
        action("Apply connection") { app.connect(team.text.toString(), key.text.toString(), base.text.toString(), relayId.text.toString(), replay.isChecked, fps.text.toString()) }
        action("Clear replay history") { app.clearReplay() }
        action("Destroy replay recorder") { app.destroyReplay() }
        label("Offline replay preview. Enable recording, move or scroll, then preview before sending.")
        previewButton = action("Preview recording without sending") { app.previewRecording() }
        action("Clear local video") { app.clearPreview() }
        previewStatus = TextView(this); content.addView(previewStatus)
        video = VideoView(this).apply {
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (240 * resources.displayMetrics.density).toInt())
            setMediaController(MediaController(this@MainActivity))
            setOnErrorListener { _, _, _ -> previewStatus.text = "This device could not play the local video."; true }
        }; content.addView(video)
        screenshotStatus = TextView(this); content.addView(screenshotStatus)
        screenshot = ImageView(this).apply {
            contentDescription = "Actual collected screenshot"
            adjustViewBounds = true; scaleType = ImageView.ScaleType.FIT_CENTER; visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (240 * resources.displayMetrics.density).toInt())
        }; content.addView(screenshot)
        label("Applying a connection or changing relay cancels work and resets the retry.")
        label("Test relay IDs: contact, diagnostic, fail-once, wait, upload-fail. Replay replaces PNG capture; there are no settings requests.")
        label("fail-once rejects the first attempt per submission ID; wait delays acceptance for cancellation.")
        label("Data")
        val payload = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item,
                listOf("Nested JSON: 0, false, null, array", "String", "Error with cause (auto)", "Object with cycle (auto)", "Multipart: text, repeated tags, file"))
            contentDescription = "Data example"
        }
        content.addView(payload)
        val noHost = Switch(this).apply { text = "Omit Activity" }; content.addView(noHost)
        val screenshot = Switch(this).apply { text = "Allow screenshot or replay for this send"; isChecked = true }; content.addView(screenshot)
        val overrideContext = Switch(this).apply { text = "Replace context for this send" }; content.addView(overrideContext)
        send = action("Send data") {
            app.sendExample(if (noHost.isChecked) null else this, payload.selectedItemPosition, screenshot.isChecked, overrideContext.isChecked,
                selectedRelayId = relayId.text.toString())
        }
        retry = action("Retry failed submission") {
            app.sendExample(if (noHost.isChecked) null else this, payload.selectedItemPosition, screenshot.isChecked, overrideContext.isChecked,
                selectedRelayId = relayId.text.toString(), retryLast = true)
        }
        label("Retry keeps the failed ID, relay ID, data and context. You can turn off its screenshot before retrying.")
        cancel = action("Cancel pending send") { app.cancel() }
        action("Destroy client") { app.destroyClient() }
        action("Set demo context") { app.contextAction("set") }
        action("Clear context") { app.contextAction("clear") }
        action("Test non-finite context") { app.contextAction("invalid") }
        content.addView(Switch(this).apply {
            text = "Secure window (prevents screenshot capture)"; isChecked = app.secureWindow
            setOnCheckedChangeListener { _, enabled ->
                app.secureWindow = enabled
                if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        })
        status = TextView(this).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }; content.addView(status)
        battery = TextView(this); content.addView(battery)
        label("Collected locally: latest five sends. Includes data and device details; image/file bytes are excluded. Collection does not mean delivery succeeded.")
        collected = TextView(this).apply { textSize = 12f; typeface = Typeface.MONOSPACE; setTextIsSelectable(true) }; content.addView(collected)
        label("Delivery result. The receipt confirms the event; replay uploads later.")
        result = TextView(this).apply { textSize = 12f; typeface = Typeface.MONOSPACE; setTextIsSelectable(true) }; content.addView(result)
        val scroll = ScrollView(this).apply { isFillViewport = true; addView(content) }
        scroll.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val padding = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
                view.setPadding(padding.left, padding.top, padding.right, padding.bottom)
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
        setContentView(scroll)
    }

    override fun onResume() {
        super.onResume(); app.observe(refresh); app.foreground(this); render()
        fpsResumed = true; fpsStatus.removeCallbacks(fpsRefresh); fpsRefresh.run()
    }
    override fun onPause() {
        fpsResumed = false; fpsStatus.removeCallbacks(fpsRefresh)
        renderFps()
        video.stopPlayback(); playingFile = null
        app.background(this); app.stopObserving(refresh); super.onPause()
    }
    private fun render() {
        renderFps()
        status.text = app.status; result.text = app.lastResultJson; collected.text = app.collectedJson
        battery.text = "Battery (last collected report): ${app.batteryText}"
        screenshotStatus.text = app.screenshotStatus
        screenshot.setImageBitmap(app.screenshot)
        screenshot.visibility = if (app.screenshot == null) View.GONE else View.VISIBLE
        previewStatus.text = app.previewStatus; previewButton.isEnabled = app.replayEnabled && !app.previewPending
        val file = app.previewFile
        video.visibility = if (file == null) View.GONE else View.VISIBLE
        if (playingFile != file?.absolutePath) {
            video.stopPlayback(); playingFile = file?.absolutePath
            if (file != null) { video.setVideoURI(Uri.fromFile(file)); video.start() }
        }
        send.isEnabled = !app.pending; retry.isEnabled = app.canRetry; cancel.isEnabled = app.pending
    }

    private fun renderFps() {
        val mode = if (app.replayFps == null) "Auto" else "Fixed"
        val fps = if (fpsResumed) app.currentReplayFps else null
        val text = if (!app.replayEnabled) "Replay FPS: off" else if (!fpsResumed) "$mode · paused" else if (fps == null) "$mode · unavailable" else "$mode · $fps FPS"
        if (fpsStatus.text.toString() != text) fpsStatus.text = text
    }
}
