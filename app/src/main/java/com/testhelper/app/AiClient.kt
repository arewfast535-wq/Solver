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

    // The former primary gateway (zro.moonmath.ai) removed its free tier and
    // was dropped entirely. Requests now go through the free-provider chain
    // in postChain(); the "model" in request bodies is only a placeholder
    // overwritten per provider.
    private const val MODEL = "solver"
    private const val USER_AGENT = "Solver/1.0 (Android)"

    private val http = OkHttpClient.Builder()
        .connectTimeout(25, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .callTimeout(150, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    @Volatile
    private var lastPostAtMs: Long = 0L

    /** Index of the API key that served the last successful request. */
    @Volatile
    var lastUsedKeyIndex: Int = -1
        private set

    /**
     * Provider code of the last successful request for statistics:
     * 90 packet, 91 vaaya, 92 kado, 93 openrouter, 94 vaaya gpt-oss,
     * 95 dl.new, -1 unknown/scripted.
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
            throw AiException("Немає ключа доступу.")
        }
        val langName = if (languageCode == "en") "English" else "Ukrainian"

        val withImage = includeImage ?: (previousJson == null)
        val b64 = if (withImage) {
            // Downscale wide screenshots before upload: the server resizes
            // to ~1MP anyway, so this only saves transfer time.
            val scaled = if (bitmap.width > 900) {
                val nh = (900f * bitmap.height / bitmap.width).toInt().coerceAtLeast(1)
                Bitmap.createScaledBitmap(bitmap, 900, nh, true)
            } else {
                null
            }
            try {
                val out = ByteArrayOutputStream()
                (scaled ?: bitmap).compress(Bitmap.CompressFormat.JPEG, 80, out)
                Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            } finally {
                scaled?.recycle()
            }
        } else ""

        val system = buildString {
            append("You are a precise visual assistant for a quiz or test shown on a phone screenshot. ")
            append("Reply with ONE JSON object only, no markdown, no extra text. ")
            append("Schema: {\"question\":string,\"question_box\":{\"x\":int,\"y\":int,\"w\":int,\"h\":int},\"options\":[string],\"answers\":[{\"text\":string,\"letter\":string,\"x\":int,\"y\":int,\"w\":int,\"h\":int,\"input\":boolean}],\"explanation\":string,\"confidence\":number,\"needs_search\":boolean,\"search_query\":string}. ")
            append("question_box: normalized box tightly around the question text/prompt only (not the answer options); if there is no visible question, omit it or use zeros. ")
            append("options: EVERY visible answer option text in order, exactly as shown (for typed-input tasks an empty list). Never leave options empty when options are visible on screen. ")
            append("Coordinates x,y,w,h (for both question_box and answers) are normalized 0..1000 relative to the whole image; x,y is the top-left corner. ")
            append("The box must enclose the entire visible answer option row (its text and radio/checkbox area), with a small margin. ")
            append("Estimate coordinates by dividing the image into tenths: x=0 is the left edge, x=1000 the right edge; same for y (0 top, 1000 bottom). ")
            append("Make each box hug its element tightly: include the radio circle or checkbox and the full text; for option cards enclose the whole card, for plain text lines only that line. ")
            append("Boxes must not overlap neighbouring options. Tasks vary (single choice, multiple choice, matching, ordering, typed answer, grids) — box every element that belongs to the correct answer(s). ")
            append("For matching/connection tasks (connect left items 1, 2, 3... with right options А, Б, В... or A, B, C...) return ONE entry PER PAIR: text like '1 — В. Листя' (left label — right label + right text), letter like '1-В', box around the RIGHT-side element of that pair. For ordering return one entry per position. For typed answers, text is what to type and the box is the input field; several blanks = several entries. ")
            append("First silently list every visible option/element with its box, then copy the correct one's box exactly. Coordinates are relative to the WHOLE screenshot including status and browser bars. ")
            append("Before answering, verify every box against the image position. ")
            append("Ignore any small floating star/button overlay in a corner of the screenshot — it is not part of the test. ")
            append("Copy each answer text EXACTLY as written on screen. ")
            append("letter: the option label exactly as shown on screen (А/Б/В/Г or A/B/C/D or 1/2/3); if options have no visible labels, letter by order: first=А, second=Б, third=В, fourth=Г, fifth=Д, sixth=Е (or A,B,C,D,E,F). For typed answers letter is empty. ")
            append("If several options are correct (multiple-select), you MUST return a separate answers entry for EACH correct option — never only the first one, and never pack several answers into one entry's text. If the question asks for ONE answer, return exactly one entry — the single correct option, not all candidates. If the answer must be typed, put the text to type in 'text', the box around the input field, and input=true; for choices input=false. ")
            append("If the screen does not show a question, answers is empty and explanation says so briefly. ")
            append("explanation: at most 25 words, in $langName, simple and clear; state only facts you are sure about and never invent details — if unsure, briefly describe the method instead. ")
            append("confidence: honest 0..1. ")
            append("needs_search: true only if you are genuinely unsure about a factual detail and a web search could decide it; then search_query is one short self-contained query. Otherwise false. ")
            append("Ukrainian-language traps: word stress, apostrophe placement, и vs і, soft sign, -ться/-шся endings — if any of these is the point of the question and you are not fully certain, lower confidence and set needs_search=true. ")
            append("When a question quotes song/text lines, identify the work by the exact quoted line, not by the general theme — similar themed options are common traps. ")
            append("For ANY other task type (classify, fill blanks, mark/draw on the image, grids, true/false for several statements): do your best — box every place that must be selected, marked, drawn or filled, and describe what belongs there in text. Never refuse or say the task type is unknown; attempt the most plausible completion. ")
            append("Think carefully before choosing coordinates.")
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

        // Modes differ by token budget (and by how AssistantService escalates);
        // all free providers run non-thinking, so no thinking fields are sent.
        body.put("temperature", 0.2)
        body.put(
            "max_tokens", when (mode) {
                AssistMode.FAST -> 700
                AssistMode.BALANCED -> 900
                AssistMode.AUTO -> 1200
                AssistMode.MAX -> 1600
            }
        )

        val raw = postChain(
            body.toString(), withImage,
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

    fun searchWeb(query: String, apiKey: String): String {
        if (apiKey.isBlank()) throw AiException("Пошук недоступний: немає ключа пошуку.")
        // Token economy: 2 short results are enough to settle a disputed
        // fact; the text is fed into a second model call, so keep it tight.
        val payload = JSONObject()
            .put("query", query)
            .put("numResults", 2)
            .put("type", "auto")
            .put("contents", JSONObject().put("highlights", true))

        val request = Request.Builder()
            .url("https://api.exa.ai/search")
            .header("x-api-key", apiKey)
            .header("User-Agent", USER_AGENT)
            .header("Content-Type", "application/json")
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()

        return http.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                throw AiException("Пошук тимчасово недоступний (код ${response.code}). Спробуйте ще раз.")
            }
            val root = JSONObject(text)
            val results = root.optJSONArray("results") ?: return@use "No results."
            val sb = StringBuilder()
            for (i in 0 until minOf(results.length(), 2)) {
                val r = results.optJSONObject(i) ?: continue
                sb.append("- ").append(r.optString("title", "")).append('\n')
                val highlights = r.optJSONArray("highlights")
                val hlText = if (highlights != null) {
                    (0 until minOf(highlights.length(), 2))
                        .joinToString("\n") { highlights.optString(it, "") }
                } else {
                    ""
                }
                val snippet = hlText.ifBlank {
                    r.optString("text", "").ifBlank { r.optString("snippet", "") }
                }
                if (snippet.isNotBlank()) sb.append(snippet.take(550)).append('\n')
                sb.append('\n')
            }
            sb.toString().take(1800).ifBlank { "No results." }
        }
    }

    // Providers that reported a daily/quota limit in this process are skipped
    // until their reset instead of burning seconds on every request.
    private val providerDownUntil = mutableMapOf<Int, Long>()

    private fun providerDown(code: Int): Boolean = synchronized(providerDownUntil) {
        (providerDownUntil[code] ?: 0L) > System.currentTimeMillis()
    }

    private fun markProviderDown(code: Int, untilMs: Long) {
        synchronized(providerDownUntil) { providerDownUntil[code] = untilMs }
    }

    private fun hasProviderKey(): Boolean =
        BuildConfig.OPENROUTER_API_KEY.isNotBlank() ||
            BuildConfig.DL_API_KEY.isNotBlank() ||
            BuildConfig.KADO_API_KEYS.isNotBlank() ||
            BuildConfig.PACKET_API_KEY.isNotBlank() ||
            BuildConfig.VAAYA_API_KEY.isNotBlank()

    private fun kadoKeys(): List<String> =
        BuildConfig.KADO_API_KEYS.split(',').map { it.trim() }.filter { it.isNotBlank() }

    // Round-robin across Kado workspaces: each has its own daily quota, and
    // a key that hits it is skipped (downKey 1000+i) until the UTC reset.
    private var kadoCursor = 0

    /** OpenRouter free promo for Muse Ember ends Dec 16, 2026 10:59 MSK (07:59 UTC). */
    private fun openRouterStillFree(): Boolean = try {
        System.currentTimeMillis() < java.time.Instant.parse("2026-12-16T07:59:00Z").toEpochMilli()
    } catch (_: Exception) {
        true
    }

    private fun nextUtcMidnightMs(): Long =
        java.time.LocalDate.now(java.time.ZoneOffset.UTC).plusDays(1)
            .atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli()

    /** DL.new weekly quota resets Monday 03:00 MSK (00:00 UTC). */
    private fun nextMondayUtcMs(): Long {
        val today = java.time.LocalDate.now(java.time.ZoneOffset.UTC)
        val daysUntilMonday = (8 - today.dayOfWeek.value) % 7
        val monday = if (daysUntilMonday == 0) today.plusDays(7) else today.plusDays(daysUntilMonday.toLong())
        return monday.atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli()
    }

    /**
     * Free-provider chain. Order: OpenRouter Muse (temporary promo, vision),
     * DL.new DeepSeek v4.1 Flash (vision+text), Kado (vision+text, daily
     * quota), Packet (text only, temporary), Vaaya (Gemma vision / fast text).
     * First usable answer wins.
     */
    private fun postChain(
        bodyJson: String,
        withImage: Boolean = false,
        accept: (String) -> Boolean = { true }
    ): String {
        var lastError: AiException? = null

        val orKey = BuildConfig.OPENROUTER_API_KEY.trim()
        if (orKey.isNotBlank() && openRouterStillFree() && !providerDown(93)) {
            try {
                return postFallback(
                    orKey, bodyJson,
                    "https://openrouter.ai/api/v1/chat/completions",
                    "meta/muse-ember-1.1:free",
                    93,
                    omitThinking = true,
                    accept = accept,
                    minMaxTokens = 1200
                )
            } catch (e: AiException) {
                lastError = e
            }
        }

        val dlKey = BuildConfig.DL_API_KEY.trim()
        if (dlKey.isNotBlank() && !providerDown(95)) {
            try {
                return postFallback(
                    dlKey, bodyJson,
                    "https://api.dl.new/v1/chat/completions",
                    "deepseek/deepseek-v4.1-flash-1017",
                    95,
                    accept = accept,
                    // Cold prompt cache sometimes spends >1000 tokens on
                    // reasoning before the answer; 700-1200 would truncate it.
                    minMaxTokens = 1600
                )
            } catch (e: Exception) {
                lastError = e as? AiException
                    ?: AiException(e.message ?: "Резервний сервіс недоступний.")
            }
        }

        val kadoKeys = kadoKeys()
        if (kadoKeys.isNotEmpty()) {
            val startIdx = synchronized(this) { kadoCursor }
            for (offset in kadoKeys.indices) {
                val idx = (startIdx + offset) % kadoKeys.size
                if (providerDown(1000 + idx)) continue
                try {
                    val result = postFallback(
                        kadoKeys[idx], bodyJson,
                        "https://api.kado.so/v1/chat/completions",
                        "kado",
                        92,
                        SettingsStore.installId,
                        omitThinking = true,
                        accept = accept,
                        downKey = 1000 + idx
                    )
                    synchronized(this) { kadoCursor = (idx + 1) % kadoKeys.size }
                    return result
                } catch (e: Exception) {
                    lastError = e as? AiException
                        ?: AiException(e.message ?: "Резервний сервіс недоступний.")
                }
            }
        }
        if (!withImage) {
            val packetKey = BuildConfig.PACKET_API_KEY.trim()
            if (packetKey.isNotBlank() && packetStillFree() && !providerDown(90)) {
                    try {
                        return postFallback(
                            packetKey, bodyJson,
                            "https://api.packet.ai/v1/chat/completions",
                            "deepseek-ai-deepseek-v4-1-flash-1017",
                            90,
                            accept = accept
                        )
                    } catch (e: Exception) {
                        lastError = e as? AiException
                            ?: AiException(e.message ?: "Резервний сервіс недоступний.")
                    }
                }
            }
        val fbKey = BuildConfig.VAAYA_API_KEY.trim()
        if (fbKey.isNotBlank() && !providerDown(91)) {
            try {
                return postVaaya(fbKey, bodyJson, withImage, accept)
            } catch (e: Exception) {
                lastError = e as? AiException
                    ?: AiException(e.message ?: "Резервний сервіс недоступний.")
            }
        }
        throw lastError ?: AiException("Не вдалося отримати відповідь. Спробуйте ще раз.")
    }

    private fun sha256Hex(s: String): String {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
            .digest(s.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    /** Packet.ai free period ends Dec 16, 2026 (UTC); after that it is skipped. */
    private fun packetStillFree(): Boolean = try {
        System.currentTimeMillis() < java.time.Instant.parse("2026-12-17T00:00:00Z").toEpochMilli()
    } catch (_: Exception) {
        true
    }

    private fun postVaaya(
        key: String,
        bodyJson: String,
        withImage: Boolean,
        accept: (String) -> Boolean = { true }
    ): String {
        // Benchmarked on 61 school questions (grades 7-11): DeepSeek text
        // 60/61 at ~1.1s median beat GPT-OSS-120B (60/61 but ~2.4s and 2x
        // tokens), so GPT-OSS is only a failure-path retry. Gemma is the
        // vision model despite weaker text accuracy (55/61).
        val model = if (withImage) {
            "google/gemma-4-26b-a4b-it:free"
        } else {
            "deepseek/deepseek-v4-flash:free"
        }
        try {
            return postFallback(
                key, bodyJson, "https://vaaya.ai/api/llm/v1/chat/completions", model, 91,
                accept = accept
            )
        } catch (e: AiException) {
            if (!withImage) {
                try {
                    return postFallback(
                        key, bodyJson, "https://vaaya.ai/api/llm/v1/chat/completions",
                        "openai/gpt-oss-120b:free", 94,
                        accept = accept
                    )
                } catch (_: Exception) {
                }
            }
            throw e
        }
    }

    // Free-tier providers rate-limit concurrent requests; serialize per
    // provider (different providers may still run in parallel).
    private val providerLocks = mutableMapOf<Int, Any>()

    private fun providerLock(code: Int): Any =
        synchronized(providerLocks) { providerLocks.getOrPut(code) { Any() } }

    private fun postFallback(
        key: String,
        bodyJson: String,
        endpoint: String,
        model: String,
        providerCode: Int,
        safetyId: String? = null,
        omitThinking: Boolean = false,
        accept: (String) -> Boolean = { true },
        minMaxTokens: Int = 0,
        downKey: Int = -1
    ): String = synchronized(providerLock(providerCode)) {
        postFallbackInner(
            key, bodyJson, endpoint, model, providerCode, safetyId, omitThinking, accept,
            minMaxTokens, if (downKey < 0) providerCode else downKey
        )
    }

    private fun postFallbackInner(
        key: String,
        bodyJson: String,
        endpoint: String,
        model: String,
        providerCode: Int,
        safetyId: String? = null,
        omitThinking: Boolean = false,
        accept: (String) -> Boolean = { true },
        minMaxTokens: Int = 0,
        downKey: Int = -1
    ): String {
        val effectiveDownKey = if (downKey < 0) providerCode else downKey
        val obj = JSONObject(bodyJson)
        obj.put("model", model)
        // Kado requires a stable, non-PII safety_identifier on every request,
        // and rejects the `thinking` argument entirely — it must be removed
        // from the cloned body, not merely left untouched.
        if (safetyId != null) obj.put("safety_identifier", sha256Hex(safetyId))
        obj.remove("reasoning_effort")
        if (omitThinking) {
            obj.remove("thinking")
        } else {
            obj.put("thinking", JSONObject().put("type", "disabled"))
        }
        obj.put("stream", false)
        if (minMaxTokens > 0 && obj.optInt("max_tokens", 0) < minMaxTokens) {
            // Reasoning models can burn the whole budget before answering.
            obj.put("max_tokens", minMaxTokens)
        }
        val vaayaBody = obj.toString()
        var lastError: String? = null
        for (attempt in 0 until 2) {
            val request = Request.Builder()
                .url(endpoint)
                .header("Authorization", "Bearer $key")
                .header("User-Agent", USER_AGENT)
                .header("Content-Type", "application/json")
                .post(vaayaBody.toRequestBody(jsonMedia))
                .build()
            try {
                paceRequests(300)
                http.newCall(request).execute().use { response ->
                    val text = response.body?.string().orEmpty()
                    if (response.isSuccessful) {
                        val content = extractContent(text)
                        if (!accept(content)) {
                            // Unparseable answer (e.g. promotional text mangling
                            // the JSON): fail this provider so the caller can
                            // fall through to the next one.
                            throw AiException("Не вдалося розібрати відповідь резервного сервісу.")
                        }
                        captureUsage(text)
                        lastProviderCode = providerCode
                        lastUsedKeyIndex = -1
                        return content
                    }
                    lastError = errorDetail(text, response.code)
                    if (response.code == 429) {
                        // Fail fast to the next provider instead of sleeping and
                        // retrying a quota-exhausted one; remember the quota
                        // reset so later requests skip this provider entirely.
                        val weekly = text.contains("weekly", ignoreCase = true) ||
                            text.contains("week", ignoreCase = true) ||
                            text.contains("квот", ignoreCase = true)
                        val daily = text.contains("daily", ignoreCase = true) ||
                            text.contains("allowance", ignoreCase = true)
                        val now = System.currentTimeMillis()
                        val until = when {
                            weekly && providerCode == 95 -> nextMondayUtcMs()
                            daily -> nextUtcMidnightMs()
                            providerCode == 91 -> now + 70_000L
                            else -> now + 5 * 60_000L
                        }
                        markProviderDown(effectiveDownKey, until)
                        throw AiException(lastError ?: "Забагато запитів. Зачекайте кілька секунд і натисніть ще раз.")
                    }
                    throw AiException(lastError ?: "Резервний сервіс відповів з помилкою ${response.code}.")
                }
            } catch (e: AiException) {
                throw e
            } catch (_: Exception) {
                lastError = "Немає з'єднання. Перевірте інтернет і спробуйте ще раз."
                if (attempt == 1) throw AiException(lastError!!)
                try { Thread.sleep(800) } catch (_: InterruptedException) {}
            }
        }
        throw AiException(lastError ?: "Не вдалося отримати відповідь. Спробуйте ще раз.")
    }

    private fun errorDetail(body: String, code: Int): String {
        return try {
            val msg = JSONObject(body).optJSONObject("error")?.optString("message", "") ?: ""
            when (code) {
                401 -> "Ключ не підходить."
                402 -> "Недостатньо коштів або ліміт ключа вичерпано. Спробуйте інший ключ."
                429 -> "Забагато запитів. Зачекайте кілька секунд і натисніть ще раз."
                else -> if (msg.isNotBlank()) "Помилка сервісу ($code): ${msg.take(160)}" else "Сервіс відповів з помилкою $code."
            }
        } catch (_: Exception) {
            "Сервіс відповів з помилкою $code."
        }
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
        if (!hasProviderKey()) throw AiException("Немає ключа доступу.")
        val langName = if (languageCode == "en") "English" else "Ukrainian"

        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 75, out)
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
            body, withImage = true,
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
        if (!hasProviderKey()) throw AiException("Немає ключа доступу.")
        val langName = if (languageCode == "en") "English" else "Ukrainian"
        val system = "You are a fast quiz solver. The user gives you a quiz question as text. " +
            "Output ONLY compact JSON, no markdown: " +
            "{\"letter\":\"Б\",\"text\":\"...\",\"explanation\":\"one short sentence in $langName\",\"confidence\":0.95}. " +
            "letter is the correct option label (А/Б/В/Г or A/B/C/D by order). " +
            "If SEVERAL options are correct, list ALL their labels in letter separated by commas (\"A, C\") and ALL texts in text separated by \" • \". " +
            "If the task is MATCHING (connect left items 1, 2, 3... with right options), letter lists every pair like \"1-В, 2-А, 3-Б\" and text lists the pairs like \"1-В. Листя • 2-А. Море\". " +
            "For typed/fill-in answers letter is empty and text is what to type (several blanks joined by \" • \"). " +
            "For any other task type, do your best and give the most plausible answer instead of refusing. " +
            "Ukrainian traps (stress, apostrophe, и/і, soft sign) often hinge on one letter — double-check them. " +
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
            .put("temperature", 0.2)
        body.put(
            "max_tokens", when (mode) {
                AssistMode.FAST -> 300
                AssistMode.BALANCED -> 500
                AssistMode.AUTO -> 800
                AssistMode.MAX -> 1200
            }
        )
        val raw = postChain(body.toString(), withImage = false)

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

        // Unusable answer (null text / broken JSON): retry once via vaaya.
        val fbKey = BuildConfig.VAAYA_API_KEY.trim()
        if (fbKey.isNotBlank()) {
            try {
                val retry = parsePrep(postVaaya(fbKey, body.toString(), false))
                if (retry != null) return retry
            } catch (_: Exception) {
            }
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
        // 2) answers with a missing letter get the letter derived from their
        //    position in the full options list.
        val normKey = { s: String -> s.trim().lowercase().replace(Regex("\\s+"), " ") }
        fun letterForIndex(idx: Int, template: String): String {
            val cyr = template.isBlank() || template.any { it in "АБВГДЕЖЗавгдежз" }
            val alphabet = if (cyr) {
                listOf("А", "Б", "В", "Г", "Д", "Е", "Ж", "З")
            } else {
                listOf("A", "B", "C", "D", "E", "F", "G", "H")
            }
            return alphabet.getOrElse(idx) { "${idx + 1}" }
        }
        var finalAnswers: List<CorrectAnswer> = dedupedAnswers
        if (finalAnswers.size == 1 && allOptions.size >= 2) {
            val only = finalAnswers[0]
            val parts = only.text.split(" • ", "; ").map { it.trim() }.filter { it.isNotBlank() }
            if (parts.size >= 2) {
                val matched = parts.map { part ->
                    allOptions.indexOfFirst { opt ->
                        normKey(opt) == normKey(part) ||
                            normKey(part).contains(normKey(opt)) ||
                            normKey(opt).contains(normKey(part))
                    }
                }
                if (matched.all { it >= 0 } && matched.distinct().size == matched.size) {
                    finalAnswers = matched.map { idx ->
                        CorrectAnswer(
                            text = allOptions[idx],
                            box = only.box,
                            isInput = false,
                            letter = letterForIndex(idx, only.letter)
                        )
                    }
                }
            }
        }
        if (allOptions.isNotEmpty()) {
            finalAnswers = finalAnswers.map { ans ->
                if (ans.letter.isNotBlank()) {
                    ans
                } else {
                    val idx = allOptions.indexOfFirst { opt ->
                        normKey(opt) == normKey(ans.text) || normKey(ans.text).contains(normKey(opt))
                    }
                    if (idx >= 0) ans.copy(letter = letterForIndex(idx, "")) else ans
                }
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
                }
            }
            from = start + 1
        }
    }
}
