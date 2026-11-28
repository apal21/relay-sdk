package dev.feedback.example

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.TextView

/** Debug-only host used to verify draft cleanup during same-app Activity navigation. */
class SecondaryActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null && intent.getBooleanExtra("redirectAfterRecreation", false)) {
            startActivity(Intent(this, MainActivity::class.java))
            finish()
            return
        }
        setContentView(TextView(this).apply { text = "Secondary host" })
    }
}
