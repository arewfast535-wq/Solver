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

    // Provider endpoint/model are configurable via .env (DEEPSEEK_BASE_URL /
    // DEEPSEEK_MODEL); defaults point at the zro.moonmath.ai gateway.
    private val MODEL: String =
        BuildConfig.MODEL_NAME.trim().ifBlank { "deepseek-v4.1-flash" }
    private val ENDPOINT: String =
        BuildConfig.MODEL_API_BASE_URL.trim()
            .ifBlank { "https://zro.moonmath.ai/v1/chat/completions" }
            .let {
                if (it.endsWith("/chat/completions")) it else it.trimEnd('/') + "/chat/completions"
            }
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
     * 0..3 primary gateway keys, 90 packet, 91 vaaya, -1 unknown/scripted.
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
        val keys = SettingsStore.mainKeys()
        if (keys.isEmpty()) {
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
            append("Schema: {\"question\":string,\"answers\":[{\"text\":string,\"letter\":string,\"x\":int,\"y\":int,\"w\":int,\"h\":int,\"input\":boolean}],\"explanation\":string,\"confidence\":number,\"needs_search\":boolean,\"search_query\":string}. ")
            append("Coordinates x,y,w,h are normalized 0..1000 relative to the whole image; x,y is the top-left corner of the correct option. ")
            append("The box must enclose the entire visible answer option row (its text and radio/checkbox area), with a small margin. ")
            append("Estimate coordinates by dividing the image into tenths: x=0 is the left edge, x=1000 the right edge; same for y (0 top, 1000 bottom). ")
            append("Make each box hug its element tightly: include the radio circle or checkbox and the full text; for option cards enclose the whole card, for plain text lines only that line. ")
            append("Boxes must not overlap neighbouring options. Tasks vary (single choice, multiple choice, matching, ordering, typed answer, grids) — box every element that belongs to the correct answer(s). ")
            append("For matching tasks return one entry per pair: text like 'A — 1' with the box around the right-side element of that pair. For ordering return one entry per position. For a typed answer, text is what to type and the box is the input field. ")
            append("First silently list every visible option/element with its box, then copy the correct one's box exactly. Coordinates are relative to the WHOLE screenshot including status and browser bars. ")
            append("Before answering, verify every box against the image position. ")
            append("Ignore any small floating star/button overlay in a corner of the screenshot — it is not part of the test. ")
            append("Copy each answer text EXACTLY as written on screen. ")
            append("letter: the option label exactly as shown on screen (А/Б/В/Г or A/B/C/D or 1/2/3); if options have no visible labels, letter by order: first=А, second=Б, third=В, fourth=Г, fifth=Д, sixth=Е (or A,B,C,D,E,F). For typed answers letter is empty. ")
            append("If several options are correct, list every one. If the answer must be typed, put the text to type in 'text', the box around the input field, and input=true; for choices input=false. ")
            append("If the screen does not show a question, answers is empty and explanation says so briefly. ")
            append("explanation: at most 25 words, in $langName, simple and clear. ")
            append("confidence: honest 0..1. ")
            append("needs_search: true only if you are genuinely unsure about a factual detail and a web search could decide it; then search_query is one short self-contained query. Otherwise false. ")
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

        when (mode) {
            AssistMode.FAST -> {
                body.put("thinking", JSONObject().put("type", "disabled"))
                body.put("temperature", 0.2)
                body.put("max_tokens", 700)
            }
            AssistMode.BALANCED -> {
                body.put("thinking", JSONObject().put("type", "enabled"))
                body.put("reasoning_effort", "low")
                body.put("max_tokens", 1500)
            }
            AssistMode.AUTO -> {
                // Used for the escalated second pass in Auto mode.
                body.put("thinking", JSONObject().put("type", "enabled"))
                body.put("reasoning_effort", "high")
                body.put("max_tokens", 3000)
            }
            AssistMode.MAX -> {
                body.put("thinking", JSONObject().put("type", "enabled"))
                body.put("reasoning_effort", "max")
                body.put("max_tokens", 4500)
            }
        }

        val raw = postWithRotation(keys, body.toString(), withImage)
        return parseResult(raw)
    }

    fun searchWeb(query: String, apiKey: String): String {
        if (apiKey.isBlank()) throw AiException("Пошук недоступний: немає ключа пошуку.")
        val payload = JSONObject()
            .put("query", query)
            .put("numResults", 3)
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
            for (i in 0 until results.length()) {
                val r = results.optJSONObject(i) ?: continue
                sb.append("- ").append(r.optString("title", "")).append('\n')
                val highlights = r.optJSONArray("highlights")
                val hlText = if (highlights != null) {
                    (0 until minOf(highlights.length(), 3))
                        .joinToString("\n") { highlights.optString(it, "") }
                } else {
                    ""
                }
                val snippet = hlText.ifBlank {
                    r.optString("text", "").ifBlank { r.optString("snippet", "") }
                }
                if (snippet.isNotBlank()) sb.append(snippet.take(1000)).append('\n')
                val url = r.optString("url", "")
                if (url.isNotBlank()) sb.append(url).append('\n')
                sb.append('\n')
            }
            sb.toString().ifBlank { "No results." }
        }
    }

    private fun postWithRotation(
        keys: List<String>,
        bodyJson: String,
        withImage: Boolean = false
    ): String {
        try {
            return postPrimaryWithRotation(keys, bodyJson)
        } catch (primaryError: AiException) {
            // Fallback providers (free tiers): only when the primary gateway
            // failed all attempts (e.g. every key's included credits ran out).
            // Packet.ai is text-only and temporary (free until Dec 16), so it
            // is tried first for text calls and skipped after its expiry.
            if (!withImage) {
                val packetKey = BuildConfig.PACKET_API_KEY.trim()
                if (packetKey.isNotBlank() && packetStillFree()) {
                    try {
                        return postFallback(
                            packetKey, bodyJson,
                            "https://api.packet.ai/v1/chat/completions",
                            "deepseek-ai-deepseek-v4-1-flash-1017",
                            90
                        )
                    } catch (_: Exception) {
                    }
                }
            }
            val fbKey = BuildConfig.VAAYA_API_KEY.trim()
            if (fbKey.isBlank()) throw primaryError
            try {
                return postVaaya(fbKey, bodyJson, withImage)
            } catch (_: Exception) {
                throw primaryError
            }
        }
    }

    /** Packet.ai free period ends Dec 16, 2026 (UTC); after that it is skipped. */
    private fun packetStillFree(): Boolean = try {
        System.currentTimeMillis() < java.time.Instant.parse("2026-12-17T00:00:00Z").toEpochMilli()
    } catch (_: Exception) {
        true
    }

    private fun postVaaya(key: String, bodyJson: String, withImage: Boolean): String {
        // Vision-capable free model for screenshots; fast text model otherwise.
        val model = if (withImage) {
            "google/gemma-4-26b-a4b-it:free"
        } else {
            "deepseek/deepseek-v4-flash:free"
        }
        return postFallback(key, bodyJson, "https://vaaya.ai/api/llm/v1/chat/completions", model, 91)
    }

    // Free-tier fallbacks rate-limit concurrent requests; serialize them.
    private val fallbackLock = Any()

    private fun postFallback(
        key: String,
        bodyJson: String,
        endpoint: String,
        model: String,
        providerCode: Int
    ): String = synchronized(fallbackLock) {
        postFallbackInner(key, bodyJson, endpoint, model, providerCode)
    }

    private fun postFallbackInner(
        key: String,
        bodyJson: String,
        endpoint: String,
        model: String,
        providerCode: Int
    ): String {
        val obj = JSONObject(bodyJson)
        obj.put("model", model)
        obj.remove("reasoning_effort")
        obj.put("thinking", JSONObject().put("type", "disabled"))
        obj.put("stream", false)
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
                        captureUsage(text)
                        lastProviderCode = providerCode
                        lastUsedKeyIndex = -1
                        return extractContent(text)
                    }
                    lastError = errorDetail(text, response.code)
                    if (response.code == 429 && attempt == 0) {
                        try { Thread.sleep(3000) } catch (_: InterruptedException) {}
                    } else {
                        throw AiException(lastError ?: "Резервний сервіс відповів з помилкою ${response.code}.")
                    }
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

    private fun postPrimaryWithRotation(keys: List<String>, bodyJson: String): String {
        var lastError: String? = null
        val start = SettingsStore.keyIndex.mod(keys.size.coerceAtLeast(1))
        // With several keys: rotate to the next key on 401/402/403/429 (max 3 tries).
        // With a single key: up to 3 attempts on 5xx/network errors, with pauses.
        val maxAttempts = if (keys.size == 1) 3 else minOf(keys.size, 3)
        for (attempt in 0 until maxAttempts) {
            val isLast = attempt == maxAttempts - 1
            val idx = (start + attempt) % keys.size
            val key = keys[idx]
            val request = Request.Builder()
                .url(ENDPOINT)
                .header("Authorization", "Bearer $key")
                .header("User-Agent", USER_AGENT)
                .header("Content-Type", "application/json")
                .post(bodyJson.toRequestBody(jsonMedia))
                .build()
            try {
                paceRequests()
                http.newCall(request).execute().use { response ->
                    val text = response.body?.string().orEmpty()
                    if (response.isSuccessful) {
                        // Round-robin: the next request starts from the next key,
                        // so load (and rate limits) spread across all keys.
                        captureUsage(text)
                        lastProviderCode = idx
                        lastUsedKeyIndex = idx
                        SettingsStore.keyIndex = (idx + 1) % keys.size
                        return extractContent(text)
                    }
                    lastError = errorDetail(text, response.code)
                    val rotate = response.code == 401 || response.code == 402 ||
                        response.code == 403 || response.code == 429
                    when {
                        rotate -> {
                            if (isLast) {
                                throw AiException(lastError ?: "Ключ не підходить.")
                            }
                            if (response.code == 429) {
                                val retryAfter = response.header("Retry-After")
                                    ?.toIntOrNull()?.coerceIn(1, 30)
                                val waitSec = retryAfter ?: if (attempt == 0) 3 else 8
                                try {
                                    Thread.sleep(waitSec * 1000L)
                                } catch (_: InterruptedException) {
                                }
                            }
                            // fall through: next attempt uses the next key
                        }
                        response.code >= 500 -> {
                            if (isLast) {
                                throw AiException(lastError ?: "Сервіс відповів з помилкою ${response.code}.")
                            }
                            Thread.sleep(600L * (attempt + 1))
                        }
                        else -> throw AiException(lastError ?: "Сервіс відповів з помилкою ${response.code}.")
                    }
                }
            } catch (e: AiException) {
                throw e
            } catch (e: Exception) {
                lastError = "Немає з'єднання. Перевірте інтернет і спробуйте ще раз."
                if (isLast) throw AiException(lastError!!)
                Thread.sleep(600L * (attempt + 1))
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
     * Filming mode: a single fast streaming request. [onLetter] fires as
     * soon as the answer letter arrives in the stream.
     */
    fun analyzeVideo(
        bitmap: Bitmap,
        languageCode: String,
        onUpdate: (letter: String, question: String) -> Unit
    ): VideoResult {
        val keys = SettingsStore.mainKeys()
        if (keys.isEmpty()) throw AiException("Немає ключа доступу.")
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
            .put("stream", true)
            .put("thinking", JSONObject().put("type", "disabled"))
            .put("temperature", 0.2)
            .put("max_tokens", 220)
            .toString()

        var lastError: String? = null
        val start = SettingsStore.keyIndex.mod(keys.size.coerceAtLeast(1))
        val maxAttempts = if (keys.size == 1) 2 else minOf(keys.size, 3)
        val letterRegex = Regex("\"letter\"\\s*:\\s*\"([^\"]*)\"")
        val questionRegex = Regex("\"q\"\\s*:\\s*\"([^\"]*)\"")

        for (attempt in 0 until maxAttempts) {
            val isLast = attempt == maxAttempts - 1
            val idx = (start + attempt) % keys.size
            val request = Request.Builder()
                .url(ENDPOINT)
                .header("Authorization", "Bearer ${keys[idx]}")
                .header("User-Agent", USER_AGENT)
                .header("Content-Type", "application/json")
                .post(body.toRequestBody(jsonMedia))
                .build()
            var streamed: VideoResult? = null
            try {
                paceRequests(300)
                http.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        lastError = errorDetail(response.body?.string().orEmpty(), response.code)
                        val rotate = response.code == 401 || response.code == 402 ||
                            response.code == 403 || response.code == 429
                        if (isLast || (!rotate && response.code < 500)) {
                            throw AiException(lastError ?: "Сервіс відповів з помилкою ${response.code}.")
                        }
                        if (response.code == 429) {
                            val retryAfter = response.header("Retry-After")
                                ?.toIntOrNull()?.coerceIn(1, 30)
                            Thread.sleep(((retryAfter ?: 3) * 1000).toLong())
                        }
                    } else {
                        val acc = StringBuilder()
                        var sentLetter = ""
                        var sentQuestion = ""
                        val reader = response.body?.byteStream()?.bufferedReader()
                        if (reader != null) {
                            while (true) {
                                val line = reader.readLine() ?: break
                                val data = line.removePrefix("data:").trim()
                                if (data.isEmpty() || data == "[DONE]") continue
                                try {
                                    val delta = JSONObject(data)
                                        .optJSONArray("choices")
                                        ?.optJSONObject(0)
                                        ?.optJSONObject("delta")
                                        ?.optString("content", "")
                                        .orEmpty()
                                    acc.append(delta)
                                } catch (_: Exception) {
                                }
                                val lNow = letterRegex.find(acc)
                                    ?.groupValues?.get(1)?.trim().orEmpty()
                                val qNow = questionRegex.find(acc)
                                    ?.groupValues?.get(1)?.trim().orEmpty()
                                if ((lNow.isNotBlank() && lNow != sentLetter) ||
                                    (qNow.isNotBlank() && qNow != sentQuestion)
                                ) {
                                    sentLetter = lNow.ifBlank { sentLetter }
                                    sentQuestion = qNow.ifBlank { sentQuestion }
                                    onUpdate(sentLetter, sentQuestion)
                                }
                            }
                        }
                        val full = extractJsonObject(acc.toString())
                        streamed = if (full != null) {
                            val o = JSONObject(full)
                            VideoResult(
                                letter = o.optString("letter", "").trim().take(3),
                                text = o.optString("text", "").trim(),
                                confidence = o.optDouble("confidence", 0.0),
                                question = o.optString("q", "").trim()
                            )
                        } else {
                            VideoResult()
                        }
                    }
                }
                if (streamed != null) {
                    lastProviderCode = idx
                    lastUsedKeyIndex = idx
                    SettingsStore.keyIndex = (idx + 1) % keys.size
                    return streamed!!
                }
            } catch (e: AiException) {
                throw e
            } catch (e: Exception) {
                lastError = "Немає з'єднання. Перевірте інтернет і спробуйте ще раз."
                if (isLast) throw AiException(lastError!!)
            }
        }
        throw AiException(lastError ?: "Не вдалося отримати відповідь")
    }

    /** Text-only question (knowledge-test mode): one non-streaming call. */
    fun analyzeTextQuestion(
        question: String,
        languageCode: String,
        mode: AssistMode = AssistMode.FAST
    ): VideoResult {
        val keys = SettingsStore.mainKeys()
        if (keys.isEmpty()) throw AiException("Немає ключа доступу.")
        val langName = if (languageCode == "en") "English" else "Ukrainian"
        val system = "You are a fast quiz solver. The user gives you a quiz question as text. " +
            "Output ONLY compact JSON, no markdown: " +
            "{\"letter\":\"Б\",\"text\":\"...\",\"explanation\":\"one short sentence in $langName\",\"confidence\":0.95}. " +
            "letter is the correct option label (А/Б/В/Г or A/B/C/D by order), " +
            "text is the exact correct answer. If the question lists options, letter matches them. " +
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
        when (mode) {
            AssistMode.FAST -> {
                body.put("thinking", JSONObject().put("type", "disabled"))
                body.put("max_tokens", 300)
            }
            AssistMode.BALANCED -> {
                body.put("thinking", JSONObject().put("type", "enabled"))
                body.put("reasoning_effort", "low")
                body.put("max_tokens", 800)
            }
            AssistMode.AUTO -> {
                body.put("thinking", JSONObject().put("type", "enabled"))
                body.put("reasoning_effort", "high")
                body.put("max_tokens", 1500)
            }
            AssistMode.MAX -> {
                body.put("thinking", JSONObject().put("type", "enabled"))
                body.put("reasoning_effort", "max")
                body.put("max_tokens", 2200)
            }
        }
        val raw = postWithRotation(keys, body.toString())
        var jsonText = extractJsonObject(raw)
        if (jsonText == null) {
            // Some fallback models answer with plain text (e.g. just a
            // number) instead of JSON — accept it as the answer text.
            val plain = raw.trim().trim('`', '"', '\'')
            if (plain.isBlank() || plain.length > 300 || plain.equals("null", true)) {
                throw AiException("Не вдалося розібрати відповідь.")
            }
            return VideoResult(
                letter = "",
                text = plain,
                confidence = 0.5,
                question = question
            )
        }
        val o = JSONObject(jsonText)
        val answerText = o.optString("text", "").trim()
        if (answerText.isBlank() || answerText.equals("null", true)) {
            // Packet sometimes returns a null text field; retry once via vaaya.
            val fbKey = BuildConfig.VAAYA_API_KEY.trim()
            if (fbKey.isNotBlank()) {
                try {
                    val raw2 = postVaaya(fbKey, body.toString(), false)
                    val j2 = extractJsonObject(raw2)
                    if (j2 != null) {
                        val o2 = JSONObject(j2)
                        val t2 = o2.optString("text", "").trim()
                        if (t2.isNotBlank() && !t2.equals("null", true)) {
                            return VideoResult(
                                letter = o2.optString("letter", "").trim().take(3),
                                text = t2,
                                confidence = o2.optDouble("confidence", 0.5),
                                question = question,
                                explanation = o2.optString("explanation", "").trim()
                            )
                        }
                    }
                } catch (_: Exception) {
                }
            }
            throw AiException("Порожня відповідь моделі. Спробуйте ще раз.")
        }
        return VideoResult(
            letter = o.optString("letter", "").trim().take(3),
            text = answerText,
            confidence = o.optDouble("confidence", 0.0),
            question = question,
            explanation = o.optString("explanation", "").trim()
        )
    }

    fun parseResult(raw: String): AnalysisResult {
        val jsonText = extractJsonObject(raw)
            ?: throw AiException("Не вдалося розібрати відповідь. Натисніть кружок ще раз.")
        val obj = JSONObject(jsonText)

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
                        letter = item.optString("letter", "").trim().take(3)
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

        return AnalysisResult(
            question = obj.optString("question", "").trim(),
            answers = dedupedAnswers,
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
        return JSONObject()
            .put("question", result.question)
            .put("answers", arr)
            .put("explanation", result.explanation)
            .put("confidence", result.confidence)
            .toString()
    }

    private fun extractJsonObject(raw: String): String? {
        val cleaned = raw
            .replace("```json", "", ignoreCase = true)
            .replace("```", "")
            .trim()
        val start = cleaned.indexOf('{')
        val end = cleaned.lastIndexOf('}')
        if (start < 0 || end <= start) return null
        return cleaned.substring(start, end + 1)
    }
}
