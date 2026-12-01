plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.feedbackrelay.testapp.android"
    compileSdk = 36
    defaultConfig {
        applicationId = "app.feedbackrelay.testapp.android"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    if (providers.gradleProperty("relaySdkSource").getOrElse("maven") == "local") {
        implementation(project(":relayReplay"))
    } else {
        implementation("app.feedbackrelay:relay-replay:0.1.1")
    }
}
