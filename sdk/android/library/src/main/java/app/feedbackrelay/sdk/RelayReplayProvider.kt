package app.feedbackrelay.sdk

import android.app.Activity

/** Implemented by the optional replay module. Core never loads an encoder itself. */
interface RelayReplayProvider {
    fun attach(destination: RelayReplayDestination): RelayReplayAttachment
}

data class RelayReplayDestination(
    val baseUrl: String,
    val teamId: String,
    val relayId: String,
    val publishableKey: String,
    val appId: String,
    val connectTimeoutMillis: Int = 15_000,
    val readTimeoutMillis: Int = 30_000,
    val captureEnabled: Boolean = true,
)

/** Each client owns an attachment; frozen leases remain tied to their original destination. */
interface RelayReplayAttachment {
    fun freeze(submissionId: String, activity: Activity? = null, captureEnabled: Boolean = true, isRetry: Boolean = false): RelayReplayLease
    fun accepted(lease: RelayReplayLease)
    fun cancel(lease: RelayReplayLease)
    fun detach()
}

interface RelayReplayLease
