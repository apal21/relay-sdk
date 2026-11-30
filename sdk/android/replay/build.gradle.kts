plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.feedbackrelay.replay"
    compileSdk = 36
    defaultConfig { minSdk = 24 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    api(project(rootProject.allprojects.single { it.projectDir.canonicalFile == file("../library").canonicalFile }.path))
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20180813")
}

tasks.withType<org.gradle.api.tasks.bundling.Zip>().matching { it.name.endsWith("Aar") }.configureEach {
    from("LICENSE")
}
