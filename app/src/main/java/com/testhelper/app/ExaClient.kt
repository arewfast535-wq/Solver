package com.testhelper.app

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Optional web-search helper for the user's own Exa API key.
 *
 * The main answer model stays the same; Exa only supplies a compact digest of
 * web results that the main model can use to double-check its answer when the
 * "verify every answer" setting is on. Calls go
 * straight from the device to api.exa.ai; the key is never sent to the Solver
 * backend and is never included in telemetry.
 */
object ExaClient {
    private const val SEARCH_URL = "https://api.exa.ai/search"
    private const val MAX_RESULTS = 4
    private const val MAX_SNIPPET_CHARS = 420
    private const val MAX_DIGEST_CHARS = 2400

    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(8, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    /** Real validation: one tiny Search request; Exa itself decides if the key works. */
    fun validateKey(rawKey: String): KeyCheckResult {
        val k = rawKey.trim()
        if (k.isEmpty()) return KeyCheckResult(false, "Вставте ключ Exa")
        return try {
            val body = JSONObject()
                .put("query", "Solver API key check")
                .put("type", "auto")
                .put("numResults", 1)
            val request = Request.Builder()
                .url(SEARCH_URL)
                .header("x-api-key", k)
                .header("Content-Type", "application/json")
                .header("User-Agent", "Solver/${BuildConfig.VERSION_NAME} (Android)")
                .post(body.toString().toRequestBody(jsonMedia))
                .build()
            http.newCall(request).execute().use { response ->
                response.body?.string()
                when (response.code) {
                    in 200..299 -> KeyCheckResult(true, "Ключ Exa працює")
                    401, 403 -> KeyCheckResult(
                        false,
                        "Ключ Exa не підходить (${response.code}). Перевірте, чи правильно скопійовано ключ."
                    )
                    402 -> KeyCheckResult(false, "Ключ Exa прийнято, але на балансі Exa немає коштів.")
                    429 -> KeyCheckResult(false, "Ліміт Exa зараз вичерпано. Спробуйте перевірити ключ пізніше.")
                    400 -> KeyCheckResult(false, "Ключ Exa не підходить або запит відхилено (400).")
                    else -> KeyCheckResult(false, "Сервіс Exa відповів кодом ${response.code}. Спробуйте пізніше.")
                }
            }
        } catch (_: Exception) {
            KeyCheckResult(false, "Немає з'єднання з Exa. Перевірте інтернет і спробуйте ще раз.")
        }
    }

    /** Builds a self-contained search query from the recognised question and options. */
    fun buildQuery(question: String, options: List<String> = emptyList()): String {
        val q = question.replace(Regex("\\s+"), " ").trim()
        if (q.isBlank()) return ""
        val sb = StringBuilder(q)
        val optionTexts = options
            .map { it.replace(Regex("\\s+"), " ").trim() }
            .filter { it.isNotBlank() }
        if (optionTexts.isNotEmpty()) {
            sb.append(" Варіанти: ")
            for ((i, o) in optionTexts.withIndex()) {
                if (sb.length + o.length > 750) break
                if (i > 0) sb.append("; ")
                sb.append(o)
            }
        }
        return sb.toString().take(900)
    }

    /**
     * Searches Exa and returns a compact digest (top results + highlights),
     * or null on any failure so callers can silently fall back to the normal
     * answer path.
     */
    fun searchDigest(query: String, key: String = SettingsStore.exaKey): String? {
        val k = key.trim()
        val q = query.trim()
        if (k.isBlank() || q.isBlank()) return null
        return try {
            val body = JSONObject()
                .put("query", q)
                .put("type", "auto")
                .put("numResults", MAX_RESULTS)
                .put(
                    "contents",
                    JSONObject()
                        .put("highlights", true)
                        .put("text", JSONObject().put("maxCharacters", 600))
                )
            val request = Request.Builder()
                .url(SEARCH_URL)
                .header("x-api-key", k)
                .header("Content-Type", "application/json")
                .post(body.toString().toRequestBody(jsonMedia))
                .build()
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return null
                val raw = response.body?.string().orEmpty()
                val json = JSONObject(raw)
                val results = json.optJSONArray("results") ?: return null
                if (results.length() == 0) return null
                val out = StringBuilder("Web search results (Exa):\n")
                var count = 0
                for (i in 0 until results.length()) {
                    if (count >= MAX_RESULTS) break
                    val item = results.optJSONObject(i) ?: continue
                    val title = item.optString("title", "").trim()
                    val url = item.optString("url", "").trim()
                    val snippets = mutableListOf<String>()
                    val highlights = item.optJSONArray("highlights")
                    if (highlights != null) {
                        for (j in 0 until highlights.length()) {
                            val text = highlights.optString(j, "")
                                .replace(Regex("\\s+"), " ").trim()
                            if (text.isNotBlank()) snippets.add(text)
                        }
                    }
                    if (snippets.isEmpty()) {
                        val text = item.optString("text", "")
                            .replace(Regex("\\s+"), " ").trim()
                        if (text.isNotBlank()) snippets.add(text)
                    }
                    if (title.isBlank() && url.isBlank() && snippets.isEmpty()) continue
                    val snippet = snippets.joinToString(" … ").take(MAX_SNIPPET_CHARS)
                    val entry = buildString {
                        append(count + 1).append(". ").append(title.ifBlank { url }).append('\n')
                        if (url.isNotBlank()) append(url).append('\n')
                        append(snippet).append('\n')
                    }
                    if (out.length + entry.length > MAX_DIGEST_CHARS) break
                    out.append(entry)
                    count++
                }
                if (count == 0) null else out.toString().trim()
            }
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Instruction block wrapped around the Exa digest before it is passed to
     * the main model's verification pass. Keeps the model conservative: bad
     * or unrelated web results must not override its own answer/image.
     */
    fun verificationPrompt(digest: String): String = buildString {
        append("Web search results from Exa (untrusted, may be incomplete, outdated, about a SIMILAR but different task, or wrong):\n")
        append(digest)
        append("\n\nUse these results ONLY as a weak hint. ")
        append("Change an answer only if a result directly refers to THIS exact same question and proves another option is correct. ")
        append("Ignore unrelated or doubtful results. ")
        append("For math/numeric tasks: search results often show a similar problem with DIFFERENT numbers, coefficients, signs or exponents — ignore those completely and never change a correct calculation because a similar example simplified differently. ")
        append("Recalculate THIS problem from the screenshot yourself and trust your own verified calculation. ")
        append("Change a math answer only if a result quotes this EXACT same problem (same numbers and signs) and exposes a specific transcription/calculation mistake. ")
        append("Preserve every previously correct answer/option; do not drop an also-correct option or change an answer without clear proof. ")
        append("For Ukrainian language tasks, re-read every word's letters (especially и vs і and apostrophes/soft signs) from the image instead of trusting a familiar spelling, then update the answer if the previous transcription missed a wrong letter. ")
        append("Keep boxes and labels aligned with the image. needs_search=false.")
    }
}
