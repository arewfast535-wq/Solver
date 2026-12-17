package com.testhelper.app

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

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
    val providerCode: Int,
    /** All keys the user added for this provider (first = key). */
    val keys: List<String> = listOf(key)
)

/** Live remaining-quota snapshot from a provider (OpenRouter /key). */
data class OwnQuota(
    val used: Int,
    val limit: Int,
    val remaining: Int
)

data class OwnModel(
    val id: String,
    val label: String,
    /** Short line shown always in the model list. */
    val note: String = "",
    /** Full description shown after tapping "Детальніше". */
    val details: String = "",
    val free: Boolean = true,
    val vision: Boolean = true,
    val speed: String = "",
    /** Approximate free requests per day (0 = no fixed published number). */
    val dailyLimit: Int = 0,
    /** Human text overriding the default "≈ N питань/день" line. */
    val limitLabel: String = ""
)

data class OwnProviderPreset(
    val id: String,
    val label: String,
    val baseUrl: String,
    val model: String,
    val keyUrl: String,
    val providerCode: Int,
    val models: List<OwnModel> = emptyList(),
    val note: String = "",
    /** IANA timezone of the daily quota reset; blank = provider unknown. */
    val resetTz: String = "",
    /** Caveat about limits/quota shown under the limits card. */
    val quotaNote: String = ""
)

object OwnProviders {
    const val DEFAULT_ID = "gemini"
    const val CUSTOM = "custom"

    private const val GEMINI_FLASH_LIMIT = "≈ 20–500 питань/день залежно від проєкту"
    private const val GEMINI_LITE_LIMIT = "≈ 500 питань/день"
    private const val GROQ_LIMIT = "≈ 100 питань/день"
    private const val GROQ_VISION_LIMIT = "≈ 100 питань/день"
    private const val OR_FREE_LIMIT = "≈ 50 питань/день (1000 після $10 на балансі)"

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
                    note = "Найрозумніша Flash · найкраща для скріншотів",
                    details = "Флагманська Flash-модель Google 2026 року. Найкраще серед Gemini розуміє скріншоти тестів: формули, дроби, степені, таблиці й український текст. Сильна в математиці, мові й логіці. На безкоштовному плані має найменший денний ліміт серед Gemini, тому це вибір для точності, а не для довгого тесту.",
                    vision = true,
                    speed = "Середня (~2–5 с)",
                    dailyLimit = 0,
                    limitLabel = GEMINI_FLASH_LIMIT
                ),
                OwnModel(
                    id = "gemini-3.6-flash",
                    label = "Gemini 3.6 Flash",
                    note = "Попередня Flash · швидка й стабільна",
                    details = "Попереднє покоління Flash-моделі. Майже така сама точна на скріншотах, як 3.8 Flash, але трохи швидша й стабільніша на простих тестах. Гарний запасний варіант, якщо 3.8 Flash вичерпала денний ліміт або недоступна на ключі.",
                    vision = true,
                    speed = "Середня (~2–5 с)",
                    dailyLimit = 0,
                    limitLabel = GEMINI_FLASH_LIMIT
                ),
                OwnModel(
                    id = "gemini-3.5-flash-lite",
                    label = "Gemini 3.5 Flash-Lite",
                    note = "Легка · до 500 питань/день",
                    details = "Економна Flash-Lite-модель Google. Швидко відповідає, добре читає скріншоти й український текст, а на безкоштовному плані дає приблизно 500 запитів на день — у 25 разів більше за Flash. Найкраща для щоденної практики й довгих тестів; на дуже складних задачах може помилятися частіше за 3.8 Flash.",
                    vision = true,
                    speed = "Швидка (~1–3 с)",
                    dailyLimit = 500,
                    limitLabel = GEMINI_LITE_LIMIT
                ),
                OwnModel(
                    id = "gemini-3.1-flash-lite",
                    label = "Gemini 3.1 Flash-Lite",
                    note = "Легка · 500 питань/день · запасна",
                    details = "Попередня Flash-Lite-модель. Теж дає близько 500 запитів на день, добре працює з текстом і скріншотами. Тримайте як запасну, якщо 3.5 Flash-Lite вичерпала ліміт.",
                    vision = true,
                    speed = "Швидка (~1–3 с)",
                    dailyLimit = 500,
                    limitLabel = GEMINI_LITE_LIMIT
                )
            ),
            note = "Ключ безкоштовний у Google AI Studio. Gemini — найкращий вибір для скріншотів: читає формули й український текст.",
            resetTz = "America/Los_Angeles",
            quotaNote = "Google показує точні ліміти для вашого проєкту в AI Studio — вони можуть відрізнятися від орієнтовних. Ліміт діє на проєкт, а не на окремий ключ."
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
                    note = "Бачить скріншоти · дуже швидка",
                    details = "Мультимодальна модель Alibaba (27B) на серверах Groq. Єдина безкоштовна модель Groq, яка читає зображення, тому для скріншотів підходить саме вона. Відповідає дуже швидко (зазвичай 1–3 с), добре дає раду з математикою й текстом середньої складності. Безкоштовний план: ≈100 питань/день і 8 000 токенів/хв — одне фото «зʼїдає» близько 2 000 токенів, тож при частих запитах можливий короткий тайм-аут.",
                    vision = true,
                    speed = "Дуже швидка (~1–3 с)",
                    dailyLimit = 100,
                    limitLabel = GROQ_VISION_LIMIT
                ),
                OwnModel(
                    id = "openai/gpt-oss-120b",
                    label = "GPT-OSS 120B",
                    note = "Текстовий · сильний у логіці",
                    details = "Відкрита модель OpenAI (120B) із режимом міркування. Не бачить зображень, тому підходить для текстового режиму й «Перевір себе»: добре розв'язує математику, логіку й задачі з текстом. Швидка. Безкоштовний план: ≈100 питань/день.",
                    vision = false,
                    speed = "Швидка (~1–2 с)",
                    dailyLimit = 100,
                    limitLabel = GROQ_LIMIT
                ),
                OwnModel(
                    id = "openai/gpt-oss-20b",
                    label = "GPT-OSS 20B",
                    note = "Текстовий · найшвидший і легкий",
                    details = "Молодша версія GPT-OSS (20B). Дуже швидка й економна для простих текстових питань і коротких перевірок. Не читає скріншоти; на складних задачах слабша за 120B. ≈100 питань/день.",
                    vision = false,
                    speed = "Найшвидша (~1 с)",
                    dailyLimit = 100,
                    limitLabel = GROQ_LIMIT
                )
            ),
            note = "Ключ безкоштовний у Groq Console. Qwen читає скріншоти, GPT-OSS — швидкий текст. Ліміти безкоштовного плану спільні для всього акаунта Groq.",
            resetTz = "UTC",
            quotaNote = "Ліміт безкоштовного плану Groq спільний для всіх ключів одного акаунта: ≈10 запитів/хв, ≈100/день на модель, 8 000 токенів/хв."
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
                    note = "Безкоштовна · бачить скріншоти",
                    details = "Відкрита модель Google Gemma 4 (31B) через OpenRouter. Підтримує зображення, тож читає скріншоти тестів і добре працює з українською мовою. Ділить спільний ліміт безкоштовних моделей OpenRouter: 50 запитів на день і 20 на хвилину (1000/день, якщо на балансі є $10). Найзбалансованіший безкоштовний варіант OpenRouter для щоденного використання.",
                    vision = true,
                    speed = "Середня (~3–8 с)",
                    dailyLimit = 50,
                    limitLabel = OR_FREE_LIMIT
                ),
                OwnModel(
                    id = "nvidia/nemotron-3.5-super-vl:free",
                    label = "Nemotron 3.5 Super VL (free)",
                    note = "Безкоштовна vision · розумна, але повільна",
                    details = "Велика мультимодальна модель NVIDIA Nemotron 3.5 Super VL (120B, 12B активних). Добре розуміє скріншоти, документи й таблиці, має контекст до 1 млн токенів і сильне міркування. Мінус — повільна: складний скріншот може обробляти 10–25 с. Входить у той самий спільний ліміт 50 запитів/день. Беріть для складних завдань, коли час не критичний.",
                    vision = true,
                    speed = "Повільна (~10–25 с)",
                    dailyLimit = 50,
                    limitLabel = OR_FREE_LIMIT
                ),
                OwnModel(
                    id = "google/gemma-4-26b-a4b-it:free",
                    label = "Gemma 4 26B A4B (free)",
                    note = "Безкоштовна · легша й швидша",
                    details = "Полегшена Gemma 4 (26B, MoE з ~4B активних). Швидша за 31B, бачить зображення, добре підходить для простих тестів і коротких питань. Той самий спільний ліміт 50/день.",
                    vision = true,
                    speed = "Середня (~2–5 с)",
                    dailyLimit = 50,
                    limitLabel = OR_FREE_LIMIT
                ),
                OwnModel(
                    id = "openrouter/free",
                    label = "OpenRouter Free Router",
                    note = "Автовибір безкоштовної моделі",
                    details = "Службовий маршрутизатор OpenRouter: сам обирає безкоштовну модель під ваш запит (ураховує, чи є зображення). Зручно, коли не хочете думати про вибір, але якість відповіді менш передбачувана, ніж у конкретної моделі. Спільний ліміт 50/день.",
                    vision = true,
                    speed = "Залежить від моделі",
                    dailyLimit = 50,
                    limitLabel = OR_FREE_LIMIT
                )
            ),
            note = "Один ключ до багатьох моделей. Безкоштовні моделі мають спільний ліміт: 20 запитів/хв і 50/день (1000/день після $10 на балансі).",
            resetTz = "UTC",
            quotaNote = "Усі безкоштовні моделі OpenRouter ділять один денний ліміт на акаунт. Залишок можна перевірити тут у застосунку — OpenRouter повертає його через API."
        ),
        OwnProviderPreset(
            id = CUSTOM,
            label = "Інший",
            baseUrl = "",
            model = "",
            keyUrl = "",
            providerCode = 74,
            note = "Будь-який OpenAI-сумісний API. Вкажіть адресу, ID моделі та ключ. Ліміти й час оновлення залежать від вашого провайдера.",
            resetTz = "",
            quotaNote = "Solver не знає лімітів довільного провайдера — дивіться їх у його кабінеті."
        )
    )

    fun byId(id: String): OwnProviderPreset =
        presets.firstOrNull { it.id == id } ?: presets.first { it.id == DEFAULT_ID }

    fun isCustom(id: String): Boolean = id == CUSTOM

    /**
     * Google retired gemini-2.5-* for new API keys (404 "no longer available").
     * Users who had it selected are moved to the current Flash-Lite model.
     */
    fun migrateModelId(providerId: String, model: String): String {
        val m = model.trim()
        if (providerId == "gemini" && m == "gemini-2.5-flash-lite") {
            return "gemini-3.5-flash-lite"
        }
        return m
    }

    /**
     * Users often paste the full OpenAI-compatible chat URL into «Інший»
     * (…/v1/chat/completions) instead of the base URL. Strip the suffix and
     * trailing slashes so both /models and /chat/completions are built right.
     */
    fun normalizeCustomBaseUrl(raw: String): String {
        var u = raw.trim().trimEnd('/')
        if (u.endsWith("/chat/completions", ignoreCase = true)) {
            u = u.dropLast("/chat/completions".length).trimEnd('/')
        }
        return u
    }

    fun isPreset(id: String): Boolean = presets.any { it.id == id && it.id != CUSTOM }

    fun presetModels(id: String): List<OwnModel> = byId(id).models

    fun defaultModel(id: String): String = byId(id).model

    fun findModel(providerId: String, modelId: String): OwnModel? =
        byId(providerId).models.firstOrNull { it.id == modelId }

    fun limitText(model: OwnModel): String = model.limitLabel.ifBlank {
        if (model.dailyLimit > 0) "≈ ${model.dailyLimit} питань/день" else "Залежить від тарифу"
    }

    fun visionText(model: OwnModel): String = if (model.vision) "так" else "ні"

    // --- Quota clock: daily counters follow the provider's reset timezone ---

    fun quotaTz(providerId: String): TimeZone? {
        val tz = byId(providerId).resetTz
        if (tz.isBlank()) return null
        return TimeZone.getTimeZone(tz)
    }

    fun quotaDayKey(providerId: String, nowMs: Long = System.currentTimeMillis()): String {
        val tz = quotaTz(providerId) ?: TimeZone.getDefault()
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        fmt.timeZone = tz
        return fmt.format(Date(nowMs))
    }

    fun nextQuotaResetMs(providerId: String, nowMs: Long = System.currentTimeMillis()): Long? {
        val tz = quotaTz(providerId) ?: return null
        val cal = Calendar.getInstance(tz, Locale.US)
        cal.timeInMillis = nowMs
        cal.set(Calendar.HOUR_OF_DAY, 0)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        cal.add(Calendar.DAY_OF_YEAR, 1)
        return cal.timeInMillis
    }

    fun formatDuration(ms: Long): String {
        val totalMin = (ms.coerceAtLeast(0L) + 59_999L) / 60_000L
        val h = totalMin / 60
        val m = totalMin % 60
        return when {
            h > 0 && m > 0 -> "$h год $m хв"
            h > 0 -> "$h год"
            m > 0 -> "$m хв"
            else -> "менше хвилини"
        }
    }

    private val KYIV_TZ = TimeZone.getTimeZone("Europe/Kyiv")

    private fun localTime(ms: Long): String {
        val fmt = SimpleDateFormat("HH:mm", Locale("uk"))
        fmt.timeZone = KYIV_TZ
        return fmt.format(Date(ms))
    }

    fun clockText(ms: Long): String = localTime(ms)

    /** Full reset description in Ukrainian (Kyiv) time; empty for custom providers. */
    fun resetText(providerId: String, nowMs: Long = System.currentTimeMillis()): String {
        val preset = byId(providerId)
        if (preset.resetTz.isBlank()) return ""
        val next = nextQuotaResetMs(providerId, nowMs) ?: return ""
        return "Ліміти оновлюються щодня о ${localTime(next)} за київським часом " +
            "(наступне оновлення через ${formatDuration(next - nowMs)})."
    }

    /** Short hint appended to a 429 error message. */
    fun resetHint(providerId: String, nowMs: Long = System.currentTimeMillis()): String {
        val next = nextQuotaResetMs(providerId, nowMs) ?: return ""
        return "Оновиться о ${localTime(next)} за київським часом (через ${formatDuration(next - nowMs)})."
    }

    /** Safe masked representation of an API key for lists (never shows the full key). */
    fun maskKey(key: String): String {
        val k = key.trim()
        if (k.length <= 8) return "•".repeat(k.length.coerceAtLeast(4))
        return k.take(4) + "…" + k.takeLast(4)
    }
}
