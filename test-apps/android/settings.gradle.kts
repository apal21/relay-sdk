pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "RelayAndroidTestApp"
include(":app")
val relaySdkSource = providers.gradleProperty("relaySdkSource").getOrElse("maven")
require(relaySdkSource in listOf("maven", "local")) { "relaySdkSource must be maven or local" }
if (relaySdkSource == "local") {
    include(":relaySdk", ":relayReplay")
    project(":relaySdk").projectDir = file("../../sdk/android/library")
    project(":relayReplay").projectDir = file("../../sdk/android/replay")
}
