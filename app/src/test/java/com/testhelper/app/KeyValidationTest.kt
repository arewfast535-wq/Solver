package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class KeyValidationTest {

    @Test
    fun providerKeyFormatsAreCheckedBeforeNetworkProbe() {
        assertNull(OwnProviders.keyFormatError("gemini", "AIzaSyD-ExampleGeminiKey1234567890"))
        assertNull(OwnProviders.keyFormatError("groq", "gsk_exampleGroqKey1234567890"))
        assertNull(OwnProviders.keyFormatError("openrouter", "sk-or-v1-example-openrouter-key"))
        assertNull(OwnProviders.keyFormatError("custom", "12345678"))

        assertNotNull(OwnProviders.keyFormatError("gemini", "a"))
        assertNotNull(OwnProviders.keyFormatError("gemini", "AIza short"))
        assertNotNull(OwnProviders.keyFormatError("groq", "abcdefghijklmnop"))
        assertNotNull(OwnProviders.keyFormatError("openrouter", "sk-or-short"))
        assertNotNull(OwnProviders.keyFormatError("custom", "123"))
        assertNotNull(OwnProviders.keyFormatError("custom", "has space key"))
    }

    @Test
    fun exaKeyFormatsAcceptUuidAndPrefixedTokens() {
        assertNull(ExaClient.keyFormatError("8f2c1d4e-9a3b-4c5d-8e7f-1a2b3c4d5e6f"))
        assertNull(ExaClient.keyFormatError("exa_abcdefghijklmnop"))
        assertNotNull(ExaClient.keyFormatError("a"))
        assertNotNull(ExaClient.keyFormatError("abcdefgh"))
        assertNotNull(ExaClient.keyFormatError("not a valid key"))
        assertNotNull(ExaClient.keyFormatError(""))
    }

    @Test
    fun freeLimitsUseRealisticTokenBasedEstimates() {
        val groqQwen = OwnProviders.findModel("groq", "qwen/qwen3.8-27b")
        val groqOss = OwnProviders.findModel("groq", "openai/gpt-oss-120b")
        assertEquals(40, groqQwen?.dailyLimit)
        assertEquals(60, groqOss?.dailyLimit)
        assertEquals(250, OwnProviders.findModel("gemini", "gemini-3.5-flash-lite")?.dailyLimit)
        assertEquals(25, OwnProviders.findModel("openrouter", "openrouter/free")?.dailyLimit)
    }
}
