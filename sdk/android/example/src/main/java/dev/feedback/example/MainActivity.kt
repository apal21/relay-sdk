package dev.feedback.example

import android.app.Activity
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.Switch
import android.widget.TextView

class MainActivity : Activity() {
    private val example get() = application as ExampleApplication
    private lateinit var status: TextView
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val padding = (24 * resources.displayMetrics.density).toInt()
            setPadding(padding, padding * 2, padding, padding)
        }
        layout.addView(TextView(this).apply { text = "Feedback SDK — local example"; textSize = 24f })
        layout.addView(TextView(this).apply { text = "Choose what the host's fake async handler does. No request leaves the device." })
        val group = RadioGroup(this)
        listOf("Succeed" to ExampleApplication.Outcome.SUCCESS, "Fail and retain draft" to ExampleApplication.Outcome.FAILURE, "Wait; use Close to cancel" to ExampleApplication.Outcome.WAIT_FOR_CANCEL).forEachIndexed { index, (label, outcome) ->
            group.addView(RadioButton(this).apply {
                id = index + 1; text = label; isChecked = example.outcome == outcome
                setOnClickListener { example.outcome = outcome }
            })
        }
        layout.addView(group)
        layout.addView(Button(this).apply { text = "Open feedback"; setOnClickListener {
            example.feedback.open(this@MainActivity) { result ->
                result.exceptionOrNull()?.let { status.text = it.message }
            }
        } })
        layout.addView(Switch(this).apply {
            text = "Enable foreground shake"
            setOnCheckedChangeListener { _, enabled -> example.feedback.setShakeEnabled(enabled) }
        })
        status = TextView(this)
        layout.addView(status)
        setContentView(layout)
    }
    override fun onResume() {
        super.onResume()
        example.onResultChanged = { status.text = example.lastResult }
        status.text = example.lastResult
    }
    override fun onPause() { example.onResultChanged = null; super.onPause() }
}
