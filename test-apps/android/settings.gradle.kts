pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "RelayAndroidTestApp"
include(":app", ":relaySdk")
project(":relaySdk").projectDir = file("../../sdk/android/library")
