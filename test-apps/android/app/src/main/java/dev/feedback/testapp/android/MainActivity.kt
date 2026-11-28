package dev.feedback.testapp.android

import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.graphics.Typeface
import android.view.View
import android.view.WindowInsets
import android.widget.Button
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView

class MainActivity : Activity() {
    private val app get() = application as FeedbackTestApplication
    private lateinit var status: TextView
    private lateinit var report: TextView
    private val refresh: () -> Unit = { render() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val gap = (16 * resources.displayMetrics.density).toInt()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(gap, gap, gap, gap)
        }
        content.addView(TextView(this).apply { text = "Android feedback test"; textSize = 24f })
        content.addView(TextView(this).apply { text = "Local callbacks only. No backend or upload." })
        content.addView(Button(this).apply {
            text = "Open feedback"
            setOnClickListener {
                val application = app
                application.feedback.open(this@MainActivity) { result ->
                    result.exceptionOrNull()?.let { application.showOpenFailure(it.message ?: "Could not open feedback.") }
                }
            }
        })
        content.addView(Switch(this).apply {
            text = "Include automatic screenshot"
            isChecked = app.screenshotEnabled
            setOnCheckedChangeListener { _, enabled -> app.setScreenshotEnabled(enabled) }
        })
        content.addView(Switch(this).apply {
            text = "Open on shake (foreground only)"
            isChecked = app.shakeEnabled
            setOnCheckedChangeListener { _, enabled -> app.setShakeEnabled(enabled) }
        })
        content.addView(TextView(this).apply { text = "Submission handler"; textSize = 18f })
        val modes = RadioGroup(this)
        listOf(
            "Success after 0.8 seconds" to FeedbackTestApplication.Mode.SUCCESS,
            "Fail once per report, then succeed" to FeedbackTestApplication.Mode.FAIL_ONCE,
            "Wait until Close cancels" to FeedbackTestApplication.Mode.WAIT_FOR_CANCEL,
        ).forEach { (label, mode) ->
            modes.addView(RadioButton(this).apply {
                id = View.generateViewId()
                text = label; isChecked = app.mode == mode
                setOnClickListener { app.mode = mode }
            })
        }
        content.addView(modes)
        status = TextView(this).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        content.addView(status)
        content.addView(TextView(this).apply { text = "Last report — metadata only"; textSize = 18f })
        report = TextView(this).apply { textSize = 12f; typeface = Typeface.MONOSPACE; setTextIsSelectable(true) }
        content.addView(report)

        val scroll = ScrollView(this).apply { isFillViewport = true; addView(content) }
        scroll.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val padding = insets.getInsets(WindowInsets.Type.systemBars())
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
    private fun render() { status.text = app.status; report.text = app.lastReportJson }
}
