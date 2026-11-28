pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "FeedbackAndroidTestApp"
include(":app", ":feedbackSdk")
project(":feedbackSdk").projectDir = file("../../sdk/android/library")
