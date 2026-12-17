package com.testhelper.app

import okhttp3.Headers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProviderResponseTest {

    @Test
    fun parsesRetryAfterSecondsFractionAndHttpDate() {
        val now = 1_800_000_000_000L
        assertEquals(
            120_000L,
            AiClient.retryAfterFromHeaders(Headers.headersOf("Retry-After", "120"), now)
        )
        assertEquals(
            1500L,
            AiClient.retryAfterFromHeaders(Headers.headersOf("Retry-After", "1.5"), now)
        )
        val futureDate = "Fri, 15 Jan 2027 09:00:00 GMT"
        val parsed = AiClient.retryAfterFromHeaders(Headers.headersOf("Retry-After", futureDate), now)
        assertEquals(3_600_000L, parsed)
    }

    @Test
    fun parsesRateLimitResetHeaderInSecondsAndMillis() {
        val now = 1_800_000_000_000L
        val resetSec = (now + 600_000L) / 1000L
        assertEquals(
            600_000L,
            AiClient.retryAfterFromHeaders(
                Headers.headersOf("X-RateLimit-Reset", resetSec.toString()), now
            )
        )
        assertEquals(
            900_000L,
            AiClient.retryAfterFromHeaders(
                Headers.headersOf("X-RateLimit-Reset", (now + 900_000L).toString()), now
            )
        )
    }

    @Test
    fun parsesRetryDelayHintsFromProviderBody() {
        assertEquals(
            42_000L,
            AiClient.retryDelayFromBody("""{"error":{"details":[{"retryDelay":"42s"}]}}""")
        )
        assertEquals(
            15_500L,
            AiClient.retryDelayFromBody("""{"error":{"message":"Please retry in 15.5s"}}""")
        )
        assertEquals(
            7_000L,
            AiClient.retryDelayFromBody("""{"retry_after":"7"}""")
        )
        assertEquals(
            670_032L,
            AiClient.retryDelayFromBody("Rate limit reached on tokens per day (TPD). Please try again in 11m10.0319s.")
        )
        assertEquals(
            2_745_888L,
            AiClient.retryDelayFromBody("Please try again in 45m45.888s.")
        )
    }

    @Test
    fun temporaryUpstream429UsesShortCooldownNotDailyReset() {
        val now = 1_800_000_000_000L
        val ms = AiClient.fallbackRateLimitPauseMs(
            429, now, "openrouter",
            """{"error":{"message":"Provider returned error","metadata":{"raw":"temporarily rate-limited upstream. Please retry shortly"}}}"""
        )
        assertEquals(60_000L, ms)
    }

    @Test
    fun dailyQuota429UsesProviderResetWhenAvailable() {
        val now = 1_800_000_000_000L
        val ms = AiClient.fallbackRateLimitPauseMs(
            429, now, "openrouter",
            """{"error":{"message":"Rate limit exceeded: free-models-per-day"}}"""
        )
        val expected = OwnProviders.nextQuotaResetMs("openrouter", now)
        if (expected != null) {
            assertEquals(expected - now, ms)
        } else {
            assertEquals(60_000L, ms)
        }
    }

    @Test
    fun extractsContentFromReasoningFieldsAndArrayContent() {
        val emptyContent = """{"choices":[{"message":{"content":"","reasoning":"{\"index\":1,\"letter\":\"B\",\"text\":\"56\"}"}}]}"""
        val extracted = AiClient.extractContent(emptyContent)
        assertTrue(extracted.contains("\"index\":1"))

        val reasoningContent = """{"choices":[{"message":{"content":null,"reasoning_content":"{\"letter\":\"A\"}"}}]}"""
        assertTrue(AiClient.extractContent(reasoningContent).contains("\"letter\""))

        val arrayContent = """{"choices":[{"message":{"content":[{"type":"text","text":"part1"},{"type":"text","text":"{\"text\":\"42\"}"}]}}]}"""
        val txt = AiClient.extractContent(arrayContent)
        assertTrue(txt.contains("part1"))
        assertTrue(txt.contains("\"text\":\"42\""))
    }

    @Test
    fun ignoresReasoningTruncatedByTokenLimitWhenContentEmpty() {
        val truncated = """{"choices":[{"finish_reason":"length","message":{"content":"","reasoning":"{\"index\":0,\"letter\":\"A\",\"text\":\"draft\"}"}}]}"""
        assertTrue(runCatching { AiClient.extractContent(truncated) }.isFailure)
        val stopped = """{"choices":[{"finish_reason":"stop","message":{"content":"","reasoning":"{\"index\":0,\"letter\":\"A\",\"text\":\"final\"}"}}]}"""
        assertTrue(AiClient.extractContent(stopped).contains("final"))
    }
}
