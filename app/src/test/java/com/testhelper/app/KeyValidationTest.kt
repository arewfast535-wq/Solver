package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class KeyValidationTest {

    @Test
    fun blankKeysAreRejectedBeforeNetworkProbe() {
        assertFalse(ExaClient.validateKey("").ok)
        assertFalse(ExaClient.validateKey("   ").ok)
    }

    @Test
    fun freeLimitsUseRealisticTokenBasedEstimates() {
        val groqQwen = OwnProviders.findModel("groq", "qwen/qwen3.8-27b")
        val groqOss = OwnProviders.findModel("groq", "openai/gpt-oss-120b")
        assertEquals(40, groqQwen?.dailyLimit)
        assertEquals(60, groqOss?.dailyLimit)
        assertEquals(30, OwnProviders.findModel("gemini", "gemini-3.5-flash-lite")?.dailyLimit)
        assertEquals(25, OwnProviders.findModel("openrouter", "openrouter/free")?.dailyLimit)
    }
}
