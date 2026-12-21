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

/** Structured result of a real key validation (format + provider probe). */
data class KeyCheckResult(val ok: Boolean, val message: String)

object OwnProviders {
    const val DEFAULT_ID = "gemini"
    const val CUSTOM = "custom"

    private const val GEMINI_LITE_LIMIT = "≈ 250 питань/день (з Exa)"
    private const val GROQ_LIMIT = "≈ 60 текстових питань/день"
    private const val GROQ_VISION_LIMIT = "≈ 40 питань/день (200K токенів)"
    private const val OR_FREE_LIMIT = "≈ 25–50 питань/день (1000 після $10)"

    val presets: List<OwnProviderPreset> = listOf(
        OwnProviderPreset(
            id = "gemini",
            label = "Google Gemini",
            baseUrl = "https://generativelanguage.googleapis.com/v1beta/openai",
            model = "gemini-3.5-flash-lite",
            keyUrl = "https://aistudio.google.com/apikey",
            providerCode = 70,
            models = listOf(
                OwnModel(
                    id = "gemini-3.5-flash-lite",
                    label = "Gemini 3.5 Flash-Lite",
                    note = "Основна · ≈250 питань/день (з Exa)",
                    details = "Економна Flash-Lite-модель Google. Швидко відповідає (зазвичай 1–3 с), добре читає скріншоти й український текст. Офіційний безкоштовний ліміт Google (грудень 2026): 15 запитів/хв, 500 запитів/день і 250K вхідних токенів/хв на проєкт. Типове питання Solver зі скріншотом витрачає ≈3,8–4 тис. токенів (наш промт ≈2 тис., зображення 1 120, відповідь ≈0,8 тис.): без Exa це до ≈500 питань/день, а з Exa-перевіркою (2 запити на питання) — реалістично ≈250 питань/день. На дуже складних задачах може помилятися — тоді як запасну тримайте Gemini 3.1 Flash-Lite.",
                    vision = true,
                    speed = "Швидка (~1–3 с)",
                    dailyLimit = 250,
                    limitLabel = GEMINI_LITE_LIMIT
                ),
                OwnModel(
                    id = "gemini-3.1-flash-lite",
                    label = "Gemini 3.1 Flash-Lite",
                    note = "Легка · ≈250 питань/день (з Exa) · запасна",
                    details = "Попередня Flash-Lite-модель. Ті самі безкоштовні ліміти Google: 15 запитів/хв, 500/день, 250K вхідних токенів/хв на проєкт. Типове питання Solver ≈3,8–4 тис. токенів, тому з Exa-перевіркою (2 запити) реалістично ≈250 питань/день (без Exa — до 500 RPD). Добре працює з текстом і скріншотами; тримайте як запасну, якщо 3.5 Flash-Lite вичерпала ліміт.",
                    vision = true,
                    speed = "Швидка (~1–3 с)",
                    dailyLimit = 250,
                    limitLabel = GEMINI_LITE_LIMIT
                )
            ),
            note = "Ключ безкоштовний у Google AI Studio. Gemini — найкращий вибір для скріншотів: читає формули й український текст.",
            resetTz = "America/Los_Angeles",
            quotaNote = "Google показує точні ліміти для вашого проєкту в AI Studio — вони можуть відрізнятися (орієнтир грудня 2026: 15 запитів/хв, 500/день, 250K вхідних токенів/хв). Ліміт діє на проєкт, а не на окремий ключ. Типове питання ≈3,8–4 тис. токенів; з Exa-перевіркою — ≈250 питань/день."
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
                    note = "Бачить скріншоти · ≈40 питань/день",
                    details = "Мультимодальна модель Alibaba (27B) на серверах Groq. Єдина безкоштовна модель Groq, яка читає зображення, тому для скріншотів підходить саме вона. Відповідає дуже швидко (зазвичай 1–3 с). Безкоштовний план Groq (грудень 2026): 10 запитів/хв, 100/день, 8 000 токенів/хв і 200 000 токенів/день на модель (спільні для всієї організації). Одне фото = 2 048 токенів; разом із нашим промтом (≈2 тис.) і відповіддю (≈0,8 тис.) типове питання коштує ≈4,8 тис. токенів → реально ≈40 питань/день (1–2 запитань/хв через 8K TPM). З Exa-перевіркою — ≈20/день.",
                    vision = true,
                    speed = "Дуже швидка (~1–3 с)",
                    dailyLimit = 40,
                    limitLabel = GROQ_VISION_LIMIT
                ),
                OwnModel(
                    id = "openai/gpt-oss-120b",
                    label = "GPT-OSS 120B",
                    note = "Текстовий · ≈60 текстових питань/день",
                    details = "Відкрита модель OpenAI (120B) із режимом міркування. Не бачить зображень, тому для скріншотів не використовується (лише текстові запити). Безкоштовний план Groq: 10 запитів/хв, 100/день, 8 000 токенів/хв, 200 000 токенів/день на модель. Текстове питання з нашим промтом і відповіддю ≈3 тис. токенів → реально ≈60 текстових питань/день (2–3/хв).",
                    vision = false,
                    speed = "Швидка (~1–2 с)",
                    dailyLimit = 60,
                    limitLabel = GROQ_LIMIT
                )
            ),
            note = "Ключ безкоштовний у Groq Console. Qwen читає скріншоти, GPT-OSS 120B працює лише з текстом. Ліміти безкоштовного плану спільні для всієї організації Groq, а не для окремого ключа.",
            resetTz = "UTC",
            quotaNote = "Ліміт безкоштовного плану Groq спільний для всієї організації (не на ключ): 10 запитів/хв, 100/день, 8 000 токенів/хв і 200 000 токенів/день на модель. Qwen: фото 2 048 токенів + промт/відповідь ≈4,8 тис. → ≈40 питань/день (1–2/хв); GPT-OSS 120B (лише текст) ≈60/день."
        ),
        OwnProviderPreset(
            id = "openrouter",
            label = "OpenRouter",
            baseUrl = "https://openrouter.ai/api/v1",
            model = "openrouter/free",
            keyUrl = "https://openrouter.ai/keys",
            providerCode = 72,
            models = listOf(
                OwnModel(
                    id = "openrouter/free",
                    label = "OpenRouter Free Router",
                    note = "Основна · ≈25–50 питань/день",
                    details = "Службовий маршрутизатор OpenRouter: сам обирає безкоштовну модель під ваше питання (ураховує, чи є зображення). Зручно, коли не хочете думати про вибір, але якість відповіді менш передбачувана, ніж у конкретної моделі. Усі :free моделі мають спільний ліміт 20 запитів/хв і 50 запитів/день (1000/день після $10 куплених кредитів); токен-ліміту немає. Типове питання Solver ≈3–4,5 тис. токенів залежно від моделі; Exa-перевірка робить другий запит, тому ≈25 питань/день із Exa (до 50 без неї).",
                    vision = true,
                    speed = "Залежить від моделі",
                    dailyLimit = 25,
                    limitLabel = OR_FREE_LIMIT
                ),
                OwnModel(
                    id = "nvidia/nemotron-3.5-super-vl:free",
                    label = "Nemotron 3.5 Super VL (free)",
                    note = "Безкоштовна vision · думає довго · ≈25–50 питань/день",
                    details = "Велика мультимодальна модель NVIDIA Nemotron 3.5 Super VL (120B, 12B активних). Добре розуміє скріншоти, документи й таблиці, має контекст до 1 млн токенів і сильне міркування. Але на практиці вона повільна (приблизно 10–25 секунд на відповідь, на складних скріншотах довше) і схильна помилятися там, де Gemini відповідає правильно, — не найкращий вибір для тестів. Входить у той самий спільний ліміт OpenRouter: 20 запитів/хв, 50/день (1000/день після $10 кредитів); без Exa ≈50 питань/день, з Exa (2 запити) ≈25/день. Беріть лише якщо інші моделі недоступні.",
                    vision = true,
                    speed = "Повільна (~10–25 с)",
                    dailyLimit = 25,
                    limitLabel = OR_FREE_LIMIT
                )
            ),
            note = "Один ключ до багатьох моделей. Усі :free моделі мають спільний ліміт: 20 запитів/хв і 50 запитів/день (1000/день після $10 куплених кредитів). Exa-перевірка робить другий запит → ≈25 питань/день із Exa (до 50 без неї).",
            resetTz = "UTC",
            quotaNote = "Усі :free моделі OpenRouter ділять один ліміт на акаунт: 20 запитів/хв, 50/день (1000/день після $10 кредитів). Токен-ліміту немає, але одне питання з Exa-перевіркою = 2 запити. Залишок можна перевірити тут у застосунку."
        ),
        OwnProviderPreset(
            id = CUSTOM,
            label = "Інший",
            baseUrl = "",
            model = "",
            keyUrl = "",
            providerCode = 74,
            note = "Будь-який OpenAI-сумісний API. Вкажіть адресу, ID моделі та ключ. Типове питання Solver ≈3–5 тис. токенів (промт ≈2 тис. + зображення + відповідь); ліміти залежать від провайдера.",
            resetTz = "",
            quotaNote = "Solver не знає лімітів довільного провайдера — дивіться їх у його кабінеті. Орієнтир: одне питання зі скріншотом ≈3–5 тис. токенів."
        )
    )

    fun byId(id: String): OwnProviderPreset =
        presets.firstOrNull { it.id == id } ?: presets.first { it.id == DEFAULT_ID }

    fun isCustom(id: String): Boolean = id == CUSTOM

    /**
     * Google retired gemini-2.5-* for new API keys (404 "no longer available"),
     * and Gemini 3.8/3.6 Flash hang or return 503 for 20+ seconds. OpenRouter's
     * Gemma 4 31B/26B free models are upstream rate-limited (429). Users who
     * had any of them selected are moved to a working default model.
     */
    fun migrateModelId(providerId: String, model: String): String {
        val m = model.trim()
        if (providerId == "gemini" &&
            (m == "gemini-2.5-flash-lite" || m == "gemini-3.8-flash" || m == "gemini-3.6-flash")
        ) {
            return "gemini-3.5-flash-lite"
        }
        if (providerId == "openrouter" &&
            (m == "google/gemma-4-31b-it:free" || m == "google/gemma-4-26b-a4b-it:free")
        ) {
            return "openrouter/free"
        }
        // GPT-OSS 20B was the weakest preset in our benchmark (86% vs 95% for
        // 120B and 100% for Gemini 3.5 Flash-Lite): moved to 120B.
        if (providerId == "groq" && m == "openai/gpt-oss-20b") {
            return "openai/gpt-oss-120b"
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

    /**
     * Known vision capability of a model; null when it is unknown (custom
     * providers are not in the catalog). Screenshot requests must skip models
     * explicitly marked as text-only, otherwise a fallback text model answers
     * without ever seeing the question and picks the first option.
     */
    fun modelVision(providerId: String, modelId: String): Boolean? =
        findModel(providerId, modelId)?.vision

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

    /**
     * Cheap client-side format check before spending a probe request. The
     * real validation still always calls the provider API afterwards.
     */
    fun keyFormatError(providerId: String, rawKey: String): String? {
        val k = rawKey.trim()
        if (k.isEmpty()) return "Вставте API-ключ"
        if (k.any { it.isWhitespace() }) return "Ключ не має містити пробілів або переносів."
        return when (byId(providerId).id) {
            "gemini" -> if (!k.startsWith("AIza") || k.length < 30) {
                "Ключ Gemini має починатися з «AIza…» і містити близько 39 символів. Скопіюйте повний ключ із Google AI Studio."
            } else null
            "groq" -> if (!k.startsWith("gsk_") || k.length < 20) {
                "Ключ Groq має починатися з «gsk_…». Скопіюйте повний ключ із Groq Console."
            } else null
            "openrouter" -> if (!k.startsWith("sk-or-") || k.length < 20) {
                "Ключ OpenRouter має починатися з «sk-or-…». Скопіюйте повний ключ із OpenRouter."
            } else null
            else -> if (k.length < 8) "Ключ закороткий (мінімум 8 символів)." else null
        }
    }
}
