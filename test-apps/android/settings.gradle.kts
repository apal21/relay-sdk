pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "RelayAndroidTestApp"
include(":app", ":relaySdk", ":relayReplay")
project(":relaySdk").projectDir = file("../../sdk/android/library")
project(":relayReplay").projectDir = file("../../sdk/android/replay")
