plugins {
    id("com.android.application") version "8.13.2" apply false
    id("com.android.library") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.0" apply false
}

// Build the canonical sources without writing generated files into the SDK project.
subprojects.filter { it.name == "relaySdk" || it.name == "relayReplay" }.forEach {
    it.layout.buildDirectory.set(rootProject.layout.buildDirectory.dir(it.name))
}
