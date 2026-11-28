package dev.feedback.sdk

import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** A platform Dialog keeps the host Activity and React Native JS timers resumed. */
internal class FeedbackForm(host: Activity, client: FeedbackClient, private val current: FeedbackDraft) {
    private val dialog = Dialog(host, R.style.FeedbackSdkTheme)
    private var previewBitmap: Bitmap? = null
    private val context = dialog.context
    private val message: EditText
    private val preview: ImageView
    private val remove: Button
    private val submit: Button
    private val status: TextView
    val isShowing: Boolean get() = dialog.isShowing

    init {
        val gap = (16 * context.resources.displayMetrics.density).toInt()
        val content = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL; setPadding(gap, gap, gap, gap)
        }
        content.addView(TextView(context).apply { setText(R.string.feedback_sdk_title); textSize = 24f; setPadding(0, 0, 0, gap) })
        content.addView(TextView(context).apply { setText(R.string.feedback_sdk_message_label); labelFor = MESSAGE_ID })
        message = EditText(context).apply {
            id = MESSAGE_ID; setText(current.message); setHint(R.string.feedback_sdk_message_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            minLines = 5; gravity = Gravity.TOP or Gravity.START
        }
        message.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) { current.message = text?.toString().orEmpty(); render() }
            override fun afterTextChanged(text: Editable?) = Unit
        })
        content.addView(message, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        preview = ImageView(context).apply {
            contentDescription = context.getString(R.string.feedback_sdk_screenshot)
            adjustViewBounds = true; scaleType = ImageView.ScaleType.FIT_CENTER
            maxHeight = (280 * context.resources.displayMetrics.density).toInt()
        }
        content.addView(preview, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        remove = Button(context).apply { setText(R.string.feedback_sdk_remove_screenshot); setOnClickListener { client.removeScreenshot(current.id) } }
        content.addView(remove)
        status = TextView(context).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        content.addView(status)
        submit = Button(context).apply { setText(R.string.feedback_sdk_submit); setOnClickListener { client.submit(current.id) } }
        content.addView(submit)
        content.addView(Button(context).apply { setText(R.string.feedback_sdk_close); setOnClickListener { client.close() } },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.END })
        val scroll = ScrollView(context).apply { isFillViewport = true; addView(content) }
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
        dialog.setContentView(scroll)
        dialog.setCanceledOnTouchOutside(false)
        dialog.setOnCancelListener { client.close() }
        dialog.setOnShowListener { scroll.requestApplyInsets(); client.presented(current.id) }
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        if ((host.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0) {
            dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        current.changed = { render() }
        render()
    }

    fun show() {
        dialog.show()
        dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }

    fun dispose() {
        dialog.setOnCancelListener(null); dialog.setOnShowListener(null)
        preview.setImageDrawable(null); previewBitmap?.recycle(); previewBitmap = null
        dialog.dismiss()
    }

    private fun render() {
        message.isEnabled = !current.submission.pending
        submit.isEnabled = !current.submission.pending && current.message.isNotBlank()
        remove.isEnabled = !current.submission.pending
        status.text = if (current.submission.pending) context.getString(R.string.feedback_sdk_pending) else current.submission.error.orEmpty()
        val screenshot = current.screenshot
        preview.visibility = if (screenshot == null) View.GONE else View.VISIBLE
        remove.visibility = preview.visibility
        if (screenshot == null) {
            preview.setImageDrawable(null); previewBitmap?.recycle(); previewBitmap = null
        } else if (previewBitmap == null) {
            val bytes = screenshot.data
            previewBitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            preview.setImageBitmap(previewBitmap)
        }
    }

    companion object { private const val MESSAGE_ID = 0x00FEED01 }
}
