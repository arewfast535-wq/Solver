package com.testhelper.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object SettingsStore {
    private const val PREFS = "assistant_settings"

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    var mode: AssistMode
        get() = AssistMode.values().getOrElse(prefsCache.getInt("mode", AssistMode.AUTO.ordinal)) { AssistMode.AUTO }
        set(value) {
            prefsCache.edit().putInt("mode", value.ordinal).apply()
            recordSettingChange("mode", value.name)
        }

    // prefsCache is swapped in init(); kept simple for service/activity access.
    private lateinit var prefsCache: SharedPreferences
    private var stableInstallId: String? = null

    private var settingsReady = false

    /**
     * Queues a settings-change event for the stats backend (sent silently by
     * Telemetry on the next launch/answer). Sliders may fire repeatedly while
     * dragging, so consecutive duplicates for the same key are collapsed.
     */
    fun recordSettingChange(key: String, value: String) {
        if (!settingsReady) return
        try {
            val raw = prefsCache.getString("pending_setting_events", "[]") ?: "[]"
            val arr = org.json.JSONArray(raw)
            for (i in arr.length() - 1 downTo 0) {
                val o = arr.optJSONObject(i) ?: continue
                if (o.optString("k") == key) {
                    if (o.optString("v") == value) return
                    break
                }
            }
            arr.put(
                org.json.JSONObject().put("k", key).put("v", value)
                    .put("ts", System.currentTimeMillis())
            )
            val trimmed = org.json.JSONArray()
            val from = maxOf(0, arr.length() - 100)
            for (i in from until arr.length()) arr.optJSONObject(i)?.let { trimmed.put(it) }
            prefsCache.edit().putString("pending_setting_events", trimmed.toString()).apply()
        } catch (_: Exception) {
        }
    }

    fun drainPendingSettingEvents(): List<Pair<String, String>> {
        return try {
            val raw = prefsCache.getString("pending_setting_events", "[]") ?: "[]"
            prefsCache.edit().remove("pending_setting_events").apply()
            val arr = org.json.JSONArray(raw)
            val out = mutableListOf<Pair<String, String>>()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val k = o.optString("k"); val v = o.optString("v")
                if (k.isNotBlank()) out.add(k to v)
            }
            out
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun computeStableInstallId(context: Context): String? {
        return try {
            val androidId = android.provider.Settings.Secure.getString(
                context.contentResolver, android.provider.Settings.Secure.ANDROID_ID
            )
            if (androidId.isNullOrBlank()) return null
            val digest = java.security.MessageDigest.getInstance("SHA-256")
                .digest(("solver-install:" + androidId).toByteArray(Charsets.UTF_8))
            val hex = digest.joinToString("") {
                (it.toInt() and 0xff).toString(16).padStart(2, '0')
            }.take(32)
            hex.substring(0, 8) + "-" + hex.substring(8, 12) + "-" +
                hex.substring(12, 16) + "-" + hex.substring(16, 20) + "-" + hex.substring(20, 32)
        } catch (_: Exception) {
            null
        }
    }

    fun init(context: Context) {
        prefsCache = prefs(context)
        // First-run onboarding is only for genuinely new installs. Decide once
        // (and persist the decision) before the defaults below add their own
        // keys, so an update of an existing install never resets anything or
        // shows onboarding again.
        if (!prefsCache.contains(OnboardingState.PREF_KEY)) {
            val existingUser = OnboardingState.looksLikeExistingInstall(prefsCache.all.keys)
            val edit = prefsCache.edit().putBoolean(OnboardingState.PREF_KEY, existingUser)
            if (!existingUser && !prefsCache.contains("theme_mode")) {
                // New users start in the dark theme; existing installs keep their saved choice.
                edit.putString("theme_mode", "dark").putBoolean("theme_dark", true)
            }
            edit.apply()
        }
        // The purple redesign keeps the classic light/dark/system themes;
        // map values from removed experimental theme options back safely.
        val savedTheme = prefsCache.getString("theme_mode", null)
        if (savedTheme == "amoled") {
            prefsCache.edit().putString("theme_mode", "dark").putBoolean("theme_dark", true).apply()
        } else if (savedTheme == "paper" || savedTheme == "graphite") {
            prefsCache.edit().putString("theme_mode", "light").putBoolean("theme_dark", false).apply()
        }
        stableInstallId = computeStableInstallId(context)
        // Stable id survives reinstall (same signing key): Android ID is hashed
        // locally and never sent raw. Existing random ids migrate once and are
        // merged on the server via the pending legacy id below.
        val existingInstallId = prefsCache.getString("install_id", null)
        if (existingInstallId != null && stableInstallId != null && existingInstallId != stableInstallId) {
            prefsCache.edit()
                .putString("install_id", stableInstallId)
                .putString("install_id_legacy", existingInstallId)
                .apply()
        }
        // One-time defaults for updated installs.
        if (!prefsCache.contains("bubble_size_v2")) {
            prefsCache.edit()
                .putInt("bubble_dp", 50)
                .putBoolean("bubble_size_v2", true)
                .apply()
        }
        if (!prefsCache.contains("explanation_v2")) {
            prefsCache.edit()
                .putBoolean("show_explanation", false)
                .putBoolean("explanation_v2", true)
                .apply()
        }
        if (!prefsCache.contains("mode_v2")) {
            prefsCache.edit()
                .putInt("mode", AssistMode.AUTO.ordinal)
                .putBoolean("mode_v2", true)
                .apply()
        }
        if (!prefsCache.contains("card_autopos_v3")) {
            prefsCache.edit()
                .putInt("answer_card_x", -1)
                .putInt("answer_card_y", -1)
                .putBoolean("card_autopos_v3", true)
                .apply()
        }
        migrateOwnProviderPrefs()
        if (!prefsCache.contains("card_autopos_v2")) {
            // Card position is now chosen automatically (avoiding answers);
            // drop any previously dragged manual position once.
            prefsCache.edit()
                .putInt("answer_card_x", -1)
                .putInt("answer_card_y", -1)
                .putBoolean("card_autopos_v2", true)
                .apply()
        }
        settingsReady = true
    }

    var showExplanation: Boolean
        get() = prefsCache.getBoolean("show_explanation", false)
        set(value) {
            prefsCache.edit().putBoolean("show_explanation", value).apply()
            recordSettingChange("show_explanation", value.toString())
        }

    var vibration: Boolean
        get() = prefsCache.getBoolean("vibration", true)
        set(value) {
            prefsCache.edit().putBoolean("vibration", value).apply()
            recordSettingChange("vibration", value.toString())
        }

    var bubbleSizeDp: Int
        get() = prefsCache.getInt("bubble_dp", 50).coerceIn(40, 76)
        set(value) {
            val v = value.coerceIn(40, 76)
            prefsCache.edit().putInt("bubble_dp", v).apply()
            recordSettingChange("bubble_dp", v.toString())
        }

    /** "uk" or "en" */
    var answerLanguage: String
        get() = prefsCache.getString("answer_lang", "uk") ?: "uk"
        set(value) {
            prefsCache.edit().putString("answer_lang", value).apply()
            recordSettingChange("answer_lang", value)
        }

    var serviceRunning: Boolean
        get() = prefsCache.getBoolean("service_running", false)
        set(value) = prefsCache.edit().putBoolean("service_running", value).apply()

    var userKeysRaw: String
        get() = prefsCache.getString("user_keys", "") ?: ""
        set(value) = prefsCache.edit().putString("user_keys", value).apply()

    var userSearchKey: String
        get() = prefsCache.getString("user_search_key", "") ?: ""
        set(value) = prefsCache.edit().putString("user_search_key", value).apply()

    var keyIndex: Int
        get() = prefsCache.getInt("key_index", 0)
        set(value) = prefsCache.edit().putInt("key_index", value).apply()

    // --- Own API key (BYOK), stored only on this device ---

    /**
     * There is no shared server pool anymore: the app always answers through
     * the user's own provider. "gemini" is the default preset; "custom" is an
     * arbitrary OpenAI-compatible API.
     */
    var ownProvider: String
        get() = OwnProviders.byId(
            prefsCache.getString("own_provider", OwnProviders.DEFAULT_ID) ?: OwnProviders.DEFAULT_ID
        ).id
        set(value) {
            val id = OwnProviders.byId(value).id
            prefsCache.edit().putString("own_provider", id).apply()
            recordSettingChange("own_provider", id)
        }

    /**
     * Older builds had a "server" option and a DeepSeek preset that no longer
     * exists. Keep a user's DeepSeek key by moving it into the custom preset;
     * "server"/unknown values become the default Gemini preset. Runs once.
     */
    private fun migrateOwnProviderPrefs() {
        val saved = prefsCache.getString("own_provider", "") ?: ""
        if (saved.isBlank()) {
            prefsCache.edit().putString("own_provider", OwnProviders.DEFAULT_ID).apply()
            return
        }
        if (saved == "deepseek") {
            val key = prefsCache.getString("own_key_deepseek", "") ?: ""
            val model = prefsCache.getString("own_model_deepseek", "") ?: ""
            val base = prefsCache.getString("own_base_deepseek", "") ?: ""
            prefsCache.edit()
                .putString("own_provider", OwnProviders.CUSTOM)
                .putString("own_key_custom", key)
                .putString("own_model_custom", model.ifBlank { "deepseek-chat" })
                .putString("own_base_custom", base.ifBlank { "https://api.deepseek.com/v1" })
                .apply()
            return
        }
        if (saved == "openai") {
            val key = prefsCache.getString("own_key_openai", "") ?: ""
            val model = prefsCache.getString("own_model_openai", "") ?: ""
            val base = prefsCache.getString("own_base_openai", "") ?: ""
            prefsCache.edit()
                .putString("own_provider", OwnProviders.CUSTOM)
                .putString("own_key_custom", key)
                .putString("own_model_custom", model.ifBlank { "gpt-4o-mini" })
                .putString("own_base_custom", base.ifBlank { "https://api.openai.com/v1" })
                .apply()
            return
        }
        if (saved == "server" || OwnProviders.byId(saved).id != saved) {
            prefsCache.edit().putString("own_provider", OwnProviders.DEFAULT_ID).apply()
        }
    }

    private fun providerPrefKey(prefix: String, provider: String): String =
        prefix + "_" + OwnProviders.byId(provider).id

    private fun ownKeysPrefKey(provider: String): String =
        providerPrefKey("own_keys", provider)

    /**
     * All API keys the user added for a provider, in order. Migrates the old
     * single-key preference (`own_key_<provider>`) on the fly.
     */
    fun ownKeys(provider: String): List<String> {
        val raw = prefsCache.getString(ownKeysPrefKey(provider), null)
        if (raw != null) {
            return try {
                val arr = JSONArray(raw)
                buildList {
                    for (i in 0 until arr.length()) {
                        val k = arr.optString(i, "").trim()
                        if (k.isNotBlank() && !contains(k)) add(k)
                    }
                }
            } catch (_: Exception) {
                emptyList()
            }
        }
        val legacy = prefsCache.getString(providerPrefKey("own_key", provider), "")?.trim().orEmpty()
        return if (legacy.isNotBlank()) listOf(legacy) else emptyList()
    }

    fun setOwnKeys(provider: String, keys: List<String>) {
        val clean = keys.map { it.trim() }.filter { it.isNotBlank() }.distinct()
        val arr = JSONArray()
        clean.forEach { arr.put(it) }
        prefsCache.edit().putString(ownKeysPrefKey(provider), arr.toString()).apply()
        // Keep the legacy single-key slot as the first key for older helpers.
        if (clean.isNotEmpty()) {
            prefsCache.edit().putString(providerPrefKey("own_key", provider), clean.first()).apply()
        } else {
            prefsCache.edit().remove(providerPrefKey("own_key", provider)).apply()
        }
        clearOwnProviderPauses(provider)
    }

    /** Adds one or several keys pasted as text (newline/comma/semicolon separated). */
    fun addOwnKeys(provider: String, raw: String): Int {
        val parts = raw.split('\n', ',', ';')
            .map { it.trim() }
            .filter { it.length >= 8 && !PromoClient.looksLikePromoCode(it) }
        if (parts.isEmpty()) return 0
        val current = ownKeys(provider).toMutableList()
        var added = 0
        parts.forEach { k -> if (!current.contains(k)) { current.add(k); added++ } }
        if (added > 0) setOwnKeys(provider, current)
        return added
    }

    /** Old single-key API: replaces the key list with one key. */
    fun ownKey(provider: String): String = ownKeys(provider).firstOrNull().orEmpty()

    fun setOwnKey(provider: String, value: String) {
        if (value.trim().isBlank()) setOwnKeys(provider, emptyList()) else setOwnKeys(provider, listOf(value.trim()))
    }

    fun ownModel(provider: String): String {
        val preset = OwnProviders.byId(provider)
        val saved = prefsCache.getString(providerPrefKey("own_model", provider), null)
            ?.takeIf { it.isNotBlank() } ?: preset.model
        val migrated = OwnProviders.migrateModelId(preset.id, saved)
        if (migrated != saved) {
            prefsCache.edit().putString(providerPrefKey("own_model", preset.id), migrated).apply()
        }
        return migrated
    }

    fun setOwnModel(provider: String, value: String) {
        prefsCache.edit().putString(providerPrefKey("own_model", provider), value.trim()).apply()
    }

    /**
     * Ready presets always use their official endpoint. Only the custom
     * provider needs a user-entered base URL.
     */
    fun ownBaseUrl(provider: String): String {
        val preset = OwnProviders.byId(provider)
        if (!OwnProviders.isCustom(preset.id)) return preset.baseUrl
        val raw = prefsCache.getString(providerPrefKey("own_base", provider), null)
            ?.takeIf { it.isNotBlank() } ?: preset.baseUrl
        return OwnProviders.normalizeCustomBaseUrl(raw)
    }

    fun setOwnBaseUrl(provider: String, value: String) {
        val cleaned = if (OwnProviders.isCustom(provider)) {
            OwnProviders.normalizeCustomBaseUrl(value)
        } else value.trim()
        prefsCache.edit().putString(providerPrefKey("own_base", provider), cleaned).apply()
    }

    /** Returns null when no usable own key is configured yet. */
    fun ownProviderConfig(): OwnProviderConfig? {
        val preset = OwnProviders.byId(ownProvider)
        val keys = ownKeys(preset.id).map { it.trim() }.filter { it.isNotBlank() }
        val key = keys.firstOrNull().orEmpty()
        val model = ownModel(preset.id).trim()
        val base = ownBaseUrl(preset.id).trim().trimEnd('/')
        if (key.isBlank() || model.isBlank()) return null
        if (!base.startsWith("https://")) return null
        return OwnProviderConfig(
            id = preset.id,
            label = preset.label,
            baseUrl = base,
            model = model,
            key = key,
            providerCode = preset.providerCode,
            keys = keys
        )
    }

    fun hasOwnProvider(): Boolean = ownProviderConfig() != null

    // --- Optional Exa web search (own key, stored only on this device) ---

    /**
     * The user's own Exa API key. Never included in telemetry/settings events
     * (so recordSettingChange must not be called for it) and never sent to
     * the Solver backend; only direct requests go to api.exa.ai.
     */
    var exaKey: String
        get() = prefsCache.getString("exa_key", "")?.trim().orEmpty()
        set(value) {
            val clean = value.trim()
            val edit = prefsCache.edit()
            if (clean.isBlank()) edit.remove("exa_key") else edit.putString("exa_key", clean)
            edit.apply()
        }

    fun hasExaKey(): Boolean = exaKey.isNotBlank()

    /** Verify every answer with Exa automatically (off = Exa is not used). */
    var exaAutoVerify: Boolean
        get() = prefsCache.getBoolean("exa_auto_verify", false)
        set(value) {
            prefsCache.edit().putBoolean("exa_auto_verify", value).apply()
            recordSettingChange("exa_auto_verify", value.toString())
        }

    // --- Premium promo access (one-time code, server-enforced entitlement) ---

    /**
     * Cached premium expiry (epoch ms) for this install. Written after promo
     * redemption and refreshed from `/api/config`; the server stays the source
     * of truth and enforces the entitlement on every premium solve.
     */
    var premiumUntilMs: Long
        get() = prefsCache.getLong("premium_until_ms", 0L)
        set(value) = prefsCache.edit().putLong("premium_until_ms", value.coerceAtLeast(0L)).apply()

    fun hasActivePremium(nowMs: Long = System.currentTimeMillis()): Boolean =
        premiumUntilMs > nowMs

    // --- Local free-quota tracking (per provider, per provider-local day) ---

    private fun quotaPrefKey(provider: String, model: String): String =
        "quota_" + OwnProviders.byId(provider).id + "_" + model.hashCode()

    /**
     * Daily request counter paid by the app for a provider/model. The day key
     * follows the provider's own reset timezone (Gemini: Pacific,
     * Groq/OpenRouter: UTC), so the counter starts from zero exactly when the
     * provider's limit does.
     */
    private fun loadQuota(provider: String, model: String): Pair<String, Int> {
        val saved = prefsCache.getString(quotaPrefKey(provider, model), "") ?: ""
        val today = OwnProviders.quotaDayKey(provider)
        val parts = saved.split('|')
        val day = parts.getOrNull(0) ?: ""
        val used = parts.getOrNull(1)?.toIntOrNull() ?: 0
        return if (day == today) day to used else today to 0
    }

    fun ownUsedToday(provider: String, model: String): Int = loadQuota(provider, model).second

    fun ownMarkRequest(provider: String, model: String) {
        try {
            val (day, used) = loadQuota(provider, model)
            prefsCache.edit().putString(quotaPrefKey(provider, model), "$day|${used + 1}").apply()
        } catch (_: Exception) {
        }
    }

    fun ownResetUsed(provider: String, model: String) {
        prefsCache.edit().remove(quotaPrefKey(provider, model)).apply()
    }

    /** Last successful response time per provider (for "відповіла о HH:mm"). */
    private fun lastModelOkKey(provider: String, model: String): String =
        "last_ok_" + OwnProviders.byId(provider).id + "_" + model.hashCode()

    fun ownLastAnswerMs(provider: String, model: String): Long =
        prefsCache.getLong(lastModelOkKey(provider, model), 0L)

    fun setOwnLastAnswerMs(provider: String, model: String, value: Long) {
        prefsCache.edit().putLong(lastModelOkKey(provider, model), value).apply()
    }

    /**
     * Live remaining quota reported by the provider itself (OpenRouter
     * `/api/v1/key` → `free_model_daily_requests`). Stored per key hash so a
     * different key never shows another key's counter.
     */
    private fun liveQuotaKey(provider: String, key: String): String =
        "live_quota_" + OwnProviders.byId(provider).id + "_" + key.hashCode()

    fun ownLiveQuota(provider: String, key: String): OwnQuota? {
        val raw = prefsCache.getString(liveQuotaKey(provider, key), "") ?: ""
        val parts = raw.split('|')
        if (parts.size < 4) return null
        val used = parts[0].toIntOrNull() ?: return null
        val limit = parts[1].toIntOrNull() ?: return null
        val remaining = parts[2].toIntOrNull() ?: return null
        val at = parts[3].toLongOrNull() ?: 0L
        if (System.currentTimeMillis() - at > 30 * 60 * 1000L) return null
        return OwnQuota(used = used, limit = limit, remaining = remaining)
    }

    fun setOwnLiveQuota(provider: String, key: String, q: OwnQuota) {
        prefsCache.edit().putString(
            liveQuotaKey(provider, key),
            "${q.used}|${q.limit}|${q.remaining}|${System.currentTimeMillis()}"
        ).apply()
    }

    fun ownLiveQuotaAtMs(provider: String, key: String): Long {
        val raw = prefsCache.getString(liveQuotaKey(provider, key), "") ?: ""
        return raw.split('|').getOrNull(3)?.toLongOrNull() ?: 0L
    }

    // --- Per-key/model request limit pause ---

    /** provider | key hash | model hash → epoch ms until which this pair is paused. */
    private fun pausePrefKey(provider: String, key: String, model: String): String =
        "model_paused_" + OwnProviders.byId(provider).id + "_" + key.hashCode() + "_" + model.hashCode()

    fun ownModelPausedUntil(provider: String, key: String, model: String): Long =
        prefsCache.getLong(pausePrefKey(provider, key, model), 0L)

    fun setOwnModelPausedUntil(provider: String, key: String, model: String, untilMs: Long) {
        prefsCache.edit().putLong(pausePrefKey(provider, key, model), untilMs).apply()
    }

    fun clearOwnModelPause(provider: String, key: String, model: String) {
        prefsCache.edit().remove(pausePrefKey(provider, key, model)).apply()
    }

    /** Per-key pause (e.g. 401 invalid key or OpenRouter free daily limit hit). */
    private fun keyPausePrefKey(provider: String, key: String): String =
        "key_paused_" + OwnProviders.byId(provider).id + "_" + key.hashCode()

    fun ownKeyPausedUntil(provider: String, key: String): Long =
        prefsCache.getLong(keyPausePrefKey(provider, key), 0L)

    fun setOwnKeyPausedUntil(provider: String, key: String, untilMs: Long) {
        prefsCache.edit().putLong(keyPausePrefKey(provider, key), untilMs).apply()
    }

    fun clearOwnKeyPause(provider: String, key: String) {
        prefsCache.edit().remove(keyPausePrefKey(provider, key)).apply()
    }

    /** Clears all pause timestamps for a provider (used after editing its keys). */
    fun clearOwnProviderPauses(provider: String) {
        try {
            val id = OwnProviders.byId(provider).id
            val prefs = prefsCache
            val toRemove = prefs.all.keys.filter {
                it.startsWith("model_paused_${id}_") || it.startsWith("key_paused_${id}_")
            }
            if (toRemove.isNotEmpty()) {
                val edit = prefs.edit()
                toRemove.forEach { edit.remove(it) }
                edit.apply()
            }
        } catch (_: Exception) {
        }
    }

    var themeDark: Boolean
        get() = prefsCache.getBoolean("theme_dark", false)
        set(value) = prefsCache.edit().putBoolean("theme_dark", value).apply()

    /**
     * Lightweight "liquid glass" visual style (translucent card fills, soft
     * specular sheen and gradient rims). Purely visual; turning it off restores
     * the standard solid surfaces everywhere without touching other settings.
     */
    var glassEffect: Boolean
        get() = prefsCache.getBoolean("glass_effect", true)
        set(value) {
            prefsCache.edit().putBoolean("glass_effect", value).apply()
            recordSettingChange("glass_effect", value.toString())
        }

    /** Subtle snowfall in the app background; off removes it completely. */
    var snowEffect: Boolean
        get() = prefsCache.getBoolean("snow_effect", true)
        set(value) {
            prefsCache.edit().putBoolean("snow_effect", value).apply()
            recordSettingChange("snow_effect", value.toString())
        }

    /** True once first-run onboarding was finished/skipped (or migrated for old installs in init). */
    var onboardingCompleted: Boolean
        get() = prefsCache.getBoolean(OnboardingState.PREF_KEY, false)
        set(value) {
            prefsCache.edit().putBoolean(OnboardingState.PREF_KEY, value).apply()
        }

    var bubbleAlpha: Float
        get() = prefsCache.getFloat("bubble_alpha", 1f).coerceIn(0.25f, 1f)
        set(value) {
            val v = value.coerceIn(0.25f, 1f)
            prefsCache.edit().putFloat("bubble_alpha", v).apply()
            recordSettingChange("bubble_alpha", "%.2f".format(v))
        }

    /** "light", "dark" or "system" (migrates from the old boolean toggle). */
    var themeMode: String
        get() = prefsCache.getString("theme_mode", null)
            ?: if (prefsCache.getBoolean("theme_dark", false)) "dark" else "light"
        set(value) {
            prefsCache.edit()
                .putString("theme_mode", value)
                .putBoolean("theme_dark", value == "dark")
                .apply()
            recordSettingChange("theme_mode", value)
        }

    // --- Question cache: same question later answers instantly + stably ---

    fun cacheGet(normalizedQuestion: String): org.json.JSONArray? {
        val raw = prefsCache.getString("question_cache", null) ?: return null
        return try {
            val arr = org.json.JSONArray(raw)
            for (i in 0 until arr.length()) {
                val entry = arr.optJSONObject(i) ?: continue
                if (entry.optString("q") == normalizedQuestion) {
                    return entry.optJSONArray("items")
                }
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    fun cachePut(normalizedQuestion: String, items: List<CorrectAnswer>) {
        if (normalizedQuestion.isBlank() || items.isEmpty()) return
        // An answer without option text cannot be verified against the next
        // screen (e.g. a letter-only reply on a page with unlabeled options).
        // Caching it would replay that letter on every later question.
        if (items.any { it.text.isBlank() || it.textInferred }) return
        try {
            val existingRaw = prefsCache.getString("question_cache", "[]") ?: "[]"
            val arr = org.json.JSONArray(existingRaw)
            val kept = org.json.JSONArray()
            for (i in 0 until arr.length()) {
                val entry = arr.optJSONObject(i) ?: continue
                if (entry.optString("q") != normalizedQuestion) kept.put(entry)
            }
            val itemsArr = org.json.JSONArray()
            items.forEach { a ->
                itemsArr.put(
                    org.json.JSONObject()
                        .put("t", a.text)
                        .put("l", a.letter)
                        .put("i", a.isInput)
                )
            }
            kept.put(
                org.json.JSONObject()
                    .put("q", normalizedQuestion)
                    .put("items", itemsArr)
            )
            // Cap at the newest 200 entries.
            var toWrite = kept
            while (toWrite.length() > 200) {
                val trimmed = org.json.JSONArray()
                for (i in 1 until toWrite.length()) trimmed.put(toWrite.optJSONObject(i))
                toWrite = trimmed
            }
            prefsCache.edit().putString("question_cache", toWrite.toString()).apply()
        } catch (_: Exception) {
        }
    }

    /** Filming mode: one fast streaming request, letter in the bubble. */
    var videoMode: Boolean
        get() = prefsCache.getBoolean("video_mode", false)
        set(value) {
            prefsCache.edit().putBoolean("video_mode", value).apply()
            recordSettingChange("video_mode", value.toString())
        }

    /** Stealth: tiny faint bubble, no pill, dimmed card, no vibration. */
    var stealthMode: Boolean
        get() = prefsCache.getBoolean("stealth_mode", false)
        set(value) {
            prefsCache.edit().putBoolean("stealth_mode", value).apply()
            recordSettingChange("stealth_mode", value.toString())
        }

    /** App icon variant 0..5 (dark/coral/blue/green/violet/white). */
    var appIcon: Int
        get() = prefsCache.getInt("app_icon", 0).coerceIn(0, 5)
        set(value) {
            val v = value.coerceIn(0, 5)
            prefsCache.edit().putInt("app_icon", v).apply()
            recordSettingChange("app_icon", v.toString())
        }

    /** Bubble color scheme index 0..4 (coral/blue/green/violet/mono). */
    /** Double tap on the floating button fades it almost invisible; another double tap restores it. */
    var doubleTapHide: Boolean
        get() = prefsCache.getBoolean("double_tap_hide", true)
        set(value) {
            prefsCache.edit().putBoolean("double_tap_hide", value).apply()
            recordSettingChange("double_tap_hide", value.toString())
        }

    /** Long-press on the floating button copies the latest text answer to the clipboard. */
    var copyAnswerOnLongPress: Boolean
        get() = prefsCache.getBoolean("copy_answer_long_press", false)
        set(value) {
            prefsCache.edit().putBoolean("copy_answer_long_press", value).apply()
            recordSettingChange("copy_answer_long_press", value.toString())
        }

    var installDateMs: Long
        get() {
            val existing = prefsCache.getLong("install_date", 0L)
            if (existing > 0) return existing
            val now = System.currentTimeMillis()
            prefsCache.edit().putLong("install_date", now).apply()
            return now
        }
        set(value) = prefsCache.edit().putLong("install_date", value).apply()

    fun keyUsageCounts(): List<Int> =
        (0..4).map { prefsCache.getInt("key_usage_$it", 0) }

    var lastAnswerMs: Long
        get() = prefsCache.getLong("last_answer_ms", 0L)
        set(value) = prefsCache.edit().putLong("last_answer_ms", value).apply()

    /** One-time funnel milestones (overlay allowed, assistant started...). */
    fun funnelDone(step: String): Boolean =
        prefsCache.getBoolean("funnel_$step", false)

    fun markFunnelDone(step: String) {
        prefsCache.edit().putBoolean("funnel_$step", true).apply()
    }

    /**
     * Custom filming answer sequence (letter per question, by tap order).
     * Stored comma-joined with blanks for unanswered slots; defaults to the
     * built-in preset letters until the user edits them.
     */
    var filmingCustom: List<String>
        get() {
            val raw = prefsCache.getString("filming_custom", null)
                ?: return PresetAnswers.filming8.map { it.letter }
            if (raw.isBlank()) return emptyList()
            return raw.split(",")
        }
        set(value) = prefsCache.edit().putString("filming_custom", value.joinToString(",")).apply()

    /** "card" (default) or "button" — where a single short answer is shown. */
    var answerOutput: String
        get() = prefsCache.getString("answer_output", "card") ?: "card"
        set(value) = prefsCache.edit().putString("answer_output", value).apply()

    /**
     * Seconds to keep an answer visible (card and button pill); 0 = never
     * auto-hide — the card stays until the close button is tapped and the
     * bubble answer stays until the button is tapped again.
     */
    var answerHoldSec: Int
        get() {
            val v = prefsCache.getInt("answer_hold_sec", 0)
            return if (v == 5 || v == 10 || v == 15) v else 0
        }
        set(value) {
            val v = if (value == 5 || value == 10 || value == 15) value else 0
            prefsCache.edit().putInt("answer_hold_sec", v).apply()
            recordSettingChange("answer_hold_sec", v.toString())
        }

    /**
     * Answer card size: "compact" (default, smallest footprint), "normal"
     * or "large". See [AnswerCardMetrics].
     */
    var answerCardSize: String
        get() = prefsCache.getString("answer_card_size", AnswerCardMetrics.COMPACT)
            ?: AnswerCardMetrics.COMPACT
        set(value) {
            prefsCache.edit().putString("answer_card_size", value).apply()
            recordSettingChange("answer_card_size", value)
        }

    /** "bottom" (default), "top" or "center" — preset position of the answer card. */
    var answerCardPosition: String
        get() = prefsCache.getString("answer_card_pos", "bottom") ?: "bottom"
        set(value) = prefsCache.edit().putString("answer_card_pos", value).apply()

    /** Free-dragged card position on screen, -1 = use preset position. */
    var answerCardX: Int
        get() = prefsCache.getInt("answer_card_x", -1)
        set(value) = prefsCache.edit().putInt("answer_card_x", value).apply()

    var answerCardY: Int
        get() = prefsCache.getInt("answer_card_y", -1)
        set(value) = prefsCache.edit().putInt("answer_card_y", value).apply()

    fun resetAnswerCardPosition(preset: String) {
        answerCardPosition = preset
        answerCardX = -1
        answerCardY = -1
    }

    fun parseKeys(raw: String): List<String> =
        raw.split('\n', ',', ';').map { it.trim() }.filter { it.isNotBlank() }

    // --- Anonymous usage statistics (per-install counters; stable id per device) ---

    fun hasInstallId(): Boolean = prefsCache.contains("install_id")

    var installId: String
        get() {
            val existing = prefsCache.getString("install_id", null)
            if (existing != null) return existing
            val generated = stableInstallId ?: java.util.UUID.randomUUID().toString()
            prefsCache.edit().putString("install_id", generated).apply()
            return generated
        }
        set(value) = prefsCache.edit().putString("install_id", value).apply()

    val pendingLegacyInstallId: String
        get() = prefsCache.getString("install_id_legacy", "") ?: ""

    fun clearLegacyInstallId(id: String) {
        if (id.isNotBlank() && prefsCache.getString("install_id_legacy", "") == id) {
            prefsCache.edit().remove("install_id_legacy").apply()
        }
    }

    var launchCount: Int
        get() = prefsCache.getInt("launch_count", 0)
        set(value) = prefsCache.edit().putInt("launch_count", value).apply()

    var answerCount: Int
        get() = prefsCache.getInt("answer_count", 0)
        set(value) = prefsCache.edit().putInt("answer_count", value).apply()

    var lastLaunchSentDate: String
        get() = prefsCache.getString("last_launch_sent", "") ?: ""
        set(value) = prefsCache.edit().putString("last_launch_sent", value).apply()

    fun recordLaunch(): Int {
        val next = launchCount + 1
        launchCount = next
        return next
    }

    /** Answers given today (local date); resets automatically. */
    fun todayAnswerCount(): Int {
        val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        return if (prefsCache.getString("answers_date", "") == today) {
            prefsCache.getInt("answers_today", 0)
        } else {
            0
        }
    }

    fun recordAnswer(keyIndex: Int): Int {
        val total = answerCount + 1
        answerCount = total
        lastAnswerMs = System.currentTimeMillis()
        val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val todayCount = if (prefsCache.getString("answers_date", "") == today) {
            prefsCache.getInt("answers_today", 0) + 1
        } else {
            1
        }
        prefsCache.edit()
            .putString("answers_date", today)
            .putInt("answers_today", todayCount)
            .apply()
        // Legacy user keys use 0..7; provider codes from AiClient are 90..94.
        val usageBucket = when (keyIndex) {
            in 0..7 -> keyIndex
            in 90..94 -> keyIndex - 90
            else -> -1
        }
        if (usageBucket >= 0) {
            val k = "key_usage_$usageBucket"
            prefsCache.edit().putInt(k, prefsCache.getInt(k, 0) + 1).apply()
        }
        return total
    }

    fun nextKeyIndex(size: Int): Int {
        if (size <= 0) return 0
        val next = (keyIndex + 1) % size
        keyIndex = next
        return next
    }

    fun saveHistory(item: HistoryItem) {
        val list = loadHistory().toMutableList()
        list.add(0, item)
        writeHistory(list.take(20))
    }

    private fun writeHistory(list: List<HistoryItem>) {
        val arr = JSONArray()
        list.forEach { h ->
            arr.put(
                JSONObject()
                    .put("t", h.timeMs)
                    .put("q", h.question)
                    .put("a", h.answer)
                    .put("e", h.explanation)
            )
        }
        prefsCache.edit().putString("history", arr.toString()).apply()
    }

    fun loadHistory(): List<HistoryItem> {
        val raw = prefsCache.getString("history", null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                HistoryItem(
                    timeMs = o.optLong("t", 0L),
                    question = o.optString("q", ""),
                    answer = o.optString("a", ""),
                    explanation = o.optString("e", "")
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun clearHistory() {
        prefsCache.edit().remove("history").apply()
    }
}
