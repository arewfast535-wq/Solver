package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PromoClientTest {

    @Test
    fun detectsPromoCodesButNotProviderKeys() {
        assertTrue(PromoClient.looksLikePromoCode("SOLVER-ABCD-EFGH-JKLM"))
        assertTrue(PromoClient.looksLikePromoCode("  solver abcd efgh jklm  "))
        assertFalse(PromoClient.looksLikePromoCode("AIzaSyD-ExampleGeminiKey1234567890"))
        assertFalse(PromoClient.looksLikePromoCode("sk-or-v1-example-openrouter-key"))
        assertFalse(PromoClient.looksLikePromoCode("gsk_exampleGroqKey1234567890"))
        assertFalse(PromoClient.looksLikePromoCode(""))
    }

    @Test
    fun detectsCompleteCodeOnlyWhenWholeCodeIsPresent() {
        assertTrue(PromoClient.isCompletePromoCode("SOLVER-ABCD-EFGH-JKLM"))
        assertTrue(PromoClient.isCompletePromoCode("  solver abcd efgh jklm  "))
        assertFalse(PromoClient.isCompletePromoCode("SOLVER-ABCD"))
        assertFalse(PromoClient.isCompletePromoCode("SOLVER-ABCD-EFGH-JKL"))
        assertFalse(PromoClient.isCompletePromoCode("SOLVER-ABCD-EFGH-JKLMX"))
        assertFalse(PromoClient.isCompletePromoCode("AIzaSyD-ExampleGeminiKey1234567890"))
        assertFalse(PromoClient.isCompletePromoCode(""))
    }

    @Test
    fun formatsCanonicalCode() {
        assertEquals("SOLVER-ABCD-EFGH-JKLM", PromoClient.formatCode("abcd-efgh-jklm"))
        assertEquals("SOLVER-ABCD-EFGH-JKLM", PromoClient.formatCode("solver abcd efgh jklm"))
        assertEquals("SOLVER-ABCD-EFGH-JKLM", PromoClient.formatCode("SOLVER-ABCD-EFGH-JKLM"))
        assertEquals("", PromoClient.formatCode("   "))
    }

    @Test
    fun computesDaysLeftRoundedUp() {
        val now = 1_800_000_000_000L
        val day = 86_400_000L
        assertEquals(0, PromoClient.daysLeft(now, now))
        assertEquals(0, PromoClient.daysLeft(now - 1L, now))
        assertEquals(1, PromoClient.daysLeft(now + 1L, now))
        assertEquals(1, PromoClient.daysLeft(now + day, now))
        assertEquals(2, PromoClient.daysLeft(now + day + 1L, now))
        assertEquals(30, PromoClient.daysLeft(now + 30L * day, now))
    }

    @Test
    fun formatsRemainingTime() {
        val now = 1_800_000_000_000L
        val day = 86_400_000L
        val hour = 3_600_000L
        val minute = 60_000L
        assertEquals("завершився", PromoClient.remainingText(now, now))
        assertEquals("30 дн.", PromoClient.remainingText(now + 30L * day, now))
        assertEquals("2 дн. 3 год", PromoClient.remainingText(now + 2L * day + 3L * hour, now))
        assertEquals("2 год 5 хв", PromoClient.remainingText(now + 2L * hour + 5L * minute, now))
        assertEquals("10 хв", PromoClient.remainingText(now + 10L * minute, now))
        assertEquals("1 хв", PromoClient.remainingText(now + 30_000L, now))
    }
}
