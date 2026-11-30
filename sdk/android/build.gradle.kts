plugins {
    id("com.android.library") version "8.13.2" apply false
    id("com.android.application") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.0" apply false
}

group = "app.feedbackrelay"
version = "0.1.0"

subprojects {
    if (name in listOf("library", "replay")) {
        pluginManager.withPlugin("com.android.library") {
            apply(from = rootProject.file("gradle/publishing.gradle"))
        }
    }
}

tasks.register<Zip>("centralBundle") {
    val artifacts = listOf("relay-sdk", "relay-replay")
    val suffixes = listOf(".aar", ".pom", ".module", "-sources.jar", "-javadoc.jar")
    dependsOn(":library:publishReleasePublicationToStagingRepository", ":replay:publishReleasePublicationToStagingRepository")
    archiveFileName.set("relay-android-${project.version}.zip")
    destinationDirectory.set(layout.buildDirectory.dir("distributions"))
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
    from(layout.buildDirectory.dir("maven")) {
        for (artifact in artifacts) {
            for (suffix in suffixes) {
                val entry = "app/feedbackrelay/$artifact/${project.version}/$artifact-${project.version}$suffix"
                include(entry, "$entry.asc")
                for (checksum in listOf("md5", "sha1", "sha256", "sha512")) {
                    include("$entry.$checksum", "$entry.asc.$checksum")
                }
            }
        }
    }
    doFirst {
        require(providers.environmentVariable("MAVEN_SIGNING_KEY").isPresent) {
            "Set MAVEN_SIGNING_KEY and MAVEN_SIGNING_PASSWORD before creating a Central bundle."
        }
        for (artifact in artifacts) {
            val base = layout.buildDirectory.dir("maven/app/feedbackrelay/$artifact/${project.version}").get().asFile
            for (suffix in suffixes) {
                require(base.resolve("$artifact-${project.version}$suffix.asc").isFile) {
                    "Missing signature for $artifact-${project.version}$suffix."
                }
            }
        }
    }
}
