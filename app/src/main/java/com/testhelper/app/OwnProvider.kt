package com.testhelper.app

/**
 * Own API key (BYOK): Solver answers only through a provider key that the
 * user adds. There is no shared server pool anymore. The three ready presets
 * (Gemini, Groq, OpenRouter) already list free models that work well for
 * screenshots and school questions; "custom" covers any other
 * OpenAI-compatible API (base URL + model id + key).
 *
 * Keys are stored only in this app's SharedPreferences and requests go
 * straight to the provider. Provider codes 70..74 are reported to telemetry
 * (see providerGroup in stats-worker/worker.js).
 */
data class OwnProviderConfig(
    val id: String,
    val label: String,
    val baseUrl: String,
    val model: String,
    val key: String,
    val providerCode: Int
)

data class OwnModel(
    val id: String,
    val label: String,
    val note: String = "",
    val free: Boolean = true
)

data class OwnProviderPreset(
    val id: String,
    val label: String,
    val baseUrl: String,
    val model: String,
    val keyUrl: String,
    val providerCode: Int,
    val models: List<OwnModel> = emptyList(),
    val note: String = ""
)

object OwnProviders {
    const val DEFAULT_ID = "gemini"
    const val CUSTOM = "custom"

    val presets: List<OwnProviderPreset> = listOf(
        OwnProviderPreset(
            id = "gemini",
            label = "Google Gemini",
            baseUrl = "https://generativelanguage.googleapis.com/v1beta/openai",
            model = "gemini-3.8-flash",
            keyUrl = "https://aistudio.google.com/apikey",
            providerCode = 70,
            models = listOf(
                OwnModel(
                    id = "gemini-3.8-flash",
                    label = "Gemini 3.8 Flash",
                    note = "Найрозумніша Flash-модель · добре читає скріншоти"
                ),
                OwnModel(
                    id = "gemini-3.6-flash",
                    label = "Gemini 3.6 Flash",
                    note = "Попередня Flash · швидка й стабільна"
                ),
                OwnModel(
                    id = "gemini-3.5-flash-lite",
                    label = "Gemini 3.5 Flash-Lite",
                    note = "Легка · швидка · багато безкоштовних запитів"
                ),
                OwnModel(
                    id = "gemini-3.1-flash-lite",
                    label = "Gemini 3.1 Flash-Lite",
                    note = "Запасна легка модель"
                ),
                OwnModel(
                    id = "gemini-2.5-flash-lite",
                    label = "Gemini 2.5 Flash-Lite",
                    note = "Найстаріша, але стабільна"
                )
            ),
            note = "Ключ безкоштовний у Google AI Studio. Gemini — найкращий вибір для скріншотів: читає формули й український текст."
        ),
        OwnProviderPreset(
            id = "groq",
            label = "Groq",
            baseUrl = "https://api.groq.com/openai/v1",
            model = "qwen/qwen3.8-27b",
            keyUrl = "https://console.groq.com/keys",
            providerCode = 71,
            models = listOf(
                OwnModel(
                    id = "qwen/qwen3.8-27b",
                    label = "Qwen 3.8 27B",
                    note = "Бачить скріншоти · дуже швидка"
                ),
                OwnModel(
                    id = "openai/gpt-oss-120b",
                    label = "GPT-OSS 120B",
                    note = "Сильний текст · для скріншотів краще Qwen"
                ),
                OwnModel(
                    id = "openai/gpt-oss-20b",
                    label = "GPT-OSS 20B",
                    note = "Найшвидший текст · легкий ліміт"
                )
            ),
            note = "Ключ безкоштовний у Groq Console. Qwen читає скріншоти, GPT-OSS — швидкий текст. Ліміт безкоштовного плану невеликий."
        ),
        OwnProviderPreset(
            id = "openrouter",
            label = "OpenRouter",
            baseUrl = "https://openrouter.ai/api/v1",
            model = "google/gemma-4-31b-it:free",
            keyUrl = "https://openrouter.ai/keys",
            providerCode = 72,
            models = listOf(
                OwnModel(
                    id = "google/gemma-4-31b-it:free",
                    label = "Gemma 4 31B (free)",
                    note = "Безкоштовна · бачить скріншоти"
                ),
                OwnModel(
                    id = "nvidia/nemotron-3.5-super-vl:free",
                    label = "Nemotron 3.5 Super VL (free)",
                    note = "Безкоштовна vision-модель · повільніша"
                ),
                OwnModel(
                    id = "google/gemma-4-26b-a4b-it:free",
                    label = "Gemma 4 26B A4B (free)",
                    note = "Легша й швидша · для простих питань"
                ),
                OwnModel(
                    id = "openrouter/free",
                    label = "OpenRouter Free Router",
                    note = "Автовибір безкоштовної моделі під запит"
                )
            ),
            note = "Один ключ до багатьох моделей. Безкоштовні моделі мають ліміт (приблизно 50 запитів/день; більше — після $10 на балансі)."
        ),
        OwnProviderPreset(
            id = CUSTOM,
            label = "Інший",
            baseUrl = "",
            model = "",
            keyUrl = "",
            providerCode = 74,
            note = "Будь-який OpenAI-сумісний API. Вкажіть адресу, ID моделі та ключ."
        )
    )

    fun byId(id: String): OwnProviderPreset =
        presets.firstOrNull { it.id == id } ?: presets.first { it.id == DEFAULT_ID }

    fun isCustom(id: String): Boolean = id == CUSTOM

    fun isPreset(id: String): Boolean = presets.any { it.id == id && it.id != CUSTOM }

    fun presetModels(id: String): List<OwnModel> = byId(id).models

    fun defaultModel(id: String): String = byId(id).model
}
