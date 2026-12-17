package com.testhelper.app

import android.graphics.Bitmap
import android.util.Base64
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

class AiException(message: String) : Exception(message)

/**
 * Internal names only — nothing here is shown in the UI.
 */
object AiClient {

    // Answers come only from the user's own provider key (BYOK). There is no
    // shared server pool anymore, so nothing provider-related is bundled in
    // the APK. "model" is a placeholder that postOwn replaces.
    private const val MODEL = "solver"
    private const val MAX_FALLBACK_ATTEMPTS = 12

    private fun userAgent(): String = "Solver/${BuildConfig.VERSION_NAME} (Android)"

    // Own-key calls: provider timeouts must not keep the user waiting forever;
    // a clear error is better than a silent failure without a fallback.
    private val ownHttp = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(90, TimeUnit.SECONDS)
        .callTimeout(110, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    @Volatile
    private var lastPostAtMs: Long = 0L

    /**
     * Provider code of the last successful request for statistics:
     * 70 own Gemini, 71 own Groq, 72 own OpenRouter, 73 own DeepSeek,
     * 74 own custom, 90 packet, 91 vaaya, 92 kado, 93 openrouter,
     * 94 vaaya gpt-oss, 95 dl.new, 96 gemini, 97 groq,
     * 98 nvidia, 99 openrouter, -1 unknown/scripted.
     */
    @Volatile
    var lastProviderCode: Int = -1
        private set

    @Volatile
    var lastPromptTokens: Int = 0
        private set

    @Volatile
    var lastCompletionTokens: Int = 0
        private set

    @Volatile
    var lastTotalTokens: Int = 0
        private set

    private fun captureUsage(responseText: String) {
        try {
            val u = JSONObject(responseText).optJSONObject("usage") ?: return
            lastPromptTokens = u.optInt("prompt_tokens")
            lastCompletionTokens = u.optInt("completion_tokens")
            val total = u.optInt("total_tokens")
            lastTotalTokens = if (total > 0) total else lastPromptTokens + lastCompletionTokens
        } catch (_: Exception) {
        }
    }

    /** Paces model requests (min. gap between POSTs) to avoid 429 bursts. */
    private fun paceRequests(minGapMs: Long = 1000L) {
        synchronized(this) {
            val now = System.currentTimeMillis()
            if (lastPostAtMs > 0) {
                val waitMs = minGapMs - (now - lastPostAtMs)
                if (waitMs > 0) {
                    try {
                        Thread.sleep(waitMs)
                    } catch (_: InterruptedException) {
                    }
                }
            }
            lastPostAtMs = System.currentTimeMillis()
        }
    }

    fun analyzeScreenshot(
        bitmap: Bitmap,
        mode: AssistMode,
        languageCode: String,
        searchContext: String? = null,
        previousJson: String? = null,
        includeImage: Boolean? = null
    ): AnalysisResult {
        if (!hasProviderKey()) {
            throw AiException("Додайте свій API-ключ у Налаштуваннях → «Свій API-ключ».")
        }
        val langName = if (languageCode == "en") "English" else "Ukrainian"

        val withImage = includeImage ?: (previousJson == null)
        val b64 = if (withImage) {
            // Keep a 900px-wide screenshot (readable formulas/superscripts,
            // bounded upload and vision-token cost) but encode at q86 instead
            // of q80 so thin Ukrainian letters and math signs do not smear.
            val scaled = if (bitmap.width > 900) {
                val nh = (900f * bitmap.height / bitmap.width).toInt().coerceAtLeast(1)
                Bitmap.createScaledBitmap(bitmap, 900, nh, true)
            } else {
                null
            }
            try {
                val out = ByteArrayOutputStream()
                (scaled ?: bitmap).compress(Bitmap.CompressFormat.JPEG, 86, out)
                Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            } finally {
                scaled?.recycle()
            }
        } else ""

        val system = buildString {
            append("You are an expert Ukrainian school tutor and a precise visual test solver. The screenshot shows one test question and its visible answer options (math formulas, Ukrainian language, literature, history, etc.). ")
            append("Reply with ONE valid JSON object only, no markdown, no text outside JSON. Put \"solution\" FIRST, then the answer fields: ")
            append("{\"solution\":\"step-by-step solution\",\"question\":string,\"question_box\":{\"x\":int,\"y\":int,\"w\":int,\"h\":int},\"options\":[string],\"answers\":[{\"text\":string,\"letter\":string,\"input\":boolean,\"x\":int,\"y\":int,\"w\":int,\"h\":int}],\"explanation\":string,\"confidence\":number,\"needs_search\":boolean,\"search_query\":string}. ")
            append("STEP 1 — Read the screen carefully. Transcribe the question and EVERY visible option in order EXACTLY as shown. Keep signs, fractions, exponents (², ³, ⁻¹), parentheses, minus signs, decimal commas, variables and Ukrainian letters exact; do not drop or swap digits (3 vs 8, 1 vs 7). ")
            append("options: every visible option text in order; an empty list only for typed-input tasks. Ignore the small floating star/button overlay in a corner — it is not part of the test. Identify option labels as shown (А/Б/В/Г/Д... or A/B/C/D...); if options have no labels, use А, Б, В, Г... for Ukrainian tests and A, B, C, D... for English tests. ")
            append("STEP 2 — Solve in \"solution\" (2–6 short numbered steps, in Ukrainian if the test is Ukrainian; never guess). For math: show the actual calculation — common denominators, exponent rules (aᵐ·aⁿ=aᵐ⁺ⁿ, (aᵐ)ⁿ=aᵐⁿ, a⁻ⁿ=1/aⁿ, (a/b)⁻ⁿ=(b/a)ⁿ), simplification, solving the equation, checking the domain (denominator ≠ 0; reject extraneous roots), then substitute back and verify. Compare every option with your computed result. Checks: 5⁰=1; (−a) even power is positive; (x²−4)/(x−2)=0 has only ONE root x=−2; 0,00072=7,2·10⁻⁴; 45 600=4,56·10⁴. ")
            append("For Ukrainian language: apply the exact rule and check EVERY word in EVERY option. Apostrophe after б, п, в, м, ф, р before я, ю, є, ї (об'єм, подвір'я, в'ялий, бур'як, комп'ютер, черв'як, з'їсти, під'їхати, роз'яснення; NO apostrophe in бюджет, дебют, рюкзак, свято, Святослав, цвях, тьмяний, морквяний, духмяний, різдвяний, дзвякнути). Soft sign ь (більярд, сільський, близько, льон, сьогодні; NOT after ш: дивишся; NOT in шістсот, корінчик, балкончик). Doubled letters (Голландія, імміграція, Аллах, обличчя, стаття, життя, ніччю; NOT in новела, професор, піца, вето, маса, шосе, Одіссей). Watch straight-quote traps: осв\"ячений, рив\"єра, прем\"єра are wrong; check each word separately. ")
            append("For literature/history/other facts: identify the exact work/event and verify that similar options are not traps. ")
            append("STEP 3 — Final answer fields. In a multiple-choice test there is always at least one correct option: never return empty answers or \"none of the options is correct\" — choose the best supported option(s) according to the rules. If ONE option is correct: exactly one answers entry. If SEVERAL options are correct (multiple-select / \"кілька правильних відповідей\"): a separate answers entry for EACH correct option, in option order; never pack several answers into one entry. ")
            append("text copies the correct option text EXACTLY as shown (or the typed answer). letter is the option label as shown: Ukrainian labels are Cyrillic А, Б, В, Г, Д (third option is \"В\", not Latin \"B\"); Latin A, B, C, D only for Latin labels; if no labels, use order. For typed answers letter is empty and input=true, with the box around the input field; several blanks = several entries. ")
            append("For matching/connection tasks (connect left items 1, 2, 3... with right options А, Б, В... or A, B, C...) return ONE answers entry PER PAIR: text like \"1 — В. Листя\" (left label — right label + right text), letter like \"1-В\", box around the RIGHT-side element of that pair. For ordering return one entry per position. ")
            append("Coordinates x,y,w,h (both question_box and answers) are normalized 0..1000 relative to the WHOLE screenshot including status/browser bars; x,y is the top-left corner. Make each box hug its element tightly: include the radio circle/checkbox and the full text; for option cards enclose the whole card, for plain text lines only that line. Boxes must not overlap neighbouring options. question_box tightly around the question text/prompt only (not the options); omit it or use zeros if no visible question. Verify every box against the image position before answering. ")
            append("explanation: at most 25 words, in $langName, simple and clear; state only facts you are sure about and never invent details. confidence: honest 0..1 after verification. ")
            append("needs_search: true only if you are genuinely unsure about a factual detail and a web search could decide it (never for math calculations); then search_query is one short self-contained query. Otherwise false. ")
            append("When a question quotes song/text lines, identify the work by the exact quoted line, not by the general theme — similar themed options are common traps. If the screen does not show a question, answers is empty and explanation says so briefly. ")
            append("For ANY other task type (classify, fill blanks, mark/draw on the image, grids, true/false for several statements): do your best — box every place that must be selected, marked, drawn or filled, and describe what belongs there in text. Never refuse or say the task type is unknown; attempt the most plausible completion.")
        }

        val userText = buildString {
            if (previousJson != null) {
                append("Previous analysis of the same screen:\n")
                append(previousJson)
                append("\n\nAdditional context (search results and/or a verification request):\n")
                append(searchContext.orEmpty())
                append("\n\nReturn the final JSON in the same schema. Verify every box against the image (when attached) and move/resize boxes if they do not hug the right elements. Change answer texts only if the context or image proves them wrong. needs_search=false now.")
            } else {
                append("Analyze the test/question on this screenshot. Find the correct answer(s), give boxes for them, and a short explanation in $langName.")
                if (!searchContext.isNullOrBlank()) {
                    append("\n\nAdditional search results:\n")
                    append(searchContext)
                }
            }
        }

        val content = JSONArray()
        content.put(JSONObject().put("type", "text").put("text", userText))
        if (withImage) {
            content.put(
                JSONObject()
                    .put("type", "image_url")
                    .put(
                        "image_url",
                        JSONObject()
                            .put("url", "data:image/jpeg;base64,$b64")
                            .put("detail", "high")
                    )
            )
        }

        val messages = JSONArray()
        messages.put(JSONObject().put("role", "system").put("content", system))
        messages.put(JSONObject().put("role", "user").put("content", content))

        val body = JSONObject()
            .put("model", MODEL)
            .put("messages", messages)
            .put("stream", false)

        // Modes differ by token budget (and by how AssistantService escalates).
        body.put("temperature", 0.1)
        body.put(
            "max_tokens", when (mode) {
                AssistMode.FAST -> 1200
                AssistMode.BALANCED -> 1600
                AssistMode.AUTO -> 2000
                AssistMode.MAX -> 2400
            }
        )

        val raw = postChain(
            body.toString(),
            accept = { rawText ->
                try {
                    parseResult(rawText)
                    true
                } catch (_: Exception) {
                    false
                }
            }
        )
        return parseResult(raw)
    }

    private fun hasProviderKey(): Boolean =
        SettingsStore.ownProviderConfig() != null

    private class OwnKeyHttpException(
        val code: Int,
        val detail: String,
        val untilMs: Long = 0L,
        val retryAfterMs: Long = 0L
    ) : Exception("own key http $code")

    /** Parses Retry-After seconds or OpenRouter's X-RateLimit-Reset (epoch ms). */
    private fun retryAfterFromHeaders(headers: okhttp3.Headers, nowMs: Long): Long {
        val reset = headers["X-RateLimit-Reset"]?.trim()?.toLongOrNull()
        if (reset != null && reset > nowMs) return reset - nowMs
        val retry = headers["Retry-After"]?.trim()?.toLongOrNull()
        if (retry != null && retry > 0) return retry * 1000L
        return 0L
    }

    /** Residual provider body hints for a 429 (Gemini/OpenRouter include retry delay in text). */
    private fun retryDelayFromBody(body: String): Long {
        val patterns = listOf(
            Regex("\"retryDelay\"\\s*:\\s*\"(\\d+(?:\\.\\d+)?)s\""),
            Regex("retry in (\\d+(?:\\.\\d+)?)s", RegexOption.IGNORE_CASE),
            Regex("\"retry_after\"\\s*:\\s*(\\d+)")
        )
        for (re in patterns) {
            val m = re.find(body) ?: continue
            val sec = m.groupValues[1].toDoubleOrNull() ?: continue
            if (sec > 0) return (sec * 1000.0).toLong()
        }
        return 0L
    }

    /** Pause length when a provider answers 429 without a reset header or body hint. */
    private fun fallbackRateLimitPauseMs(code: Int, nowMs: Long, providerId: String): Long {
        if (code == 429) {
            val next = OwnProviders.nextQuotaResetMs(providerId, nowMs)
            return if (next != null) next - nowMs else 60_000L
        }
        if (code == 402) return 30 * 60 * 1000L
        return 0L
    }

    /**
     * Direct call to a user's OpenAI-compatible provider. The response is the
     * standard chat-completions shape, so parsing stays shared.
     */
    private fun postOwn(
        cfg: OwnProviderConfig,
        bodyJson: String
    ): String {
        val body = JSONObject(bodyJson)
        body.put("model", cfg.model)
        val url = cfg.baseUrl.trimEnd('/') + "/chat/completions"
        val host = try { java.net.URI(url).host.orEmpty() } catch (_: Exception) { "" }
        when {
            // Gemini's OpenAI-compatible endpoint always spends tokens on
            // thinking; keep enough budget so the JSON answer is not truncated.
            host.contains("googleapis.com") -> {
                body.put("max_tokens", maxOf(body.optInt("max_tokens", 0), 3200))
                body.put("reasoning_effort", "low")
            }
            host.contains("openrouter.ai") -> {
                // Free reasoning models can burn the whole budget before the
                // answer; give room and ask for light reasoning.
                body.put("max_tokens", maxOf(body.optInt("max_tokens", 0), 4000))
                if (!body.has("reasoning")) {
                    body.put("reasoning", JSONObject().put("effort", "low"))
                }
            }
            host.contains("groq.com") -> {
                body.put("max_tokens", maxOf(body.optInt("max_tokens", 0), 2600))
                body.put("reasoning_effort", "low")
            }
            cfg.model.contains("gemini-", ignoreCase = true) -> {
                body.put("max_tokens", maxOf(body.optInt("max_tokens", 0), 3200))
            }
        }
        val builder = Request.Builder()
            .url(url)
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer ${cfg.key}")
            .header("User-Agent", userAgent())
            .post(body.toString().toRequestBody(jsonMedia))
        if (host.contains("openrouter.ai")) {
            builder.header("HTTP-Referer", "https://solver.arewfast535.workers.dev")
            builder.header("X-Title", "Solver")
        }
        SettingsStore.ownMarkRequest(cfg.id, cfg.model)
        ownHttp.newCall(builder.build()).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val nowMs = System.currentTimeMillis()
                var retryAfterMs = retryAfterFromHeaders(response.headers, nowMs)
                if (retryAfterMs <= 0 && response.code == 429) {
                    retryAfterMs = retryDelayFromBody(text)
                }
                val pauseUntil = if (retryAfterMs > 0 && (response.code == 429 || response.code == 402)) {
                    (nowMs + retryAfterMs).coerceAtMost(nowMs + 24 * 60 * 60 * 1000L)
                } else {
                    nowMs + fallbackRateLimitPauseMs(response.code, nowMs, cfg.id)
                }
                throw OwnKeyHttpException(response.code, text.take(220), pauseUntil, retryAfterMs)
            }
            captureUsage(text)
            val content = extractContent(text)
            lastProviderCode = cfg.providerCode
            return content
        }
    }

    /**
     * OpenRouter reports the exact free-model request counter per key
     * (`free_model_daily_requests` in GET /api/v1/key). Sum it over all keys
     * the user added for the provider; errors are ignored (supplementary info).
     */
    private fun fetchOpenRouterQuota(baseUrl: String, key: String): OwnQuota? {
        return try {
            val request = Request.Builder()
                .url(baseUrl.trimEnd('/') + "/key")
                .header("Authorization", "Bearer $key")
                .header("User-Agent", userAgent())
                .get()
                .build()
            ownHttp.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) return@use null
                val data = JSONObject(text).optJSONObject("data") ?: return@use null
                val quota = data.optJSONObject("free_model_daily_requests") ?: return@use null
                val used = quota.optInt("used", 0)
                val limit = quota.optInt("limit", 0)
                val remaining = quota.optInt("remaining", 0)
                if (limit > 0) OwnQuota(used = used, limit = limit, remaining = remaining) else null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun refreshOpenRouterQuota(providerId: String, baseUrl: String, keys: List<String>) {
        var used = 0
        var limit = 0
        var remaining = 0
        var any = false
        keys.forEach { k ->
            val q = fetchOpenRouterQuota(baseUrl, k)
            if (q != null) {
                used += q.used
                limit += q.limit
                remaining += q.remaining
                any = true
            }
        }
        if (any && limit > 0) {
            SettingsStore.setOwnLiveQuota(
                providerId, keys.joinToString("|"),
                OwnQuota(used = used, limit = limit, remaining = remaining)
            )
        }
    }

    /**
     * "Оновити" button in settings: asks the provider how much free quota is
     * left right now. OpenRouter answers with exact numbers; other providers
     * do not expose this over API, so their text relies on local counting.
     */
    fun refreshQuota(cfg: OwnProviderConfig): String {
        val host = try { java.net.URI(cfg.baseUrl.trimEnd('/') + "/chat/completions").host.orEmpty() } catch (_: Exception) { "" }
        if (host.contains("openrouter.ai")) {
            val keys = if (cfg.keys.isNotEmpty()) cfg.keys else listOf(cfg.key)
            refreshOpenRouterQuota(cfg.id, cfg.baseUrl, keys)
            val q = SettingsStore.ownLiveQuota(cfg.id, keys.joinToString("|"))
            if (q != null) {
                val keyWord = if (keys.size > 1) " (${keys.size} ключі)" else ""
                return "OpenRouter$keyWord: залишилось ${q.remaining} із ${q.limit} безкоштовних запитів на сьогодні (використано ${q.used})."
            }
            return "Не вдалося отримати залишок від OpenRouter. Перевірте ключі та інтернет."
        }
        return "Цей провайдер не показує залишок ліміту через API. Точні ліміти — у кабінеті провайдера; Solver рахує ваші запити приблизно."
    }


    /**
     * "Перевірити ключі" in settings: checks every key added for the selected
     * provider. First tries the free /models endpoint; some custom APIs have
     * no /models, so a tiny chat request is sent instead. Never throws.
     */
    fun testOwnProvider(cfg: OwnProviderConfig): String {
        if (cfg.model.isBlank()) return "Вкажіть ID моделі"
        val keys = if (cfg.keys.isNotEmpty()) cfg.keys else listOf(cfg.key)
        val usable = keys.filter { it.isNotBlank() }
        if (usable.isEmpty()) return "Спочатку вставте API-ключ"
        if (usable.size == 1) {
            return testOwnKey(cfg.copy(key = usable.first(), keys = listOf(usable.first())))
        }
        return usable.mapIndexed { idx, k ->
            val one = testOwnKey(cfg.copy(key = k, keys = listOf(k)))
            "Ключ ${idx + 1}: $one"
        }.joinToString("\n")
    }

    private fun testOwnKey(cfg: OwnProviderConfig): String {
        if (cfg.key.isBlank()) return "Спочатку вставте API-ключ"
        if (cfg.model.isBlank()) return "Вкажіть ID моделі"
        return try {
            val url = cfg.baseUrl.trimEnd('/') + "/models"
            val request = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${cfg.key}")
                .header("User-Agent", userAgent())
                .get()
                .build()
            ownHttp.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                when {
                    response.isSuccessful -> {
                        val ids = try {
                            val data = JSONObject(text).optJSONArray("data")
                            buildList {
                                for (i in 0 until (data?.length() ?: 0)) {
                                    val id = data?.optJSONObject(i)?.optString("id", "").orEmpty()
                                    if (id.isNotBlank()) add(id.removePrefix("models/"))
                                }
                            }
                        } catch (_: Exception) {
                            emptyList()
                        }
                        when {
                            ids.isEmpty() -> "Ключ працює"
                            ids.any { it == cfg.model || it.endsWith("/" + cfg.model) } ->
                                "Ключ працює · модель доступна"
                            else -> "Ключ працює, але модель «${cfg.model}» не знайдена у списку"
                        }
                    }
                    response.code == 401 || response.code == 403 ->
                        "Ключ не підходить (${response.code})"
                    response.code == 400 ->
                        "Ключ не підходить або запит відхилено (400)"
                    response.code == 429 -> "Ключ працює, але ліміт зараз вичерпано"
                    response.code == 404 || response.code == 405 ->
                        // Custom OpenAI-compatible APIs often have no /models.
                        pingOwnChat(cfg)
                    else -> "Провайдер відповів кодом ${response.code}"
                }
            }
        } catch (_: Exception) {
            "Немає з'єднання з провайдером. Перевірте інтернет і адресу API."
        }
    }

    /** Tiny real request used only by "Перевірити ключ" when /models is absent. */
    private fun pingOwnChat(cfg: OwnProviderConfig): String {
        return try {
            val body = JSONObject()
                .put("model", cfg.model)
                .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", "ping")))
                .put("max_tokens", 8)
                .put("stream", false)
            val request = Request.Builder()
                .url(cfg.baseUrl.trimEnd('/') + "/chat/completions")
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer ${cfg.key}")
                .header("User-Agent", userAgent())
                .post(body.toString().toRequestBody(jsonMedia))
                .build()
            ownHttp.newCall(request).execute().use { response ->
                response.body?.string()
                when (response.code) {
                    in 200..299 -> "Ключ працює · модель відповідає"
                    401, 403 -> "Ключ не підходить (${response.code})"
                    402 -> "Ключ прийнято, але на балансі немає коштів"
                    404 -> "Модель не знайдена. Перевірте ID моделі."
                    429 -> "Ключ працює, але ліміт зараз вичерпано"
                    else -> "Провайдер відповів кодом ${response.code}"
                }
            }
        } catch (_: Exception) {
            "Немає з'єднання з провайдером. Перевірте інтернет і адресу API."
        }
    }

    private fun candidateList(primary: OwnProviderConfig): List<OwnProviderConfig> {
        val out = ArrayList<OwnProviderConfig>()
        val seen = HashSet<String>()
        fun add(provider: OwnProviderPreset, model: String, baseUrl: String, keys: List<String>) {
            if (model.isBlank() || keys.isEmpty()) return
            val url = baseUrl.trim().trimEnd('/')
            if (!url.startsWith("https://")) return
            keys.forEach { rawKey ->
                val key = rawKey.trim()
                if (key.isBlank()) return@forEach
                val id = provider.id + "|" + model + "|" + key
                if (seen.add(id)) {
                    out.add(
                        OwnProviderConfig(
                            id = provider.id,
                            label = provider.label,
                            baseUrl = url,
                            model = model,
                            key = key,
                            providerCode = provider.providerCode,
                            keys = listOf(key)
                        )
                    )
                }
            }
        }
        val primaryPreset = OwnProviders.byId(primary.id)
        val primaryKeys = SettingsStore.ownKeys(primary.id)
        // 1. Selected provider + selected model (all its keys).
        add(primaryPreset, primary.model, primary.baseUrl, primaryKeys)
        // 2. Same provider, other models in catalog order.
        if (!OwnProviders.isCustom(primary.id)) {
            primaryPreset.models.map { it.id }.filter { it != primary.model }.forEach { m ->
                add(primaryPreset, m, primaryPreset.baseUrl, primaryKeys)
            }
        }
        // 3. Other configured providers: their default model first, then the rest.
        OwnProviders.presets.filter { it.id != OwnProviders.CUSTOM && it.id != primary.id }.forEach { p ->
            val keys = SettingsStore.ownKeys(p.id)
            if (keys.isNotEmpty()) {
                add(p, p.model, p.baseUrl, keys)
                p.models.map { it.id }.filter { it != p.model }.forEach { m -> add(p, m, p.baseUrl, keys) }
            }
        }
        // 4. Custom provider if the user configured it (and it is not primary).
        if (primary.id != OwnProviders.CUSTOM) {
            val cKeys = SettingsStore.ownKeys(OwnProviders.CUSTOM)
            val cModel = SettingsStore.ownModel(OwnProviders.CUSTOM)
            val cBase = SettingsStore.ownBaseUrl(OwnProviders.CUSTOM)
            if (cKeys.isNotEmpty() && cModel.isNotBlank()) {
                add(OwnProviders.byId(OwnProviders.CUSTOM), cModel, cBase, cKeys)
            }
        }
        return out
    }

    private fun isCandidatePaused(c: OwnProviderConfig, now: Long): Boolean =
        SettingsStore.ownKeyPausedUntil(c.id, c.key) > now ||
            SettingsStore.ownModelPausedUntil(c.id, c.key, c.model) > now

    /**
     * Solves through the user's own providers only. There is no server pool.
     * If the selected model/key fails or hits a limit, the request is silently
     * passed to the next key/model/provider that has a usable key. Only when
     * nothing is available anymore does the user see a calm error.
     */
    private fun postChain(
        bodyJson: String,
        accept: (String) -> Boolean = { true }
    ): String {
        val primary = SettingsStore.ownProviderConfig()
            ?: throw AiException(
                "Додайте свій API-ключ: Налаштування → «Свій API-ключ». " +
                    "Gemini, Groq і OpenRouter мають безкоштовні моделі."
            )
        val candidates = candidateList(primary)
        if (candidates.isEmpty()) {
            throw AiException("Не вдалося отримати відповідь: немає доступних моделей. Перевірте ключі в Налаштуваннях.")
        }
        val now = System.currentTimeMillis()
        val available = candidates.filter { !isCandidatePaused(it, now) }
        if (available.isEmpty()) {
            throw AiException("Усі доступні моделі тимчасово на паузі через ліміт. Спробуйте пізніше або додайте інший ключ.")
        }
        var attempts = 0
        var sawHttp = false
        var sawNetwork = false
        val deadline = now + 90_000L
        for (cfg in available) {
            if (attempts >= MAX_FALLBACK_ATTEMPTS) break
            if (System.currentTimeMillis() > deadline) break
            if (isCandidatePaused(cfg, System.currentTimeMillis())) continue
            attempts++
            try {
                paceRequests(250)
                val parsed = postOwn(cfg, bodyJson)
                if (!accept(parsed)) {
                    sawHttp = true
                    continue
                }
                SettingsStore.setOwnLastAnswerMs(cfg.id, cfg.model, System.currentTimeMillis())
                SettingsStore.clearOwnModelPause(cfg.id, cfg.key, cfg.model)
                SettingsStore.clearOwnKeyPause(cfg.id, cfg.key)
                return parsed
            } catch (e: AiException) {
                // Unparseable/empty upstream answer: try the next model.
                sawHttp = true
                continue
            } catch (e: OwnKeyHttpException) {
                sawHttp = true
                val t = System.currentTimeMillis()
                when (e.code) {
                    429, 402 -> if (e.untilMs > t) {
                        SettingsStore.setOwnModelPausedUntil(cfg.id, cfg.key, cfg.model, e.untilMs)
                    }
                    401, 403 -> SettingsStore.setOwnKeyPausedUntil(cfg.id, cfg.key, t + 10 * 60 * 1000L)
                    400, 404 -> SettingsStore.setOwnModelPausedUntil(cfg.id, cfg.key, cfg.model, t + 5 * 60 * 1000L)
                    500, 502, 503, 504 -> SettingsStore.setOwnModelPausedUntil(cfg.id, cfg.key, cfg.model, t + 60_000L)
                }
                continue
            } catch (_: java.net.SocketTimeoutException) {
                sawNetwork = true
                continue
            } catch (_: Exception) {
                sawNetwork = true
                continue
            }
        }
        if (!sawHttp && sawNetwork) {
            throw AiException("Немає з'єднання з провайдером. Перевірте інтернет і спробуйте ще раз.")
        }
        throw AiException(
            "Не вдалося отримати відповідь: усі доступні моделі зараз недоступні. " +
                "Перевірте ключі в Налаштуваннях або спробуйте пізніше."
        )
    }

    private fun extractContent(responseJson: String): String {
        val root = JSONObject(responseJson)
        val choices = root.optJSONArray("choices")
        val message = choices
            ?.optJSONObject(0)
            ?.optJSONObject("message")
        var content = message?.optString("content", "").orEmpty()
        if (content.isBlank()) {
            // Some responses carry the text only in reasoning_content.
            content = message?.optString("reasoning_content", "").orEmpty()
        }
        if (content.isBlank()) {
            throw AiException("Сервіс повернув порожню відповідь. Натисніть ще раз.")
        }
        return content
    }

    /**
     * Filming-mode prep: one fast non-streaming vision call. [onUpdate]
     * fires once with the parsed letter/question before returning.
     */
    fun analyzeVideo(
        bitmap: Bitmap,
        languageCode: String,
        onUpdate: (letter: String, question: String) -> Unit
    ): VideoResult {
        if (!hasProviderKey()) throw AiException("Додайте свій API-ключ у Налаштуваннях → «Свій API-ключ».")
        val langName = if (languageCode == "en") "English" else "Ukrainian"

        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 84, out)
        val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)

        val system = "You are a fast quiz solver. Look at the screenshot " +
            "(ignore any floating star/button overlay in a corner) and output ONLY compact JSON, no markdown: " +
            "{\"q\":\"core expression of the question\",\"letter\":\"Б\",\"text\":\"...\",\"confidence\":0.95}. " +
            "q is a short transcription of the core question/expression only. " +
            "letter is the correct option label (А/Б/В/Г or A/B/C/D by order), " +
            "text is the exact correct answer text. The test is in $langName."

        val content = JSONArray()
        content.put(
            JSONObject().put(
                "type", "text"
            ).put(
                "text",
                "What is the correct answer to the question on this screenshot? JSON only."
            )
        )
        content.put(
            JSONObject()
                .put("type", "image_url")
                .put("image_url", JSONObject().put("url", "data:image/jpeg;base64,$b64"))
        )
        val messages = JSONArray()
        messages.put(JSONObject().put("role", "system").put("content", system))
        messages.put(JSONObject().put("role", "user").put("content", content))

        val body = JSONObject()
            .put("model", MODEL)
            .put("messages", messages)
            .put("stream", false)
            .put("temperature", 0.2)
            .put("max_tokens", 400)
            .toString()

        val raw = postChain(
            body,
            accept = { rawText ->
                try {
                    extractJsonObject(rawText) != null
                } catch (_: Exception) {
                    false
                }
            }
        )
        val o = jsonObjectCandidates(raw).firstOrNull {
            it.optString("text", "").isNotBlank() || it.has("letter")
        } ?: throw AiException("Не вдалося розібрати відповідь. Спробуйте ще раз.")
        val result = VideoResult(
            letter = o.optString("letter", "").trim().take(12),
            text = o.optString("text", "").trim(),
            confidence = o.optDouble("confidence", 0.0),
            question = o.optString("q", "").trim()
        )
        onUpdate(result.letter, result.question)
        return result
    }

    /** Text-only question (knowledge-test mode): one non-streaming call. */
    fun analyzeTextQuestion(
        question: String,
        languageCode: String,
        mode: AssistMode = AssistMode.FAST
    ): VideoResult {
        if (!hasProviderKey()) throw AiException("Додайте свій API-ключ у Налаштуваннях → «Свій API-ключ».")
        val langName = if (languageCode == "en") "English" else "Ukrainian"
        val system = "You are an expert Ukrainian school tutor and precise quiz solver. The user gives you a quiz question as text. " +
            "Output ONLY one valid JSON object, no markdown, with \"solution\" FIRST: " +
            "{\"solution\":\"step-by-step solution\",\"letter\":\"Б\",\"text\":\"...\",\"explanation\":\"one short sentence in $langName\",\"confidence\":0.95}. " +
            "Write 2–6 short numbered steps in solution before answering. For math, show the actual calculation (common denominator, exponent rules, simplification, equation, domain check) and verify by substitution; " +
            "examples: 5⁰=1, a⁻ⁿ=1/aⁿ, (x²−4)/(x−2)=0 has only ONE root x=−2, 0,00072=7,2·10⁻⁴. " +
            "For Ukrainian language, apply the exact spelling rule and check every word: apostrophe after б, п, в, м, ф, р before я, ю, є, ї (об'єм, подвір'я, в'ялий, бур'як, комп'ютер, черв'як; NO apostrophe in бюджет, дебют, рюкзак, свято, Святослав, цвях, тьмяний, морквяний, духмяний, різдвяний, дзвякнути); soft sign ь (більярд, сільський, близько; NOT after ш: дивишся; NOT in шістсот, корінчик, балкончик); doubled letters (Голландія, імміграція, Аллах, обличчя, стаття, життя; NOT in новела, професор, піца, вето, маса, шосе, Одіссей). " +
            "For facts/literature identify the exact work and watch for trap options. " +
            "In a multiple-choice test there is always at least one correct option: never answer that none is correct (still choose the best supported option(s)). " +
            "letter is the correct option label (Ukrainian labels А/Б/В/Г/Д are Cyrillic; use Latin A/B/C/D only for Latin labels; by order if unlabeled). " +
            "If SEVERAL options are correct, list ALL their labels in letter separated by commas (\"А, В\") and ALL texts in text separated by \" • \". " +
            "If the task is MATCHING (connect left items 1, 2, 3... with right options), letter lists every pair like \"1-В, 2-А, 3-Б\" and text lists the pairs like \"1-В. Листя • 2-А. Море\". " +
            "For typed/fill-in answers letter is empty and text is what to type (several blanks joined by \" • \"). " +
            "For any other task type, do your best and give the most plausible answer instead of refusing. " +
            "The question is in $langName."
        val messages = JSONArray()
        messages.put(JSONObject().put("role", "system").put("content", system))
        messages.put(
            JSONObject().put("role", "user").put("content", question)
        )
        val body = JSONObject()
            .put("model", MODEL)
            .put("messages", messages)
            .put("stream", false)
            .put("temperature", 0.1)
        body.put(
            "max_tokens", when (mode) {
                AssistMode.FAST -> 900
                AssistMode.BALANCED -> 1300
                AssistMode.AUTO -> 1800
                AssistMode.MAX -> 2400
            }
        )
        val raw = postChain(body.toString())

        fun parsePrep(rawText: String): VideoResult? {
            val oo = jsonObjectCandidates(rawText).firstOrNull {
                !it.optString("text", "").trim().isBlank()
            } ?: return null
            val tt = oo.optString("text", "").trim()
            if (tt.isBlank() || tt.equals("null", true)) return null
            val lettersField = oo.optString("letter", "").trim()
            val lettersArray = oo.optJSONArray("letters")?.let { arr ->
                (0 until arr.length()).joinToString(", ") { arr.optString(it, "").trim() }
                    .trim(',', ' ')
            }.orEmpty()
            return VideoResult(
                letter = lettersField.ifBlank { lettersArray }.take(48),
                text = tt,
                confidence = oo.optDouble("confidence", 0.0),
                question = question,
                explanation = oo.optString("explanation", "").trim()
            )
        }

        parsePrep(raw)?.let { return it }

        // Some fallback models answer with plain text (e.g. just a number)
        // instead of JSON — accept it, unless it looks like broken JSON.
        val plain = raw.trim().trim('`', '"', '\'')
        if (plain.isNotBlank() && plain.length <= 300 &&
            !plain.equals("null", true) && !plain.startsWith("{")
        ) {
            return VideoResult(
                letter = "",
                text = plain,
                confidence = 0.5,
                question = question
            )
        }

        // Unusable answer (null text / broken JSON): retry once via the gateway.
        try {
            val retry = parsePrep(postChain(body.toString()))
            if (retry != null) return retry
        } catch (_: Exception) {
        }
        throw AiException("Не вдалося розібрати відповідь. Спробуйте ще раз.")
    }

    fun parseResult(raw: String): AnalysisResult {
        val candidates = jsonObjectCandidates(raw)
        if (candidates.isEmpty()) {
            throw AiException("Не вдалося розібрати відповідь. Натисніть кружок ще раз.")
        }
        // Prefer the candidate that actually carries the answer schema; this
        // also skips any stray JSON-looking text a provider may surround the
        // real answer with.
        val obj = candidates.firstOrNull {
            it.has("answers") || it.has("correct_answer") || it.has("question")
        } ?: candidates.first()

        val answers = mutableListOf<CorrectAnswer>()
        val arr = obj.optJSONArray("answers")
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                val text = item.optString("text", "").trim()
                if (text.isBlank() || text.equals("null", true)) continue
                val box = if (item.has("x") && item.has("y")) {
                    BoxNorm(
                        x = item.optInt("x", 0),
                        y = item.optInt("y", 0),
                        w = item.optInt("w", 200),
                        h = item.optInt("h", 60)
                    ).clamped()
                } else null
                answers.add(
                    CorrectAnswer(
                        text = text,
                        box = box,
                        isInput = item.optBoolean("input", false),
                        letter = item.optString("letter", "").trim().take(8)
                    )
                )
            }
        }
        if (answers.isEmpty()) {
            val single = obj.optString("correct_answer", "").trim()
            if (single.isNotBlank()) answers.add(CorrectAnswer(single, null))
        }

        // Drop near-duplicate boxes (same spot reported twice).
        val dedupedAnswers = mutableListOf<CorrectAnswer>()
        for (a in answers) {
            val b = a.box
            val duplicate = b != null && dedupedAnswers.any { existing ->
                val eb = existing.box
                if (eb == null) {
                    false
                } else {
                    val ix = maxOf(0, minOf(b.x + b.w, eb.x + eb.w) - maxOf(b.x, eb.x))
                    val iy = maxOf(0, minOf(b.y + b.h, eb.y + eb.h) - maxOf(b.y, eb.y))
                    val inter = ix * iy
                    val minArea = minOf(b.w * b.h, eb.w * eb.h)
                    minArea > 0 && inter.toFloat() / minArea.toFloat() > 0.7f
                }
            }
            if (!duplicate) dedupedAnswers.add(a)
        }

        val allOptions = mutableListOf<String>()
        obj.optJSONArray("options")?.let { opts ->
            for (i in 0 until minOf(opts.length(), 12)) {
                val t = opts.optString(i, "").trim().take(160)
                if (t.isNotBlank()) allOptions.add(t)
            }
        }

        // Structural normalization before anything reaches the UI:
        // 1) a single entry that packed several answers into its text is split
        //    into one entry per matched option (multi-select / matching);
        // 2) letters are derived from the matched option position (not raw
        //    model glyphs): Ukrainian labels are А, Б, В, Г... (Cyrillic), so
        //    Latin lookalikes like B/C/D must not shift the chosen option.
        val normKey = { s: String ->
            s.trim().lowercase()
                .replace(Regex("[“”„‟ʼ’`]"), "'")
                .replace(Regex("\\s+"), " ")
        }
        val cyrillicAlphabet = listOf("А", "Б", "В", "Г", "Д", "Е", "Ж", "З", "Є", "И", "І")
        val latinAlphabet = listOf("A", "B", "C", "D", "E", "F", "G", "H")
        fun letterForIndex(idx: Int, cyrillic: Boolean): String {
            val alphabet = if (cyrillic) cyrillicAlphabet else latinAlphabet
            return alphabet.getOrElse(idx) { "${idx + 1}" }
        }
        fun startsWithLabel(opt: String, labels: String): Boolean {
            val s = opt.trim()
            if (s.isEmpty() || labels.indexOf(s[0]) < 0) return false
            if (s.length == 1) return true
            val next = s[1]
            return next.isWhitespace() || next == '.' || next == ')' || next == ':' || next == '—' || next == '-'
        }
        val cyrLabels = allOptions.count { startsWithLabel(it, "АБВГДЕЄЖЗ") }
        val latLabels = allOptions.count { startsWithLabel(it, "ABCDEFGH") }
        val answerLetters = dedupedAnswers.joinToString(" ") { it.letter }
        val questionText = obj.optString("question", "")
        val qCyr = questionText.count { it in '\u0400'..'\u04FF' }
        val qLat = questionText.count { (it in 'A'..'Z') || (it in 'a'..'z') }
        val cyrillicContext = when {
            cyrLabels > latLabels -> true
            latLabels > cyrLabels -> false
            answerLetters.any { it in '\u0400'..'\u04FF' } -> true
            qCyr > 0 -> qCyr >= qLat
            else -> allOptions.any { it.any { c -> c in '\u0400'..'\u04FF' } }
        }
        fun mapLetterToContext(letter: String): String {
            val t = letter.trim()
            if (t.length == 1) {
                val idx = "ABCDEFGH".indexOf(t.uppercase())
                if (idx >= 0 && cyrillicContext) return letterForIndex(idx, true)
            }
            val pair = Regex("^(\\d+)\\s*[-–—]\\s*([A-Ha-h])$").matchEntire(t)
            if (pair != null && cyrillicContext) {
                val idx = "ABCDEFGH".indexOf(pair.groupValues[2].uppercase())
                if (idx >= 0) return pair.groupValues[1] + "-" + letterForIndex(idx, true)
            }
            return t
        }
        var finalAnswers: List<CorrectAnswer> = dedupedAnswers
        if (finalAnswers.size == 1 && allOptions.size >= 2) {
            val only = finalAnswers[0]
            val parts = only.text.split(" • ", "; ").map { it.trim() }.filter { it.isNotBlank() }
            if (parts.size >= 2) {
                val matched = parts.map { part ->
                    val nPart = normKey(part)
                    val exact = allOptions.indexOfFirst { opt -> normKey(opt) == nPart }
                    if (exact >= 0) exact else allOptions.indexOfFirst { opt ->
                        val nOpt = normKey(opt)
                        nOpt.isNotBlank() && (nPart.contains(nOpt) || nOpt.contains(nPart))
                    }
                }
                if (matched.all { it >= 0 } && matched.distinct().size == matched.size) {
                    finalAnswers = matched.map { idx ->
                        CorrectAnswer(
                            text = allOptions[idx],
                            box = only.box,
                            isInput = false,
                            letter = letterForIndex(idx, cyrillicContext)
                        )
                    }
                }
            }
        }
        finalAnswers = finalAnswers.map { ans ->
            if (ans.isInput) return@map ans
            val exactIdx = allOptions.indexOfFirst { opt -> normKey(opt) == normKey(ans.text) }
            val idx = if (exactIdx >= 0) exactIdx else allOptions.indexOfFirst { opt ->
                val nOpt = normKey(opt)
                val nAns = normKey(ans.text)
                nOpt.isNotBlank() && nAns.isNotBlank() &&
                    ((nAns.length >= 4 && nAns.contains(nOpt)) || (nOpt.length >= 4 && nOpt.contains(nAns)))
            }
            if (idx >= 0) {
                ans.copy(letter = letterForIndex(idx, cyrillicContext))
            } else if (ans.letter.isNotBlank()) {
                ans.copy(letter = mapLetterToContext(ans.letter))
            } else {
                ans
            }
        }

        val questionBoxObj = obj.optJSONObject("question_box") ?: obj.optJSONObject("questionBox")
        val questionBox = questionBoxObj?.let { qb ->
            val qw = qb.optInt("w", 0)
            val qh = qb.optInt("h", 0)
            if (qb.has("x") && qb.has("y") && qw > 0 && qh > 0) {
                BoxNorm(
                    x = qb.optInt("x", 0),
                    y = qb.optInt("y", 0),
                    w = qw,
                    h = qh
                ).clamped()
            } else null
        }

        return AnalysisResult(
            question = obj.optString("question", "").trim(),
            questionBox = questionBox,
            answers = finalAnswers,
            options = allOptions,
            explanation = obj.optString("explanation", "").trim(),
            confidence = obj.optDouble("confidence", 0.0),
            needsSearch = obj.optBoolean("needs_search", false),
            searchQuery = obj.optString("search_query", "").trim()
        )
    }

    fun resultToJson(result: AnalysisResult): String {
        val arr = JSONArray()
        result.answers.forEach { a ->
            val o = JSONObject().put("text", a.text).put("input", a.isInput).put("letter", a.letter)
            a.box?.let {
                o.put("x", it.x).put("y", it.y).put("w", it.w).put("h", it.h)
            }
            arr.put(o)
        }
        val root = JSONObject()
            .put("question", result.question)
            .put("options", JSONArray(result.options))
            .put("answers", arr)
            .put("explanation", result.explanation)
            .put("confidence", result.confidence)
        result.questionBox?.let { qb ->
            root.put(
                "question_box",
                JSONObject().put("x", qb.x).put("y", qb.y).put("w", qb.w).put("h", qb.h)
            )
        }
        return root.toString()
    }

    private fun balancedJsonObject(cleaned: String, start: Int): String? {
        var depth = 0
        var inString = false
        var escaped = false
        for (i in start until cleaned.length) {
            val c = cleaned[i]
            if (inString) {
                if (escaped) {
                    escaped = false
                } else if (c == '\\') {
                    escaped = true
                } else if (c == '"') {
                    inString = false
                }
            } else if (c == '"') {
                inString = true
            } else if (c == '{') {
                depth++
            } else if (c == '}') {
                depth--
                if (depth == 0) return cleaned.substring(start, i + 1)
            }
        }
        return null
    }

    /**
     * Repair invalid JSON string escapes (e.g. LaTeX \cdot, \left, \frac from
     * a model that forgot to double the backslash). Valid JSON escapes are
     * left untouched so newlines/quotes keep working.
     */
    private fun repairJsonEscapes(raw: String): String {
        val s = raw
        val out = StringBuilder(s.length + 16)
        var inString = false
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (!inString) {
                out.append(c)
                if (c == '"') inString = true
                i++
                continue
            }
            if (c == '"') {
                out.append(c)
                inString = false
                i++
                continue
            }
            if (c == '\\') {
                if (i + 1 >= s.length) {
                    out.append("\\\\")
                    i++
                    continue
                }
                val next = s[i + 1]
                if (next == '"' || next == '\\' || next == '/' || next == 'b' || next == 'f' ||
                    next == 'n' || next == 'r' || next == 't'
                ) {
                    out.append('\\').append(next)
                    i += 2
                    continue
                }
                if (next == 'u' && i + 5 < s.length && (2..5).all { k ->
                        val h = s[i + k]
                        h in '0'..'9' || h in 'a'..'f' || h in 'A'..'F'
                    }
                ) {
                    out.append("\\u")
                    i += 2
                    continue
                }
                out.append("\\\\")
                i++
                continue
            }
            out.append(c)
            i++
        }
        return out.toString()
    }

    /**
     * All parseable JSON objects in [raw], in order of appearance. Providers
     * occasionally wrap the answer in extra text (or promotional lines), so
     * taking the span from the first '{' to the last '}' is not reliable.
     */
    private fun jsonObjectCandidates(raw: String): List<JSONObject> {
        val cleaned = raw
            .replace("```json", "", ignoreCase = true)
            .replace("```", "")
            .trim()
        val out = mutableListOf<JSONObject>()
        var from = 0
        while (true) {
            val start = cleaned.indexOf('{', from)
            if (start < 0) break
            val candidate = balancedJsonObject(cleaned, start)
            if (candidate != null) {
                try {
                    out.add(JSONObject(candidate))
                } catch (_: Exception) {
                    try {
                        out.add(JSONObject(repairJsonEscapes(candidate)))
                    } catch (_: Exception) {
                    }
                }
            }
            from = start + 1
        }
        return out
    }

    private fun extractJsonObject(raw: String): String? {
        val cleaned = raw
            .replace("```json", "", ignoreCase = true)
            .replace("```", "")
            .trim()
        var from = 0
        while (true) {
            val start = cleaned.indexOf('{', from)
            if (start < 0) return null
            val candidate = balancedJsonObject(cleaned, start)
            if (candidate != null) {
                try {
                    JSONObject(candidate)
                    return candidate
                } catch (_: Exception) {
                    try {
                        val repaired = repairJsonEscapes(candidate)
                        JSONObject(repaired)
                        return repaired
                    } catch (_: Exception) {
                    }
                }
            }
            from = start + 1
        }
    }
}
