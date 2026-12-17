package com.testhelper.app

/**
 * Own API key (BYOK): lets a user connect a personal Gemini / Groq /
 * OpenRouter / DeepSeek / OpenAI-compatible key instead of the shared server
 * pool. Keys are stored only in this app's SharedPreferences and requests go
 * straight to the provider; on any failure the app silently falls back to the
 * Solver gateway.
 *
 * Provider codes 70..74 are reported to telemetry (see providerGroup in
 * stats-worker/worker.js).
 */
data class OwnProviderConfig(
    val id: String,
    val label: String,
    val baseUrl: String,
    val model: String,
    val key: String,
    val providerCode: Int
)

data class OwnProviderPreset(
    val id: String,
    val label: String,
    val baseUrl: String,
    val model: String,
    val keyUrl: String,
    val providerCode: Int,
    val models: List<String> = emptyList(),
    val note: String = ""
)

object OwnProviders {
    const val SERVER = "server"

    val presets: List<OwnProviderPreset> = listOf(
        OwnProviderPreset(
            id = SERVER,
            label = "Сервер Solver",
            baseUrl = "",
            model = "",
            keyUrl = "",
            providerCode = -1,
            note = "Без власного ключа. Працює через сервер Solver."
        ),
        OwnProviderPreset(
            id = "gemini",
            label = "Google Gemini",
            baseUrl = "https://generativelanguage.googleapis.com/v1beta/openai",
            model = "gemini-3.5-flash-lite",
            keyUrl = "https://aistudio.google.com/apikey",
            providerCode = 70,
            models = listOf("gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3-flash-preview"),
            note = "Найкращий вибір для скріншотів: Gemini читає формули й український текст."
        ),
        OwnProviderPreset(
            id = "groq",
            label = "Groq",
            baseUrl = "https://api.groq.com/openai/v1",
            model = "qwen/qwen3.8-27b",
            keyUrl = "https://console.groq.com/keys",
            providerCode = 71,
            models = listOf("qwen/qwen3.8-27b", "openai/gpt-oss-120b"),
            note = "Дуже швидкий. Для скріншотів краще Gemini."
        ),
        OwnProviderPreset(
            id = "openrouter",
            label = "OpenRouter",
            baseUrl = "https://openrouter.ai/api/v1",
            model = "google/gemini-3.5-flash-lite",
            keyUrl = "https://openrouter.ai/keys",
            providerCode = 72,
            models = listOf(
                "google/gemini-3.5-flash-lite",
                "qwen/qwen4-35b-a3b",
                "deepseek/deepseek-v4.1-flash-1214"
            ),
            note = "Один ключ до багатьох моделей. Можна змінити модель вручну."
        ),
        OwnProviderPreset(
            id = "deepseek",
            label = "DeepSeek",
            baseUrl = "https://api.deepseek.com",
            model = "deepseek-chat",
            keyUrl = "https://platform.deepseek.com/api_keys",
            providerCode = 73,
            models = listOf("deepseek-chat"),
            note = "Добре для тексту. Скріншоти не підтримує."
        ),
        OwnProviderPreset(
            id = "custom",
            label = "Інший",
            baseUrl = "",
            model = "",
            keyUrl = "",
            providerCode = 74,
            note = "Будь-який OpenAI-сумісний API: вкажіть адресу, модель і ключ."
        )
    )

    fun byId(id: String): OwnProviderPreset =
        presets.firstOrNull { it.id == id } ?: presets.first()

    fun isServer(id: String): Boolean = id == SERVER
}
