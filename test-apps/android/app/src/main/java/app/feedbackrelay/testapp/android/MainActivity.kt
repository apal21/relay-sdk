package app.feedbackrelay.testapp.android

import android.app.Activity
import android.graphics.Typeface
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

class MainActivity : Activity() {
    private val app get() = application as RelayTestApplication
    private lateinit var status: TextView
    private lateinit var result: TextView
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
        action("Apply connection") { app.connect(team.text.toString(), key.text.toString(), base.text.toString(), relayId.text.toString(), replay.isChecked, fps.text.toString()) }
        action("Clear replay history") { app.clearReplay() }
        action("Destroy replay recorder") { app.destroyReplay() }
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
        action("Read server submissions") { app.readServerSubmissions() }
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
        label("The receipt confirms the event. Replay video uploads later; read server submissions for completion or omission. Bytes are excluded.")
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

    override fun onResume() { super.onResume(); app.observe(refresh); render() }
    override fun onPause() { app.stopObserving(refresh); super.onPause() }
    private fun render() {
        status.text = app.status; result.text = app.lastResultJson
        send.isEnabled = !app.pending; retry.isEnabled = app.canRetry; cancel.isEnabled = app.pending
    }
}
