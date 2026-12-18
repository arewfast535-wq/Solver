package com.testhelper.app

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * Asks the owner's stats backend whether this install may use Solver:
 * global kill switch, per-install bans (with a reason shown to the user),
 * minimum supported version, and an optional per-install daily answer
 * limit (enforced locally against today's counter; the server-side proxy
 * stage will enforce it authoritatively later).
 *
 * Fail-open: without a cached block or a reachable backend the app keeps
 * working, so a backend outage never bricks everyone's assistant.
 * Older builds (<= 1.2.1) simply never call this — they cannot be gated.
 */
object GateChecker {

    data class Decision(
        val blocked: Boolean,
        val code: String = "",
        val message: String = "",
        val reason: String = "",
        val dailyLimit: Int = 0,
        val tgChannelUrl: String = "",
        val title: String = "",
        val showTelegram: Boolean = true,
        val allowLater: Boolean = false,
        val premiumActive: Boolean = false,
        val premiumUntil: Long = 0L
    )

    private const val PREFS = "gate_checker"

    private val http = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .build()

    private fun applyDailyLimit(decision: Decision): Decision {
        if (decision.blocked || decision.dailyLimit <= 0) return decision
        return if (SettingsStore.todayAnswerCount() >= decision.dailyLimit) {
            decision.copy(
                blocked = true,
                code = "daily_limit",
                title = "",
                message = "Вичерпано денний ліміт відповідей (${decision.dailyLimit}). Ліміт оновиться завтра.",
                allowLater = true
            )
        } else {
            decision
        }
    }

    fun cachedDecision(context: Context): Decision? {
        return try {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (!prefs.contains("checked_at_ms")) return null
            applyDailyLimit(
                Decision(
                    blocked = prefs.getBoolean("blocked", false),
                    code = prefs.getString("code", "") ?: "",
                    message = prefs.getString("message", "") ?: "",
                    reason = prefs.getString("reason", "") ?: "",
                    dailyLimit = prefs.getInt("daily_limit", 0),
                    tgChannelUrl = prefs.getString("tg_channel_url", "") ?: "",
                    title = prefs.getString("title", "") ?: "",
                    showTelegram = prefs.getBoolean("show_telegram", true),
                    allowLater = prefs.getBoolean("allow_later", false),
                    premiumActive = SettingsStore.hasActivePremium(),
                    premiumUntil = SettingsStore.premiumUntilMs
                )
            )
        } catch (_: Exception) {
            null
        }
    }

    fun cachedBlocked(context: Context): Boolean = cachedDecision(context)?.blocked == true

    fun checkAsync(context: Context, force: Boolean = false, onResult: (Decision) -> Unit) {
        val appContext = context.applicationContext
        val base = BuildConfig.STATS_URL.trim().trimEnd('/')
        if (base.isBlank()) {
            onResult(cachedDecision(appContext) ?: Decision(blocked = false))
            return
        }
        if (!force) {
            val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val last = prefs.getLong("checked_at_ms", 0L)
            if (last > 0 && System.currentTimeMillis() - last < 30_000L) {
                onResult(cachedDecision(appContext) ?: Decision(blocked = false))
                return
            }
        }
        Thread {
            var decision: Decision? = null
            try {
                val installId = SettingsStore.installId
                val url = base + "/api/config?installId=" +
                    URLEncoder.encode(installId, "UTF-8") +
                    "&vc=" + BuildConfig.VERSION_CODE +
                    "&vn=" + URLEncoder.encode(BuildConfig.VERSION_NAME, "UTF-8")
                val request = Request.Builder()
                    .url(url)
                    .header("User-Agent", "Solver/${BuildConfig.VERSION_NAME} (Android)")
                    .build()
                http.newCall(request).execute().use { response ->
                    val body = response.body?.string().orEmpty()
                    if (response.isSuccessful && body.isNotBlank()) {
                        val root = JSONObject(body)
                        val premiumUntil = if (root.has("premiumUntil")) {
                            root.optLong("premiumUntil", 0L)
                        } else {
                            // Older backend without premium fields: keep the local cache.
                            SettingsStore.premiumUntilMs
                        }
                        if (root.has("premiumUntil")) {
                            SettingsStore.premiumUntilMs = premiumUntil
                        }
                        decision = Decision(
                            blocked = root.optBoolean("blocked", false),
                            code = root.optString("code", ""),
                            message = root.optString("message", ""),
                            reason = root.optString("reason", ""),
                            dailyLimit = root.optInt("dailyLimit", 0),
                            tgChannelUrl = root.optString("tgChannelUrl", ""),
                            title = root.optString("title", ""),
                            showTelegram = root.optBoolean("showTelegram", true),
                            allowLater = root.optBoolean("allowLater", false),
                            premiumActive = premiumUntil > System.currentTimeMillis(),
                            premiumUntil = premiumUntil
                        )
                    }
                }
            } catch (_: Exception) {
                decision = null
            }
            val result = decision ?: cachedDecision(appContext) ?: Decision(blocked = false)
            if (decision != null) {
                try {
                    appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                        .putBoolean("blocked", result.blocked)
                        .putString("code", result.code)
                        .putString("message", result.message)
                        .putString("reason", result.reason)
                        .putInt("daily_limit", result.dailyLimit)
                        .putString("tg_channel_url", result.tgChannelUrl)
                        .putString("title", result.title)
                        .putBoolean("show_telegram", result.showTelegram)
                        .putBoolean("allow_later", result.allowLater)
                        .putLong("checked_at_ms", System.currentTimeMillis())
                        .apply()
                } catch (_: Exception) {
                }
            }
            onResult(applyDailyLimit(result))
        }.start()
    }
}
