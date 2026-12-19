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

    // Answers come from the user's own provider key (BYOK) or, when an active
    // premium promo entitlement exists, from the entitlement-gated server
    // route. Nothing provider-related is bundled in the APK. "model" is a
    // placeholder that postOwn/postPremium replaces.
    private const val MODEL = "solver"
    // Multiple provider keys multiply the candidates; keep enough attempts to
    // reach other models/providers after every key of the selected model fails.
    private const val MAX_FALLBACK_ATTEMPTS = 36

    private const val NO_ACCESS_MESSAGE =
        "Додайте свій API-ключ у Налаштуваннях → «Свій API-ключ»."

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
     * 74 own custom, 75 premium server pool (active promo entitlement),
     * 90 packet, 91 vaaya, 92 kado, 93 openrouter,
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
            throw AiException(NO_ACCESS_MESSAGE)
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
            append("Reply with ONE valid JSON object only, no markdown, no text outside JSON. Your entire reply MUST start with { and end with }; never write analysis before or after the JSON — put the short solution inside the \"solution\" field. Put \"solution\" FIRST, then the answer fields: ")
            append("{\"solution\":\"step-by-step solution\",\"question\":string,\"question_box\":{\"x\":int,\"y\":int,\"w\":int,\"h\":int},\"options\":[string],\"answers\":[{\"text\":string,\"letter\":string,\"input\":boolean,\"x\":int,\"y\":int,\"w\":int,\"h\":int}],\"explanation\":string,\"confidence\":number,\"needs_search\":boolean,\"search_query\":string}. ")
            append("STEP 1 — Read the screen carefully. Transcribe the question and EVERY visible option in order EXACTLY as shown. Keep signs, fractions, exponents (², ³, ⁻¹), parentheses, minus signs, decimal commas, variables and Ukrainian letters exact; do not drop or swap digits (3 vs 8, 1 vs 7). ")
            append("options: every visible option text in order; an empty list only for typed-input tasks. Ignore the small floating star/button overlay in a corner — it is not part of the test. If options have visible labels — letters (А/Б/В/Г/Д... or A/B/C/D...) OR numbers (1, 2, 3 or 1) 2) 3) or 1. 2. 3.) — include the visible label inside each option string exactly as shown, e.g. \"A. Київ\", \"Б) Київ\", \"1) 5\", \"2. 7\". If options have no visible labels, return the option texts only, in order. ")
            append("LABEL RULES: labels can be LETTERS or DIGITS. Read the actual label shown for each option; do not assume letters. If options are numbered (1, 2, 3...), the correct answer's letter MUST be the visible number (\"1\", \"2\", \"3\"...). Never confuse an option's numeric VALUE with its label: if option 2 says \"4\" (e.g. \"2) 4\" or \"2. 4\"), its label is \"2\" and its value/text is \"4\". If option values themselves are numbers (e.g. options \"11\", \"15\", \"17\" without visible labels), keep the exact option text and use order letters only for letter. Usually labels follow position (first = A/А/1, second = B/Б/2, third = C/В/3), but some tests print them out of order (e.g. options listed as \"в) ...\", \"д) ...\", \"а) ...\"). Always copy the label actually printed next to the option and use THAT label in letter — never renumber by position. If there are no labels at all, use А, Б, В, Г... for Ukrainian tests and A, B, C, D... for English tests. When options have no visible labels, text is still REQUIRED: always copy the chosen option's exact text, never return only a letter. ")
            append("STEP 2 — Solve in \"solution\" (2–6 short numbered steps, in Ukrainian if the test is Ukrainian; never guess). For math: show the actual calculation — common denominators, exponent rules (aᵐ·aⁿ=aᵐ⁺ⁿ, (aᵐ)ⁿ=aᵐⁿ, a⁻ⁿ=1/aⁿ, (a/b)⁻ⁿ=(b/a)ⁿ), simplification, solving the equation, checking the domain (denominator ≠ 0; reject extraneous roots), then substitute back and verify. Compare every option with your computed result. Checks: 5⁰=1; (−a) even power is positive; (x²−4)/(x−2)=0 has only ONE root x=−2; 0,00072=7,2·10⁻⁴; 45 600=4,56·10⁴. ")
            append("For Ukrainian language: apply the exact rule and check EVERY word in EVERY option. Apostrophe after б, п, в, м, ф, р before я, ю, є, ї (об'єм, подвір'я, в'ялий, бур'як, комп'ютер, черв'як, з'їсти, під'їхати, роз'яснення; NO apostrophe in бюджет, дебют, рюкзак, свято, Святослав, цвях, тьмяний, морквяний, духмяний, різдвяний, дзвякнути). Soft sign ь (більярд, сільський, близько, льон, сьогодні; NOT after ш: дивишся; NOT in шістсот, корінчик, балкончик). Doubled letters (Голландія, імміграція, Аллах, обличчя, стаття, життя, ніччю; NOT in новела, професор, піца, вето, маса, шосе, Одіссей). Watch straight-quote traps: осв\"ячений, рив\"єра, прем\"єра are wrong; check each word separately. ")
            append("For literature/history/other facts: identify the exact work/event and verify that similar options are not traps. ")
            append("STEP 3 — Final answer fields. In a multiple-choice test there is always at least one correct option: never return empty answers or \"none of the options is correct\" — choose the best supported option(s) according to the rules. If ONE option is correct: exactly one answers entry. If SEVERAL options are correct (multiple-select / \"кілька правильних відповідей\" / \"оберіть усі\"): a separate answers entry for EACH correct option, in option order; never pack several answers into one entry. In a math equation \"усі корені\"/\"all roots\" means solve fully and pick the ONE option that lists all roots (e.g. \"7; −7\"); do NOT return separate options \"7\" and \"−7\" as multi-select. ")
            append("text copies the correct option text EXACTLY as shown, including its visible label if the option shows one (e.g. \"2) 4\" or \"Б. Київ\"; for typed answers — the typed value). letter is the option label EXACTLY as shown: digits if options are numbered (\"1\", \"2\", \"3\"...), Cyrillic А, Б, В, Г, Д for Ukrainian letter labels (third option is \"В\", not Latin \"B\"), Latin A, B, C, D only for Latin labels; if there are no visible labels, use order letters. NEVER put the option value instead of its label in letter (if option \"2) 5\" is correct, letter is \"2\", text is \"2) 5\"; if options are unlabeled numbers \"5\", \"7\", \"9\" and 7 is correct, text is \"7\" and letter is the order letter). For typed answers letter is empty and input=true, with the box around the input field; several blanks = several entries. ")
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
            },
            requiresVision = withImage
        )
        return parseResult(raw)
    }

    private fun hasProviderKey(): Boolean =
        SettingsStore.ownProviderConfig() != null || SettingsStore.hasActivePremium()

    private class OwnKeyHttpException(
        val code: Int,
        val detail: String,
        val untilMs: Long = 0L,
        val retryAfterMs: Long = 0L
    ) : Exception("own key http $code")

    /** Parses Retry-After (seconds/date) or X-RateLimit-Reset (epoch s or ms). */
    internal fun retryAfterFromHeaders(headers: okhttp3.Headers, nowMs: Long): Long {
        for (name in listOf("X-RateLimit-Reset", "X-Rate-Limit-Reset")) {
            val raw = headers[name]?.trim()?.toDoubleOrNull() ?: continue
            if (raw <= 0) continue
            val resetMs = if (raw < 1e12) (raw * 1000.0).toLong() else raw.toLong()
            if (resetMs > nowMs) return (resetMs - nowMs).coerceAtMost(24 * 60 * 60 * 1000L)
        }
        val retryRaw = headers["Retry-After"]?.trim().orEmpty()
        if (retryRaw.isNotEmpty()) {
            val sec = retryRaw.toDoubleOrNull()
            if (sec != null && sec > 0) return (sec * 1000.0).toLong()
            try {
                val date = java.time.ZonedDateTime.parse(
                    retryRaw,
                    java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME
                )
                val delta = date.toInstant().toEpochMilli() - nowMs
                if (delta > 0) return delta.coerceAtMost(24 * 60 * 60 * 1000L)
            } catch (_: Exception) {
            }
        }
        return 0L
    }

    /** Residual provider body hints for a 429 (Gemini/OpenRouter/Groq include retry delay in text). */
    internal fun retryDelayFromBody(body: String): Long {
        val patterns = listOf(
            Regex("\"retryDelay\"\\s*:\\s*\"(\\d+(?:\\.\\d+)?)s\"", RegexOption.IGNORE_CASE),
            Regex("retry in (\\d+(?:\\.\\d+)?)s", RegexOption.IGNORE_CASE),
            Regex("\"retry_after\"\\s*:\\s*\"?(\\d+(?:\\.\\d+)?)\"?", RegexOption.IGNORE_CASE)
        )
        for (re in patterns) {
            val m = re.find(body) ?: continue
            val sec = m.groupValues[1].toDoubleOrNull() ?: continue
            if (sec > 0) return kotlin.math.round(sec * 1000.0).toLong()
        }
        // Groq style: "Please try again in 11m10.0319s." / "2m45.888s" / "1h2m3s".
        val dur = Regex(
            "(?:try again|retry) in\\s+(?:(\\d+)\\s*h)?\\s*(?:(\\d+)\\s*m(?:in)?)?\\s*(?:(\\d+(?:\\.\\d+)?)\\s*s)?",
            RegexOption.IGNORE_CASE
        ).find(body) ?: return 0L
        val h = dur.groupValues[1].toDoubleOrNull() ?: 0.0
        val m = dur.groupValues[2].toDoubleOrNull() ?: 0.0
        val s = dur.groupValues[3].toDoubleOrNull() ?: 0.0
        val sec = h * 3600.0 + m * 60.0 + s
        return if (sec > 0) kotlin.math.round(sec * 1000.0).toLong() else 0L
    }

    /** Pause length when a provider answers 429 without a reset header or body hint. */
    internal fun fallbackRateLimitPauseMs(
        code: Int,
        nowMs: Long,
        providerId: String,
        body: String = ""
    ): Long {
        if (code == 429) {
            val daily = Regex(
                "free[-_ ]models?[-_ ]per[-_ ]day|per[-_ ]day|daily|requests? per day|quota exceeded",
                RegexOption.IGNORE_CASE
            ).containsMatchIn(body)
            if (daily) {
                val next = OwnProviders.nextQuotaResetMs(providerId, nowMs)
                if (next != null) return (next - nowMs).coerceAtMost(24 * 60 * 60 * 1000L)
            }
            // Upstream temporary rate limits ("retry shortly") must not park the
            // model until the daily reset.
            return 60_000L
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
        bodyJson: String,
        budgetMs: Long = 110_000L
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
                // Ask for strict JSON: some free models otherwise write their
                // whole chain of thought into content and get truncated.
                if (!body.has("response_format")) {
                    body.put("response_format", JSONObject().put("type", "json_object"))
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
        val call = ownHttp.newCall(builder.build())
        try {
            // Cap the in-flight request by the remaining fallback budget so a
            // hanging provider cannot stretch one solve far past 90 seconds.
            call.timeout().timeout(budgetMs.coerceIn(1000L, 110_000L), TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
        }
        call.execute().use { response ->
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
                    nowMs + fallbackRateLimitPauseMs(response.code, nowMs, cfg.id, text)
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

    private fun candidateList(
        primary: OwnProviderConfig,
        requiresVision: Boolean = false
    ): List<OwnProviderConfig> {
        val out = ArrayList<OwnProviderConfig>()
        val seen = HashSet<String>()
        fun cleanKeys(keys: List<String>): List<String> =
            keys.map { it.trim() }.filter { it.isNotBlank() }
        // Models explicitly marked as text-only in the catalog can never see
        // a screenshot; using them in the silent fallback chain produces a
        // confident answer guessed from the prompt alone (usually option A).
        fun supportsVision(providerId: String, model: String): Boolean =
            !requiresVision || OwnProviders.modelVision(providerId, model) != false
        fun addOne(provider: OwnProviderPreset, model: String, baseUrl: String, key: String) {
            if (out.size >= 60 || model.isBlank() || key.isBlank()) return
            val url = baseUrl.trim().trimEnd('/')
            if (!url.startsWith("https://")) return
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
        data class Bucket(
            val provider: OwnProviderPreset,
            val model: String,
            val baseUrl: String,
            val keys: List<String>
        )
        val primaryPreset = OwnProviders.byId(primary.id)
        val primaryKeys = cleanKeys(SettingsStore.ownKeys(primary.id))
        // 1. Selected provider + selected model: every key first (preferred path).
        if (supportsVision(primary.id, primary.model)) {
            primaryKeys.forEach { key ->
                addOne(primaryPreset, primary.model, primary.baseUrl, key)
            }
        }
        // 2. Fallback models/providers are interleaved round-robin by key index
        //    so a model/project with many rate-limited keys cannot starve the
        //    fallback to other models/providers.
        val buckets = ArrayList<Bucket>()
        fun addBucket(provider: OwnProviderPreset, model: String, baseUrl: String) {
            if (model.isBlank()) return
            val keys = cleanKeys(SettingsStore.ownKeys(provider.id))
            if (keys.isNotEmpty()) buckets.add(Bucket(provider, model, baseUrl, keys))
        }
        if (!OwnProviders.isCustom(primary.id)) {
            primaryPreset.models.map { it.id }
                .filter { it != primary.model && supportsVision(primaryPreset.id, it) }
                .forEach { m ->
                    buckets.add(Bucket(primaryPreset, m, primaryPreset.baseUrl, primaryKeys))
                }
        }
        OwnProviders.presets.filter { it.id != OwnProviders.CUSTOM && it.id != primary.id }.forEach { p ->
            if (SettingsStore.ownKeys(p.id).isNotEmpty()) {
                if (supportsVision(p.id, p.model)) addBucket(p, p.model, p.baseUrl)
                p.models.map { it.id }
                    .filter { it != p.model && supportsVision(p.id, it) }
                    .forEach { m ->
                        addBucket(p, m, p.baseUrl)
                    }
            }
        }
        if (primary.id != OwnProviders.CUSTOM) {
            val cKeys = cleanKeys(SettingsStore.ownKeys(OwnProviders.CUSTOM))
            val cModel = SettingsStore.ownModel(OwnProviders.CUSTOM)
            val cBase = SettingsStore.ownBaseUrl(OwnProviders.CUSTOM)
            if (cKeys.isNotEmpty() && cModel.isNotBlank()) {
                buckets.add(Bucket(OwnProviders.byId(OwnProviders.CUSTOM), cModel, cBase, cKeys))
            }
        }
        val maxKeys = buckets.maxOfOrNull { it.keys.size } ?: 0
        for (ki in 0 until maxKeys) {
            for (b in buckets) {
                b.keys.getOrNull(ki)?.let { key ->
                    addOne(b.provider, b.model, b.baseUrl, key)
                }
            }
        }
        return out
    }

    private fun isCandidatePaused(c: OwnProviderConfig, now: Long): Boolean =
        SettingsStore.ownKeyPausedUntil(c.id, c.key) > now ||
            SettingsStore.ownModelPausedUntil(c.id, c.key, c.model) > now

    /**
     * Premium server-pool call (active promo entitlement only). The request
     * goes to the stats backend, which checks the install's entitlement and
     * calls the owner's provider pool itself; provider/key details never
     * reach the app. The response is a plain OpenAI-compatible completion.
     */
    private fun postPremium(bodyJson: String, budgetMs: Long = 90_000L): String {
        val base = BuildConfig.STATS_URL.trim().trimEnd('/')
        if (base.isBlank()) {
            throw AiException("Сервіс тимчасово недоступний. Спробуйте пізніше.")
        }
        val body = JSONObject(bodyJson)
        body.remove("model")
        val installId = SettingsStore.installId
        body.put("installId", installId)
        body.put("versionCode", BuildConfig.VERSION_CODE)
        body.put("versionName", BuildConfig.VERSION_NAME)
        val builder = Request.Builder()
            .url(base + "/api/premium/solve")
            .header("Content-Type", "application/json")
            .header("User-Agent", userAgent())
            .header("X-Solver-Install-Id", installId)
            .header("X-Solver-Version-Code", BuildConfig.VERSION_CODE.toString())
            .header("X-Solver-App-Version", BuildConfig.VERSION_NAME)
            .post(body.toString().toRequestBody(jsonMedia))
        val token = BuildConfig.STATS_TOKEN.trim()
        if (token.isNotBlank()) builder.header("X-Stats-Token", token)
        val call = ownHttp.newCall(builder.build())
        try {
            call.timeout().timeout(budgetMs.coerceIn(1000L, 110_000L), TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
        }
        call.execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val errObj = try {
                    if (text.trimStart().startsWith("{")) JSONObject(text).optJSONObject("error") else null
                } catch (_: Exception) {
                    null
                }
                val code = errObj?.optString("code", "").orEmpty()
                val serverMessage = errObj?.optString("message", "").orEmpty()
                when {
                    response.code == 403 && code == "premium_required" -> {
                        // Entitlement ended or was revoked server-side: stop routing here.
                        SettingsStore.premiumUntilMs = 0L
                        throw AiException(NO_ACCESS_MESSAGE)
                    }
                    response.code == 403 && serverMessage.isNotBlank() && serverMessage.length <= 240 -> {
                        // Admin gate block (ban/outdated/kill switch); server text is user-facing.
                        throw AiException(serverMessage)
                    }
                    response.code == 429 -> throw AiException("Забагато запитів. Спробуйте трохи пізніше.")
                    else -> throw AiException("Сервіс тимчасово недоступний. Спробуйте ще раз.")
                }
            }
            captureUsage(text)
            val content = extractContent(text)
            lastProviderCode = 75
            return content
        }
    }

    /**
     * Answers through the user's own providers (BYOK). If the selected
     * model/key fails or hits a limit, the request is silently passed to the
     * next key/model/provider that has a usable key. With an active premium
     * entitlement the server premium route is used when no own key is
     * configured or as the final silent fallback. Only when nothing can
     * answer does the user see a calm error.
     */
    private fun postChain(
        bodyJson: String,
        accept: (String) -> Boolean = { true },
        requiresVision: Boolean = false
    ): String {
        val primary = SettingsStore.ownProviderConfig()
        val premiumActive = SettingsStore.hasActivePremium()
        if (primary == null && !premiumActive) {
            throw AiException(
                "Додайте свій API-ключ: Налаштування → «Свій API-ключ». " +
                    "Gemini, Groq і OpenRouter мають безкоштовні моделі."
            )
        }
        var sawHttp = false
        var sawNetwork = false
        var ownIssue = ""
        val startedAt = System.currentTimeMillis()
        if (primary != null) {
            val candidates = candidateList(primary, requiresVision)
            if (candidates.isEmpty()) {
                ownIssue = if (requiresVision &&
                    OwnProviders.modelVision(primary.id, primary.model) == false
                ) {
                    "no_vision_model"
                } else {
                    "no_models"
                }
            } else {
                val now = System.currentTimeMillis()
                val available = candidates.filter { !isCandidatePaused(it, now) }
                if (available.isEmpty()) {
                    ownIssue = "all_paused"
                } else {
                    var attempts = 0
                    val deadline = now + 90_000L
                    for (cfg in available) {
                        if (attempts >= MAX_FALLBACK_ATTEMPTS) break
                        if (System.currentTimeMillis() > deadline) break
                        if (isCandidatePaused(cfg, System.currentTimeMillis())) continue
                        attempts++
                        try {
                            paceRequests(250)
                            val remainingMs = deadline - System.currentTimeMillis()
                            if (remainingMs <= 500L) break
                            val parsed = postOwn(cfg, bodyJson, remainingMs)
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
                }
            }
        }

        if (premiumActive) {
            var premiumError: String? = null
            try {
                paceRequests(250)
                val budget = (startedAt + 160_000L - System.currentTimeMillis()).coerceAtLeast(20_000L)
                val parsed = postPremium(bodyJson, budget)
                if (accept(parsed)) return parsed
                sawHttp = true
                premiumError = "Не вдалося отримати відповідь. Спробуйте ще раз."
            } catch (e: AiException) {
                sawHttp = true
                premiumError = e.message ?: "Сервіс тимчасово недоступний. Спробуйте ще раз."
            } catch (_: java.net.SocketTimeoutException) {
                sawNetwork = true
            } catch (_: Exception) {
                sawNetwork = true
            }
            if (primary == null) {
                if (premiumError != null) throw AiException(premiumError)
                if (sawNetwork && !sawHttp) {
                    throw AiException("Немає з'єднання із сервером. Перевірте інтернет і спробуйте ще раз.")
                }
                throw AiException("Сервіс тимчасово недоступний. Спробуйте ще раз.")
            }
        }

        if (ownIssue == "no_vision_model") {
            throw AiException(
                "Обрана модель не читає скріншоти. Виберіть у Налаштуваннях модель із позначкою vision " +
                    "(Gemini, Groq Qwen або іншу) і спробуйте ще раз."
            )
        }
        if (ownIssue == "no_models") {
            throw AiException("Не вдалося отримати відповідь: немає доступних моделей. Перевірте ключі в Налаштуваннях.")
        }
        if (ownIssue == "all_paused") {
            throw AiException("Усі доступні моделі тимчасово на паузі через ліміт. Спробуйте пізніше або додайте інший ключ.")
        }
        if (!sawHttp && sawNetwork) {
            throw AiException("Немає з'єднання з провайдером. Перевірте інтернет і спробуйте ще раз.")
        }
        throw AiException(
            "Не вдалося отримати відповідь: усі доступні моделі зараз недоступні. " +
                "Перевірте ключі в Налаштуваннях або спробуйте пізніше."
        )
    }

    private fun contentToString(value: Any?): String = when (value) {
        null -> ""
        is String -> value
        is JSONArray -> (0 until value.length()).map { contentToString(value.opt(it)) }
            .filter { it.isNotBlank() }.joinToString("\n")
        is JSONObject -> value.optString("text", "").ifBlank { value.optString("content", "") }
        else -> value.toString()
    }

    internal fun extractContent(responseJson: String): String {
        val root = JSONObject(responseJson)
        val choices = root.optJSONArray("choices")
        val choice = choices?.optJSONObject(0)
        val message = choice?.optJSONObject("message")
        val finishReason = choice?.optString("finish_reason", "").orEmpty()
        val content = contentToString(message?.opt("content")).trim()
        val reasoning = listOf(
            contentToString(message?.opt("reasoning_content")),
            contentToString(message?.opt("reasoning")),
            contentToString(choice?.opt("text"))
        ).map { it.trim() }.filter { it.isNotBlank() }
        if (content.isBlank() && reasoning.isEmpty()) {
            throw AiException("Сервіс повернув порожню відповідь. Натисніть ще раз.")
        }
        // Reasoning cut off by max_tokens is an unreliable draft; let the
        // fallback chain try the next key/model instead of trusting it.
        val usableReasoning = if (finishReason == "length" && content.isBlank()) emptyList() else reasoning
        // Prefer the first field that actually contains a parseable JSON object
        // (content normally, then Groq/OpenRouter `reasoning` fields). A short
        // preamble without JSON must not hide the answer in reasoning.
        val ordered = (if (content.isNotBlank()) listOf(content) else emptyList()) + usableReasoning
        for (variant in ordered) {
            if (variant.contains('{') && variant.contains('}') &&
                jsonObjectCandidates(variant).isNotEmpty()
            ) {
                return variant
            }
        }
        if (content.isNotBlank()) return content
        return usableReasoning.firstOrNull()
            ?: throw AiException("Сервіс повернув порожню відповідь. Натисніть ще раз.")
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
        if (!hasProviderKey()) throw AiException(NO_ACCESS_MESSAGE)
        val langName = if (languageCode == "en") "English" else "Ukrainian"

        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 84, out)
        val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)

        val system = "You are a fast quiz solver. Look at the screenshot " +
            "(ignore any floating star/button overlay in a corner) and output ONLY compact JSON, no markdown: " +
            "{\"q\":\"core expression of the question\",\"letter\":\"Б\",\"text\":\"...\",\"confidence\":0.95}. " +
            "q is a short transcription of the core question/expression only. " +
            "letter is the correct visible option label (А/Б/В/Г for Cyrillic labels, A/B/C/D for Latin labels, " +
            "the visible number \"1\"/\"2\"/\"3\" when options are numbered; order letters if there are no visible labels — " +
            "never put the option value instead of its label), " +
            "text is the exact correct answer text and is ALWAYS required — " +
            "copy the chosen option even when options have no visible labels. The test is in $langName."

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
            },
            requiresVision = true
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
        mode: AssistMode = AssistMode.FAST,
        searchContext: String? = null
    ): VideoResult {
        if (!hasProviderKey()) throw AiException(NO_ACCESS_MESSAGE)
        val langName = if (languageCode == "en") "English" else "Ukrainian"
        val system = "You are an expert Ukrainian school tutor and precise quiz solver. The user gives you a quiz question as text. " +
            "Output ONLY one valid JSON object, no markdown, with \"solution\" FIRST: " +
            "{\"solution\":\"step-by-step solution\",\"letter\":\"Б\",\"text\":\"...\",\"explanation\":\"one short sentence in $langName\",\"confidence\":0.95}. " +
            "Write 2–6 short numbered steps in solution before answering. For math, show the actual calculation (common denominator, exponent rules, simplification, equation, domain check) and verify by substitution; " +
            "examples: 5⁰=1, a⁻ⁿ=1/aⁿ, (x²−4)/(x−2)=0 has only ONE root x=−2, 0,00072=7,2·10⁻⁴. " +
            "For Ukrainian language, apply the exact spelling rule and check every word: apostrophe after б, п, в, м, ф, р before я, ю, є, ї (об'єм, подвір'я, в'ялий, бур'як, комп'ютер, черв'як; NO apostrophe in бюджет, дебют, рюкзак, свято, Святослав, цвях, тьмяний, морквяний, духмяний, різдвяний, дзвякнути); soft sign ь (більярд, сільський, близько; NOT after ш: дивишся; NOT in шістсот, корінчик, балкончик); doubled letters (Голландія, імміграція, Аллах, обличчя, стаття, життя; NOT in новела, професор, піца, вето, маса, шосе, Одіссей). " +
            "For facts/literature identify the exact work and watch for trap options. " +
            "In a multiple-choice test there is always at least one correct option: never answer that none is correct (still choose the best supported option(s)). " +
            "letter is the correct option label as shown: Ukrainian labels А/Б/В/Г/Д are Cyrillic; Latin A/B/C/D only for Latin labels; if options are numbered (1) 2) 3)...), letter is that visible number; if options have no visible labels, use order letters (A/B/C... or А/Б/В...). NEVER confuse an option VALUE with its label: if option 2 says 4 (e.g. \"2) 4\" or \"2. 4\"), letter is \"2\" and text is the exact option text; if options are bare numbers (\"5\", \"7\", \"9\") with no labels, text is the exact value and letter is the order letter. This also applies when options are plain lines without prefixes, e.g. options \"9\\n11\\n15\\n21\": if 11 is correct, letter is \"Б\" (second option), NEVER \"11\"; text is \"11\". " +
            "If SEVERAL options are correct (only when the task says choose several answers, \"кілька правильних відповідей\", \"оберіть усі\", \"select all\"), list ALL their labels in letter separated by commas (\"А, В\") and ALL texts in text separated by \" • \". For a math equation \"усі корені\"/\"all roots\", pick the ONE option listing all roots (e.g. \"7; −7\"), not separate options. " +
            "If the task is MATCHING (connect left items 1, 2, 3... with right options), letter lists every pair like \"1-В, 2-А, 3-Б\" and text lists the pairs like \"1-В. Листя • 2-А. Море\". " +
            "For typed/fill-in answers letter is empty and text is what to type (several blanks joined by \" • \"). " +
            "For any other task type, do your best and give the most plausible answer instead of refusing. " +
            "The question is in $langName."
        val messages = JSONArray()
        messages.put(JSONObject().put("role", "system").put("content", system))
        val userContent = if (searchContext.isNullOrBlank()) {
            question
        } else {
            question + "\n\n" + searchContext
        }
        messages.put(
            JSONObject().put("role", "user").put("content", userContent)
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

        parseTextQuestionResult(raw, question)?.let { return it }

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
            val retry = parseTextQuestionResult(postChain(body.toString()), question)
            if (retry != null) return retry
        } catch (_: Exception) {
        }
        throw AiException("Не вдалося розібрати відповідь. Спробуйте ще раз.")
    }

    private val PREP_CYR_TO_LATIN = mapOf(
        'А' to 'A', 'В' to 'B', 'С' to 'C', 'Е' to 'E', 'Н' to 'H',
        'І' to 'I', 'К' to 'K', 'М' to 'M', 'О' to 'O', 'Р' to 'P',
        'Т' to 'T', 'Х' to 'X', 'У' to 'Y'
    )

    /** Finds visible option labels written in the question text ("A) ...", "1. ..."). */
    internal fun extractQuestionOptionInfo(question: String): OptionLabelInfo? {
        val re = Regex(
            "(?:^|[\\n\\r]|[:;,|]\\s*|[ \\t]+)(?:\\(([A-Za-zА-Яа-яІЇЄҐ]|[0-9]{1,2})\\)|([A-Za-zА-Яа-яІЇЄҐ]|[0-9]{1,2})\\s*[\\)\\.:])\\s+\\S"
        )
        val letters = mutableListOf<String>()
        val numbers = mutableListOf<String>()
        for (m in re.findAll(question)) {
            val label = m.groupValues[1].ifBlank { m.groupValues[2] }
            if (label.isBlank()) continue
            if (label[0].isDigit()) numbers.add(label) else letters.add(label)
        }
        fun bestInfo(raw: List<String>): OptionLabelInfo? {
            if (raw.size < 2) return null
            var best: OptionLabelInfo? = null
            for (s in raw.indices) {
                for (e in (s + 2)..raw.size) {
                    val slice = raw.subList(s, e)
                    val synthetic = slice.map { "$it) option" }
                    val info = OptionResolver.inferOptionLabels(synthetic)
                    if (info.style != "none" && info.labels.size >= 2 &&
                        (best == null || info.labels.size > best.labels.size)
                    ) {
                        best = info
                    }
                }
            }
            return best
        }
        val bestLetters = bestInfo(letters)
        val bestNumbers = bestInfo(numbers)
        return when {
            bestLetters != null && bestNumbers != null ->
                if (bestLetters.labels.size >= bestNumbers.labels.size) bestLetters else bestNumbers
            bestLetters != null -> bestLetters
            else -> bestNumbers
        }
    }

    private fun normalizePrepLetter(raw: String, info: OptionLabelInfo): String {
        val tokens = raw.split(Regex("[,;\\s]+")).map { it.trim() }.filter { it.isNotBlank() }
        if (tokens.isEmpty()) return raw
        val out = mutableListOf<String>()
        for (tok in tokens) {
            val clean = tok.trim('(', ')', '.', ',', ':', '"', '\'')
            if (clean.isEmpty() || clean.contains('-') || clean.contains('–') || clean.contains('—')) {
                out.add(tok)
                continue
            }
            val upper = clean.uppercase()
            var idx = -1
            if (upper.all { it.isDigit() }) {
                val exact = info.labels.indexOfFirst { it == upper }
                if (exact >= 0) {
                    idx = exact
                } else {
                    val n = upper.toIntOrNull()
                    if (n != null && n in 1..info.labels.size) idx = n - 1
                }
            } else if (upper.length == 1) {
                val ch = upper[0]
                when (info.style) {
                    "latin" -> {
                        val li = OptionResolver.LATIN.indexOf(ch.toString())
                        if (li >= 0) {
                            idx = li
                        } else {
                            val ci = OptionResolver.CYRILLIC.indexOf(ch.toString())
                            if (ci >= 0 && ci < info.labels.size) {
                                idx = ci
                            } else {
                                val mapped = PREP_CYR_TO_LATIN[ch]
                                if (mapped != null) idx = OptionResolver.LATIN.indexOf(mapped.toString())
                            }
                        }
                    }
                    "cyrillic" -> {
                        val li = OptionResolver.LATIN.indexOf(ch.toString())
                        if (li >= 0) {
                            idx = li
                        } else {
                            var ci = OptionResolver.CYRILLIC.indexOf(ch.toString())
                            if (ci < 0 && ch == 'Ґ') ci = 4
                            idx = ci
                        }
                    }
                    else -> { // numeric labels
                        val li = OptionResolver.LATIN.indexOf(ch.toString())
                        if (li >= 0) {
                            idx = li
                        } else {
                            val ci = OptionResolver.CYRILLIC.indexOf(ch.toString())
                            if (ci >= 0) {
                                idx = ci
                            } else {
                                val mapped = PREP_CYR_TO_LATIN[ch]
                                if (mapped != null) idx = OptionResolver.LATIN.indexOf(mapped.toString())
                            }
                        }
                    }
                }
            }
            if (idx in info.labels.indices) out.add(info.labels[idx]) else out.add(tok)
        }
        return out.distinct().joinToString(", ")
    }

    /**
     * Parses the text-mode ("Перевір себе") answer. Choice letters returned in
     * the wrong alphabet/script are mapped onto the option labels written in
     * the question (Latin/Ukrainian/numeric), and a model-hallucinated choice
     * letter for a typed open question is dropped.
     */
    private fun extractLineOptionTexts(question: String, info: OptionLabelInfo): List<String>? {
        val byLabel = mutableMapOf<String, String>()
        val lineRe = Regex("(?m)^\\s*\\(?([A-Za-zА-Яа-яІЇЄҐ0-9]{1,2})[\\)\\.:]\\s+(.+)$")
        for (m in lineRe.findAll(question)) {
            val label = m.groupValues[1].uppercase()
            val text = m.groupValues[2].trim()
            if (text.isNotBlank() && !byLabel.containsKey(label)) byLabel[label] = text
        }
        val aligned = info.labels.map { byLabel[it.uppercase()] ?: return null }
        return aligned
    }

    internal fun parseTextQuestionResult(rawText: String, question: String): VideoResult? {
        val labelInfo = extractQuestionOptionInfo(question)
        val hasChoiceLabels = labelInfo != null
        val oo = jsonObjectCandidates(rawText).firstOrNull {
            val t = it.optString("text", "").trim()
            t.isNotBlank() || it.optString("letter", "").isNotBlank() ||
                (it.optJSONArray("letters")?.length() ?: 0) > 0
        } ?: return null
        var tt = oo.optString("text", "").trim()
        if (tt.equals("null", true)) tt = ""
        val lettersField = oo.optString("letter", "").trim()
        val lettersArray = oo.optJSONArray("letters")?.let { arr ->
            (0 until arr.length()).joinToString(", ") { arr.optString(it, "").trim() }
                .trim(',', ' ')
        }.orEmpty()
        var letter = lettersField.ifBlank { lettersArray }
        if (labelInfo != null) {
            if (letter.isNotBlank()) letter = normalizePrepLetter(letter, labelInfo)
            val selectedLabels = letter.split(Regex("[,;\\s]+")).map { it.trim() }.filter { it.isNotBlank() }
            if (selectedLabels.size > 1) {
                val optionTexts = extractLineOptionTexts(question, labelInfo)
                if (optionTexts != null) {
                    val selectedIdx = selectedLabels.mapNotNull { lbl ->
                        labelInfo.labels.indexOfFirst { it.equals(lbl, ignoreCase = true) }.takeIf { it >= 0 }
                    }
                    if (selectedIdx.size == selectedLabels.size) {
                        val collapsed = OptionResolver.collapseAllRootsChoice(selectedIdx, optionTexts, question)
                        if (collapsed.size == 1 && collapsed[0] != selectedIdx[0]) {
                            letter = labelInfo.labels[collapsed[0]]
                            tt = optionTexts[collapsed[0]]
                        }
                    }
                }
            }
        } else if (letter.isNotBlank()) {
            // Bare unlabeled options written as plain lines/tokens in the
            // question (e.g. "9\n11\n15\n21"): keep a single order letter when
            // the answer text really is one of those options; otherwise drop
            // a hallucinated letter on a typed/open question.
            val textIsOptionToken = tt.isNotBlank() && !letter.equals(tt, true) &&
                (letter.length == 1 || letter.all { it.isDigit() }) &&
                Regex("(?:^|[\\s\\n\\r,;])" + Regex.escape(tt) + "(?:$|[\\s\\n\\r,;])")
                    .containsMatchIn(question)
            if (!textIsOptionToken) letter = ""
        }
        if (tt.isBlank() && letter.isBlank()) return null
        return VideoResult(
            letter = letter.take(48),
            text = tt,
            confidence = oo.optDouble("confidence", 0.0),
            question = question,
            explanation = oo.optString("explanation", "").trim()
        )
    }

    private data class RawAnswer(
        val text: String,
        val letter: String,
        val box: BoxNorm?,
        val isInput: Boolean,
        val indexes: List<Int>
    )

    fun parseResult(raw: String): AnalysisResult {
        val candidates = jsonObjectCandidates(raw)
        if (candidates.isEmpty()) {
            // Some custom/fallback models answer with plain text instead of
            // JSON. Accept a short plain answer instead of failing the solve.
            val plain = raw.trim().trim('`', '"', '\'')
            if (plain.isNotBlank() && plain.length <= 200 && !plain.startsWith("{") &&
                !plain.equals("null", true) && !plain.startsWith("data:")
            ) {
                val single = plain.replace(Regex("\\s+"), " ")
                val letterOnly = if (single.length == 1 && single[0].isLetter()) single else ""
                return AnalysisResult(
                    question = "",
                    answers = listOf(
                        CorrectAnswer(
                            text = if (letterOnly.isNotEmpty()) "" else single,
                            box = null,
                            isInput = false,
                            letter = letterOnly
                        )
                    ),
                    explanation = "",
                    confidence = 0.4
                )
            }
            throw AiException("Не вдалося розібрати відповідь. Натисніть кружок ще раз.")
        }

        fun answerScore(o: JSONObject): Int {
            var score = 0
            if (o.has("answers")) score += 6
            if (o.has("options")) score += 5
            if (o.has("question") || o.has("q")) score += 3
            if (o.has("indexes") || o.has("index") || o.has("answer_index") ||
                o.has("correct_index") || o.has("option_index")
            ) score += 3
            if (o.has("letter") || o.has("letters")) score += 2
            if (o.has("text") || o.has("correct_answer") || o.has("answer") || o.has("answer_text")) score += 1
            return score
        }

        // Prefer the candidate that carries the answer schema; this also
        // skips stray JSON-looking text around the real answer.
        var obj: JSONObject = candidates[0]
        var bestScore = answerScore(obj)
        for (i in 1 until candidates.size) {
            val sc = answerScore(candidates[i])
            if (sc >= bestScore) {
                bestScore = sc
                obj = candidates[i]
            }
        }

        fun numOf(v: Any?): Double? = when (v) {
            null, JSONObject.NULL -> null
            is Number -> v.toDouble()
            is String -> v.trim().replace(',', '.').removeSuffix("%").toDoubleOrNull()
            else -> null
        }

        fun boxFromNumbers(
            x: Double, y: Double, w: Double, h: Double
        ): BoxNorm? {
            if (!x.isFinite() || !y.isFinite() || !w.isFinite() || !h.isFinite()) return null
            if (w <= 0 || h <= 0) return null
            return BoxNorm(
                x = kotlin.math.round(x).toInt(),
                y = kotlin.math.round(y).toInt(),
                w = kotlin.math.round(w).toInt(),
                h = kotlin.math.round(h).toInt()
            ).clamped()
        }

        // Accepts the requested {x,y,w,h} object as well as common vision-model
        // variants: [x1,y1,x2,y2] corners, [x,y,w,h] arrays, {x1,y1,x2,y2},
        // {left,top,right,bottom} and nested box/bbox fields.
        fun parseBoxValue(v: Any?): BoxNorm? {
            if (v == null || v == JSONObject.NULL) return null
            if (v is JSONArray) {
                if (v.length() < 4) return null
                val a = (0 until 4).map { numOf(v.opt(it)) ?: return null }
                val x0 = a[0]; val y0 = a[1]; val x1 = a[2]; val y1 = a[3]
                val cornersValid = x1 > x0 && y1 > y0
                if (cornersValid) {
                    val cw = x1 - x0
                    val ch = y1 - y0
                    val xywhPlausible = x0 + x1 <= 1050 && y0 + y1 <= 1050
                    // Very thin "corner height" is usually an [x,y,w,h] array.
                    val looksLikeXywh = ch < 25 && xywhPlausible && y1 >= 40
                    if (!looksLikeXywh && cw >= 8 && ch >= 8) {
                        return boxFromNumbers(x0, y0, cw, ch)
                    }
                }
                val xywhPlausible = x0 + x1 <= 1050 && y0 + y1 <= 1050
                if (xywhPlausible) return boxFromNumbers(x0, y0, x1, y1)
                if (cornersValid && x1 - x0 >= 8 && y1 - y0 >= 8) {
                    return boxFromNumbers(x0, y0, x1 - x0, y1 - y0)
                }
                return null
            }
            if (v is JSONObject) {
                for (key in listOf("box", "bbox", "rect", "rectangle")) {
                    val nested = parseBoxValue(v.opt(key))
                    if (nested != null) return nested
                }
                val x1 = numOf(v.opt("x1") ?: v.opt("left"))
                val y1 = numOf(v.opt("y1") ?: v.opt("top"))
                val x2 = numOf(v.opt("x2") ?: v.opt("right") ?: v.opt("xmax"))
                val y2 = numOf(v.opt("y2") ?: v.opt("bottom") ?: v.opt("ymax"))
                if (x1 != null && y1 != null && x2 != null && y2 != null && x2 > x1 && y2 > y1) {
                    return boxFromNumbers(x1, y1, x2 - x1, y2 - y1)
                }
                val x = numOf(v.opt("x") ?: v.opt("left") ?: v.opt("xmin"))
                val y = numOf(v.opt("y") ?: v.opt("top") ?: v.opt("ymin"))
                val w = numOf(v.opt("w") ?: v.opt("width") ?: v.opt("dx"))
                val h = numOf(v.opt("h") ?: v.opt("height") ?: v.opt("dy"))
                if (x != null && y != null && w != null && h != null) {
                    return boxFromNumbers(x, y, w, h)
                }
            }
            return null
        }

        fun boxOf(item: JSONObject): BoxNorm? {
            for (key in listOf("box", "bbox", "rect", "rectangle")) {
                val b = parseBoxValue(item.opt(key))
                if (b != null) return b
            }
            val xVal = item.opt("x")
            if (xVal is JSONArray) return parseBoxValue(xVal)
            if (item.has("x") && item.has("y")) {
                val direct = parseBoxValue(item)
                if (direct != null) return direct
                val x = numOf(item.opt("x"))
                val y = numOf(item.opt("y"))
                if (x != null && y != null) {
                    return boxFromNumbers(x, y, 200.0, 60.0)
                }
            }
            return null
        }

        fun rawTextOf(v: Any?): String = when (v) {
            null, JSONObject.NULL -> ""
            is String -> v.trim()
            is Number, is Boolean -> v.toString()
            is JSONArray -> (0 until v.length()).map { rawTextOf(v.opt(it)) }
                .filter { it.isNotBlank() }.joinToString(" • ")
            is JSONObject -> {
                var found = ""
                for (k in listOf("text", "answer", "correct_answer", "answer_text", "value")) {
                    val s = rawTextOf(v.opt(k))
                    if (s.isNotBlank() && !s.equals("null", true)) {
                        found = s
                        break
                    }
                }
                found
            }
            else -> v.toString().trim()
        }

        fun firstText(vararg values: Any?): String {
            for (v in values) {
                val s = rawTextOf(v)
                if (s.isNotBlank() && !s.equals("null", true)) return s
            }
            return ""
        }

        fun lettersOf(item: JSONObject): String {
            val out = mutableListOf<String>()
            fun addValue(v: Any?) {
                when (v) {
                    null, JSONObject.NULL -> {}
                    is JSONArray -> for (i in 0 until v.length()) addValue(v.opt(i))
                    is JSONObject -> addValue(v.opt("letter") ?: v.opt("label"))
                    is String -> {
                        val t = v.trim()
                        if (t.isNotBlank() && !t.equals("null", true)) out.add(t)
                    }
                    is Number -> out.add(v.toString())
                    else -> {}
                }
            }
            addValue(item.opt("letters"))
            if (out.isEmpty()) addValue(item.opt("letter"))
            return out.distinct().joinToString(", ")
        }

        fun parseIndexValue(v: Any?): List<Int> {
            val out = mutableListOf<Int>()
            fun addOne(x: Any?) {
                when (x) {
                    null, JSONObject.NULL -> {}
                    is Number -> {
                        val i = x.toInt()
                        if (i >= 0) out.add(i)
                    }
                    is String -> {
                        val t = x.trim()
                        if (t.matches(Regex("\\d+"))) {
                            out.add(t.toInt())
                        } else if (t.matches(Regex("\\d+(?:\\s*[,;]\\s*\\d+)+"))) {
                            t.split(Regex("[,;]")).forEach { p ->
                                p.trim().toIntOrNull()?.let { if (it >= 0) out.add(it) }
                            }
                        }
                    }
                    is JSONArray -> for (i in 0 until x.length()) addOne(x.opt(i))
                    else -> {}
                }
            }
            addOne(v)
            return out
        }

        fun indexesOf(item: JSONObject): List<Int> {
            for (key in listOf(
                "indexes", "index", "answer_index", "correct_index",
                "option_index", "correctIndex", "optionIndex"
            )) {
                val parsed = parseIndexValue(item.opt(key))
                if (parsed.isNotEmpty()) return parsed
            }
            return emptyList()
        }

        fun textOfItem(item: JSONObject): String = firstText(
            item.opt("text"), item.opt("answer"), item.opt("answer_text"),
            item.opt("correct_answer"), item.opt("correct_answers"), item.opt("value")
        )

        fun rawAnswerFromObject(item: JSONObject): RawAnswer? {
            val text = textOfItem(item)
            val letter = lettersOf(item)
            val indexes = indexesOf(item)
            val isInput = item.optBoolean("input", false) || item.optBoolean("is_input", false)
            if (text.isBlank() && letter.isBlank() && indexes.isEmpty()) return null
            return RawAnswer(
                text = text,
                letter = letter,
                box = boxOf(item),
                isInput = isInput,
                indexes = indexes
            )
        }

        val rawAnswers = mutableListOf<RawAnswer>()
        when (val arrVal = obj.opt("answers")) {
            is JSONArray -> {
                for (i in 0 until arrVal.length()) {
                    val item = arrVal.opt(i)
                    if (item is JSONObject) {
                        rawAnswerFromObject(item)?.let { rawAnswers.add(it) }
                    } else {
                        val single = rawTextOf(item)
                        if (single.isNotBlank() && !single.equals("null", true)) {
                            rawAnswers.add(RawAnswer(single, "", null, false, emptyList()))
                        }
                    }
                }
            }
            is JSONObject -> rawAnswerFromObject(arrVal)?.let { rawAnswers.add(it) }
            else -> {}
        }

        if (rawAnswers.isEmpty()) {
            val nested = obj.optJSONObject("answer")
            val text = firstText(
                nested?.opt("text"), nested?.opt("answer"), nested?.opt("correct_answer"),
                obj.opt("text"), obj.opt("answer_text"), obj.opt("correct_answer"),
                obj.opt("correct_answers"),
                if (obj.opt("answer") !is JSONObject) obj.opt("answer") else null
            )
            val letter = if (nested != null) {
                lettersOf(nested).ifBlank { lettersOf(obj) }
            } else lettersOf(obj)
            val indexes = if (nested != null) {
                indexesOf(nested).ifEmpty { indexesOf(obj) }
            } else indexesOf(obj)
            val isInput = (nested?.optBoolean("input", false) ?: false) || obj.optBoolean("input", false)
            val box = nested?.let { boxOf(it) } ?: boxOf(obj)
            if (text.isNotBlank() || letter.isNotBlank() || indexes.isNotEmpty()) {
                rawAnswers.add(RawAnswer(text, letter, box, isInput, indexes))
            }
        }

        // Drop near-duplicate boxes (same spot reported twice).
        val dedupedRaw = mutableListOf<RawAnswer>()
        for (a in rawAnswers) {
            val b = a.box
            val duplicateBox = b != null && dedupedRaw.any { existing ->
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
            val exactDuplicate = a.box == null && dedupedRaw.any { existing ->
                existing.box == null && existing.text == a.text &&
                    existing.letter == a.letter && existing.indexes == a.indexes &&
                    existing.isInput == a.isInput
            }
            if (!duplicateBox && !exactDuplicate) dedupedRaw.add(a)
        }

        val allOptions = mutableListOf<String>()
        fun optionTextOf(v: Any?): String = when (v) {
            null, JSONObject.NULL -> ""
            is String -> v.trim()
            is JSONObject -> firstText(
                v.opt("text"), v.opt("label"), v.opt("answer"), v.opt("value")
            )
            is JSONArray -> (0 until v.length()).map { optionTextOf(v.opt(it)) }
                .filter { it.isNotBlank() }.joinToString(" ")
            else -> v.toString().trim()
        }
        val optArr = obj.optJSONArray("options")
        if (optArr != null) {
            for (i in 0 until minOf(optArr.length(), 40)) {
                val t = optionTextOf(optArr.opt(i)).take(300)
                if (t.isNotBlank()) allOptions.add(t)
            }
        }

        // Structural normalization before anything reaches the UI:
        // 1) a single entry that packed several answers into its text or letter
        //    is split into one entry per matched option (multi-select/matching);
        // 2) multi indexes[index, ...] are expanded into separate answers;
        // 3) labels are derived from the option styles actually shown on the
        //    page (letters Latin/Ukrainian, digits 1..N, or order letters when
        //    there are no visible labels);
        // 4) text matching strips visible labels, so "2. Львів" matches both
        //    "Львів" and "2. Львів" (also for short options like "1. 5").
        val labelInfo = OptionResolver.inferOptionLabels(allOptions)
        val answerLetters = dedupedRaw.joinToString(" ") { it.letter }
        val questionText = obj.optString("question", obj.optString("q", ""))
        val qCyr = questionText.count { it in '\u0400'..'\u04FF' }
        val qLat = questionText.count { (it in 'A'..'Z') || (it in 'a'..'z') }
        val cyrillicContext = when {
            labelInfo.style == "cyrillic" -> true
            labelInfo.style == "latin" || labelInfo.style == "numeric" -> false
            answerLetters.any { it in '\u0400'..'\u04FF' } -> true
            qCyr > 0 -> qCyr >= qLat
            else -> allOptions.any { it.any { c -> c in '\u0400'..'\u04FF' } }
        }

        var expanded: List<RawAnswer> = dedupedRaw

        // Split one packed multi-answer ("Київ • Львів", "1-А • 2-Б").
        if (expanded.size == 1 && allOptions.size >= 2) {
            val only = expanded[0]
            if (!only.isInput && only.text.isNotBlank()) {
                val parts = only.text.split(Regex("\\s*(?:•|;|\\n)\\s*"))
                    .map { it.trim() }.filter { it.isNotBlank() }
                if (parts.size >= 2) {
                    val matched = parts.map { part ->
                        OptionResolver.matchOptionIndexes(part, allOptions).firstOrNull() ?: -1
                    }
                    if (matched.all { it >= 0 } && matched.distinct().size == matched.size) {
                        val pairRe = Regex("^(\\d+)\\s*[-–—]\\s*.+$")
                        val allPairParts = parts.all { pairRe.matches(it) }
                        if (allPairParts) {
                            // Matching task packed into one answer: keep each
                            // "1-В. Одеса" pair text and its left-right label
                            // while still resolving/highlighting the right option.
                            val letterTokens = only.letter
                                .split(Regex("[,;]+|\\s+(?=\\d)"))
                                .map { it.trim() }.filter { it.isNotBlank() }
                            expanded = parts.mapIndexed { i, part ->
                                val idx = matched[i]
                                val left = Regex("^(\\d+)").find(part)?.groupValues?.get(1)
                                    ?: (i + 1).toString()
                                val visible = OptionResolver.labelForIndex(idx, labelInfo, cyrillicContext)
                                val modelPair = letterTokens.getOrNull(i)
                                val pairLabel = if (letterTokens.size == parts.size && modelPair != null &&
                                    Regex("^\\d+\\s*[-–—]\\s*").containsMatchIn(modelPair)
                                ) modelPair else "$left-$visible"
                                RawAnswer(part, pairLabel, only.box, false, emptyList())
                            }
                        } else {
                            expanded = matched.map { idx ->
                                RawAnswer("", "", only.box, false, listOf(idx))
                            }
                        }
                    }
                }
            }
        }

        // Split one packed letter answer ("A, C" / "1, 3").
        if (expanded.size == 1 && allOptions.size >= 2) {
            val only = expanded[0]
            if (!only.isInput && only.text.isBlank() && only.indexes.isEmpty() && only.letter.isNotBlank()) {
                val tokens = only.letter.split(Regex("[,;\\s]+")).map { it.trim() }.filter { it.isNotBlank() }
                if (tokens.size >= 2) {
                    expanded = tokens.map { tok -> RawAnswer("", tok, only.box, false, emptyList()) }
                }
            }
        }

        // Expand multiple 0-based indexes into separate answers.
        if (expanded.size == 1) {
            val only = expanded[0]
            if (!only.isInput && only.indexes.size > 1 && only.text.isBlank() && only.letter.isBlank()) {
                expanded = only.indexes.filter { it in allOptions.indices }.distinct().map { idx ->
                    RawAnswer("", "", only.box, false, listOf(idx))
                }
            }
        }

        val finalAnswers = mutableListOf<CorrectAnswer>()
        for (ans in expanded) {
            if (ans.isInput) {
                if (ans.text.isNotBlank()) {
                    finalAnswers.add(CorrectAnswer(text = ans.text, box = ans.box, isInput = true, letter = ""))
                }
                continue
            }
            if (ans.text.isBlank() && ans.letter.isBlank() && ans.indexes.isNotEmpty()) {
                val idx = ans.indexes.firstOrNull { it in allOptions.indices }
                if (idx != null) {
                    val label = OptionResolver.labelForIndex(idx, labelInfo, cyrillicContext)
                    finalAnswers.add(
                        CorrectAnswer(
                            text = allOptions[idx],
                            box = ans.box,
                            isInput = false,
                            letter = label.take(16)
                        )
                    )
                } else {
                    val idxRaw = ans.indexes.first()
                    val label = OptionResolver.labelForIndex(idxRaw, labelInfo, cyrillicContext)
                    finalAnswers.add(
                        CorrectAnswer(text = "", box = ans.box, isInput = false, letter = label.take(16))
                    )
                }
                continue
            }
            val (idx, label) = OptionResolver.resolveAnswer(
                text = ans.text,
                rawLetter = ans.letter,
                options = allOptions,
                info = labelInfo,
                cyrillicContext = cyrillicContext
            )
            if (idx >= 0) {
                val isPairLetter = Regex("^\\d+\\s*[-–—]\\s*.+$").matches(ans.letter.trim())
                val isPairText = Regex("^\\s*\\d+\\s*[-–—]\\s*").containsMatchIn(ans.text.trim())
                val textOut = if (isPairLetter || isPairText) {
                    if (ans.text.isNotBlank()) ans.text else allOptions[idx]
                } else {
                    allOptions[idx]
                }
                finalAnswers.add(
                    CorrectAnswer(
                        text = textOut,
                        box = ans.box,
                        isInput = false,
                        letter = label.take(16),
                        // The model sent only an order letter; the option text
                        // was filled from its position, so verify it carefully.
                        textInferred = ans.text.isBlank() && !labelInfo.hasVisibleLabels
                    )
                )
            } else if (ans.indexes.isNotEmpty()) {
                val idx2 = ans.indexes.firstOrNull { it in allOptions.indices }
                if (idx2 != null) {
                    val label2 = OptionResolver.labelForIndex(idx2, labelInfo, cyrillicContext)
                    finalAnswers.add(
                        CorrectAnswer(
                            text = allOptions[idx2],
                            box = ans.box,
                            isInput = false,
                            letter = label2.take(16)
                        )
                    )
                } else {
                    finalAnswers.add(
                        CorrectAnswer(
                            text = ans.text,
                            box = ans.box,
                            isInput = false,
                            letter = (label.ifBlank { ans.letter }).take(16)
                        )
                    )
                }
            } else {
                finalAnswers.add(
                    CorrectAnswer(
                        text = ans.text,
                        box = ans.box,
                        isInput = false,
                        letter = label.take(16)
                    )
                )
            }
        }

        var adjustedAnswers: List<CorrectAnswer> = finalAnswers
        if (finalAnswers.size > 1 && allOptions.size >= 2) {
            val selectedIdx = finalAnswers.mapNotNull { ans ->
                if (ans.isInput) return@mapNotNull null
                OptionResolver.matchOptionIndexes(ans.text, allOptions).firstOrNull()
                    ?: OptionResolver.resolveLetterToLabel(ans.letter, allOptions, labelInfo, cyrillicContext)
                        .let { lbl ->
                            labelInfo.labels.indexOfFirst { it.equals(lbl, ignoreCase = true) }
                                .takeIf { it >= 0 }
                        }
            }.distinct()
            if (selectedIdx.size == finalAnswers.size) {
                val collapsed = OptionResolver.collapseAllRootsChoice(selectedIdx, allOptions, questionText)
                if (collapsed.size == 1 && collapsed[0] != selectedIdx[0]) {
                    val idx = collapsed[0]
                    adjustedAnswers = listOf(
                        CorrectAnswer(
                            text = allOptions[idx],
                            box = finalAnswers.firstNotNullOfOrNull { it.box },
                            isInput = false,
                            letter = OptionResolver.labelForIndex(idx, labelInfo, cyrillicContext).take(16)
                        )
                    )
                }
            }
        }

        val dedupedAnswers = adjustedAnswers.distinctBy {
            listOf(it.text, it.letter, it.isInput.toString())
        }

        val questionBox = parseBoxValue(obj.opt("question_box"))
            ?: parseBoxValue(obj.opt("questionBox"))
            ?: parseBoxValue(obj.opt("question_rect"))

        // Self-check on the RAW model answer (before text/label resolution):
        // the model's own letter and text must point at the same option.
        val rawIssue = if (expanded.size == 1 && !expanded[0].isInput) {
            OptionResolver.consistencyIssue(
                text = expanded[0].text,
                letter = expanded[0].letter,
                options = allOptions,
                info = labelInfo
            )
        } else ""

        return AnalysisResult(
            question = questionText.trim(),
            questionBox = questionBox,
            answers = dedupedAnswers,
            options = allOptions,
            labelsVisible = labelInfo.hasVisibleLabels,
            explanation = obj.optString("explanation", "").trim(),
            confidence = obj.optDouble("confidence", 0.0),
            needsSearch = obj.optBoolean("needs_search", false),
            searchQuery = obj.optString("search_query", "").trim(),
            answerIssue = rawIssue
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

    /** True when a '}' is followed by `, "key" :` (a stray early object close). */
    private fun looksLikeNextKey(s: String, closeIdx: Int): Boolean {
        var j = closeIdx + 1
        while (j < s.length && s[j].isWhitespace()) j++
        if (j >= s.length || s[j] != ',') return false
        j++
        while (j < s.length && s[j].isWhitespace()) j++
        if (j >= s.length || s[j] != '"') return false
        j++
        while (j < s.length && s[j] != '"') {
            if (s[j] == '\\') j++
            j++
        }
        if (j >= s.length) return false
        j++
        while (j < s.length && s[j].isWhitespace()) j++
        return j < s.length && s[j] == ':'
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
                // Models sometimes close the top-level object early, e.g.
                // {"solution":"..."},"question":... — ignore that stray '}'
                // and keep collecting until the real end of the object.
                if (depth == 1 && looksLikeNextKey(cleaned, i)) continue
                depth--
                if (depth == 0) return cleaned.substring(start, i + 1)
            }
        }
        return null
    }

    /** Removes stray top-level '}' characters followed by `, "key" :`. */
    private fun repairStrayBraces(raw: String): String {
        val s = raw
        val out = StringBuilder(s.length)
        var depth = 0
        var inString = false
        var escaped = false
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (inString) {
                out.append(c)
                if (escaped) escaped = false
                else if (c == '\\') escaped = true
                else if (c == '"') inString = false
                i++
                continue
            }
            if (c == '"') {
                inString = true
                out.append(c)
                i++
                continue
            }
            if (c == '{') {
                depth++
                out.append(c)
                i++
                continue
            }
            if (c == '}') {
                if (depth == 1 && looksLikeNextKey(s, i)) {
                    i++
                    continue
                }
                depth--
                out.append(c)
                i++
                continue
            }
            out.append(c)
            i++
        }
        return out.toString()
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
            // Raw control characters inside strings are invalid JSON but
            // models emit them often (especially multiline solutions).
            if (c == '\n') {
                out.append("\\n")
                i++
                continue
            }
            if (c == '\r') {
                out.append("\\r")
                i++
                continue
            }
            if (c == '\t') {
                out.append("\\t")
                i++
                continue
            }
            if (c.code < 0x20) {
                out.append("\\u").append(String.format("%04x", c.code))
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

    /** Removes trailing commas before } or ] (outside strings). */
    private fun stripTrailingCommas(raw: String): String {
        val s = raw
        val out = StringBuilder(s.length)
        var inString = false
        var escaped = false
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (inString) {
                out.append(c)
                if (escaped) escaped = false
                else if (c == '\\') escaped = true
                else if (c == '"') inString = false
                i++
                continue
            }
            if (c == '"') {
                inString = true
                out.append(c)
                i++
                continue
            }
            if (c == ',') {
                var j = i + 1
                while (j < s.length && s[j].isWhitespace()) j++
                if (j < s.length && (s[j] == '}' || s[j] == ']')) {
                    i++
                    continue
                }
            }
            out.append(c)
            i++
        }
        return out.toString()
    }

    /**
     * Repairs malformed object syntax models occasionally produce:
     * unquoted keys (`id: "value"`) and a bogus `"key": "real_key": value`
     * double-key (seen from Gemini as `id: "search_query": ""`).
     */
    private fun repairJsonSyntax(raw: String): String {
        // Some models forget to close the multiline "solution" string and
        // write: ...B.\nletter":"Б" -> ...B.\n","letter":"Б"
        var s = Regex("(\\\\n|\\n)\\s*([A-Za-z_][A-Za-z0-9_]*)\"\\s*:")
            .replace(raw) { m -> m.groupValues[1] + "\",\"" + m.groupValues[2] + "\":" }
        // Gemini sometimes duplicates x/y keys when mixing corner+size boxes:
        // {"x":46,"y":275,"x":907,"y":344,"w":861,"h":69}. Keep the first
        // top-left pair (org.json rejects duplicate keys; JS keeps the last).
        val dupPair = Regex(
            "\"x\"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)\\s*,\\s*\"y\"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)\\s*,\\s*" +
                "\"x\"\\s*:\\s*-?\\d+(?:\\.\\d+)?\\s*,\\s*\"y\"\\s*:\\s*-?\\d+(?:\\.\\d+)?"
        )
        s = dupPair.replace(s, "\"x\":$1,\"y\":$2")
        val out = StringBuilder(s.length + 16)
        var inString = false
        var escaped = false
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (inString) {
                out.append(c)
                if (escaped) escaped = false
                else if (c == '\\') escaped = true
                else if (c == '"') inString = false
                i++
                continue
            }
            if (c == '"') {
                inString = true
                out.append(c)
                i++
                continue
            }
            if (c.isLetter() || c == '_') {
                var prev = out.length - 1
                while (prev >= 0 && out[prev].isWhitespace()) prev--
                if (prev < 0 || out[prev] == '{' || out[prev] == ',') {
                    var k = i + 1
                    while (k < s.length && (s[k].isLetterOrDigit() || s[k] == '_')) k++
                    var m = k
                    while (m < s.length && s[m].isWhitespace()) m++
                    if (m < s.length && s[m] == ':') {
                        out.append('"').append(s, i, k).append('"')
                        i = k
                        continue
                    }
                }
            }
            out.append(c)
            i++
        }
        val quoted = out.toString()
        return Regex("([,{]\\s*)\"[^\"]*\"\\s*:\\s*\"([A-Za-z_][A-Za-z0-9_]*)\"\\s*:")
            .replace(quoted, "$1\"$2\":")
    }

    /**
     * Models occasionally drop the OPENING quote of a key while keeping the
     * closing one: {"x":42,y":92,w":688,h":28}. The stray quote then opens a
     * string for the brace scanner and the whole object is lost. Restore the
     * missing quote before any scanning happens.
     */
    private fun repairMissingKeyQuotes(raw: String): String {
        if (!raw.contains('"')) return raw
        return Regex("([,{]\\s*)([A-Za-z_][A-Za-z0-9_]*)\"\\s*:")
            .replace(raw) { m -> m.groupValues[1] + "\"" + m.groupValues[2] + "\":" }
    }

    private fun parseJsonObjectLenient(candidate: String): JSONObject? {
        val escaped = repairJsonEscapes(candidate)
        val repaired = stripTrailingCommas(repairStrayBraces(escaped))
        // Try the fully repaired form first: org.json silently accepts trailing
        // content and would otherwise "parse" a malformed candidate with a
        // stray early '}' as a truncated object.
        try {
            return JSONObject(repaired)
        } catch (_: Exception) {
        }
        val syntaxFixed = repairJsonSyntax(repaired)
        if (syntaxFixed != repaired) {
            try {
                return JSONObject(syntaxFixed)
            } catch (_: Exception) {
            }
        }
        try {
            return JSONObject(candidate)
        } catch (_: Exception) {
        }
        return null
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
        fun scan(text: String): List<JSONObject> {
            val out = mutableListOf<JSONObject>()
            var from = 0
            while (true) {
                val start = text.indexOf('{', from)
                if (start < 0) break
                val candidate = balancedJsonObject(text, start)
                if (candidate != null) {
                    parseJsonObjectLenient(candidate)?.let { out.add(it) }
                }
                from = start + 1
            }
            return out
        }
        val direct = scan(cleaned)
        if (direct.isNotEmpty()) return direct
        // A dropped opening quote on a key breaks the brace scanner, so retry
        // on the repaired text only when the direct scan found nothing.
        val repaired = repairMissingKeyQuotes(cleaned)
        return if (repaired != cleaned) scan(repaired) else direct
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
                val repaired = stripTrailingCommas(
                    repairStrayBraces(repairJsonEscapes(candidate))
                )
                try {
                    JSONObject(repaired)
                    return repaired
                } catch (_: Exception) {
                }
                val syntaxFixed = repairJsonSyntax(repaired)
                if (syntaxFixed != repaired) {
                    try {
                        JSONObject(syntaxFixed)
                        return syntaxFixed
                    } catch (_: Exception) {
                    }
                }
                try {
                    JSONObject(candidate)
                    return candidate
                } catch (_: Exception) {
                }
            }
            from = start + 1
        }
    }
}
