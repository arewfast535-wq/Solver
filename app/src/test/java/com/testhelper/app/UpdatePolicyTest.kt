package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePolicyTest {

    @Test
    fun successfulCheckRepeatsEveryFiveMinutes() {
        val lastSuccess = 1_000_000L
        val next = UpdatePolicy.nextAllowedCheckAtMs(lastSuccess, 0L, lastSuccess, 0)
        assertEquals(lastSuccess + UpdatePolicy.CHECK_INTERVAL_MS, next)
        assertEquals(UpdatePolicy.CHECK_INTERVAL_MS, UpdatePolicy.CHECK_INTERVAL_MS)
        assertEquals(
            60_000L,
            UpdatePolicy.msUntilNextCheck(lastSuccess + UpdatePolicy.CHECK_INTERVAL_MS - 60_000L,
                lastSuccess, 0L, lastSuccess, 0)
        )
        assertEquals(
            0L,
            UpdatePolicy.msUntilNextCheck(lastSuccess + UpdatePolicy.CHECK_INTERVAL_MS,
                lastSuccess, 0L, lastSuccess, 0)
        )
        assertTrue(UpdatePolicy.CHECK_INTERVAL_MS < 2 * 60 * 60 * 1000L)
    }

    @Test
    fun failedChecksBackOffExponentiallyAndCapAtFifteenMinutes() {
        val fail = 5_000_000L
        assertEquals(UpdatePolicy.FAIL_BACKOFF_1_MS, UpdatePolicy.failureBackoffMs(1))
        assertEquals(UpdatePolicy.FAIL_BACKOFF_2_MS, UpdatePolicy.failureBackoffMs(2))
        assertEquals(UpdatePolicy.FAIL_BACKOFF_MAX_MS, UpdatePolicy.failureBackoffMs(3))
        assertEquals(UpdatePolicy.FAIL_BACKOFF_MAX_MS, UpdatePolicy.failureBackoffMs(10))
        var t = 0L
        var success = 0L
        for (count in 1..4) {
            t += 1_000_000L
            val next = UpdatePolicy.nextAllowedCheckAtMs(success, t, t - 10L, count)
            assertEquals(t + UpdatePolicy.failureBackoffMs(count), next)
        }
    }

    @Test
    fun successClearsPreviousFailureBackoff() {
        val success = 8_000_000L
        val oldFail = 2_000_000L
        val next = UpdatePolicy.nextAllowedCheckAtMs(success, oldFail, success, 3)
        assertEquals(success + UpdatePolicy.CHECK_INTERVAL_MS, next)
    }

    @Test
    fun interruptedAttemptWaitsShortGuardInsteadOfHammering() {
        val attempt = 3_000_000L
        val next = UpdatePolicy.nextAllowedCheckAtMs(0L, 0L, attempt, 0)
        assertEquals(attempt + UpdatePolicy.INTERRUPTED_ATTEMPT_MS, next)
    }

    @Test
    fun dismissedReleaseOnlySuppressesTheSameVersion() {
        assertTrue(UpdatePolicy.isVersionDismissed("2.2.0", "2.2.0"))
        assertFalse(UpdatePolicy.isVersionDismissed("2.2.0", "2.3.0"))
        assertFalse(UpdatePolicy.isVersionDismissed(null, "2.2.0"))
        assertFalse(UpdatePolicy.isVersionDismissed("", "2.2.0"))
    }
}
