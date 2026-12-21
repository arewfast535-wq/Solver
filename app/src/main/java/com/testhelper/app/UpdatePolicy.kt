package com.testhelper.app

/**
 * Pure scheduling/dismissal policy for update checks. Kept free of Android
 * types so the timing rules are covered by JVM unit tests.
 */
internal object UpdatePolicy {
    /** Successful checks may repeat every 5 minutes — only while the app is in foreground. */
    const val CHECK_INTERVAL_MS = 5 * 60 * 1000L
    /** First backoff after a failed attempt (offline / server error). */
    const val FAIL_BACKOFF_1_MS = 2 * 60 * 1000L
    const val FAIL_BACKOFF_2_MS = 5 * 60 * 1000L
    const val FAIL_BACKOFF_MAX_MS = 15 * 60 * 1000L
    /** Guard for an attempt that started but never wrote a result (process died mid-flight). */
    const val INTERRUPTED_ATTEMPT_MS = 60 * 1000L
    /** Short cooldown between manual "Перевірити оновлення" taps. */
    const val MANUAL_COOLDOWN_MS = 30 * 1000L
    /** GitHub's unauthenticated API is limited per hour, so the fallback is throttled harder. */
    const val GITHUB_MIN_INTERVAL_MS = 5 * 60 * 1000L

    fun failureBackoffMs(failCount: Int): Long = when {
        failCount <= 1 -> FAIL_BACKOFF_1_MS
        failCount == 2 -> FAIL_BACKOFF_2_MS
        else -> FAIL_BACKOFF_MAX_MS
    }

    /**
     * Earliest timestamp when the next automatic network attempt is allowed.
     * - after success: CHECK_INTERVAL_MS later;
     * - after failure: exponential backoff capped at 15 min;
     * - after an attempt with no result stored: wait a short guard window.
     */
    fun nextAllowedCheckAtMs(
        lastSuccessMs: Long,
        lastFailMs: Long,
        lastAttemptMs: Long,
        failCount: Int
    ): Long {
        var allowed = 0L
        if (lastSuccessMs > 0L) {
            allowed = maxOf(allowed, lastSuccessMs + CHECK_INTERVAL_MS)
        }
        if (lastFailMs > 0L && lastFailMs >= lastSuccessMs) {
            allowed = maxOf(allowed, lastFailMs + failureBackoffMs(failCount))
        }
        if (lastAttemptMs > maxOf(lastSuccessMs, lastFailMs)) {
            allowed = maxOf(allowed, lastAttemptMs + INTERRUPTED_ATTEMPT_MS)
        }
        return allowed
    }

    fun msUntilNextCheck(
        nowMs: Long,
        lastSuccessMs: Long,
        lastFailMs: Long,
        lastAttemptMs: Long,
        failCount: Int
    ): Long = (nextAllowedCheckAtMs(lastSuccessMs, lastFailMs, lastAttemptMs, failCount) - nowMs)
        .coerceAtLeast(0L)

    /** A dismissed release stays quiet for automatic dialogs until a newer version appears. */
    fun isVersionDismissed(dismissedVersion: String?, version: String): Boolean =
        !dismissedVersion.isNullOrBlank() && dismissedVersion == version
}
