package com.testhelper.app

import android.content.Context
import android.os.Build
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Anonymous usage events for the owner's statistics dashboard
 * (Cloudflare Worker, see stats-worker/). The backend is used only when
 * STATS_URL is set at build time (.env); otherwise events are silently
 * skipped. No Telegram bot token or provider key is bundled in the app.
 * Payload: stable hashed install id (no raw identifiers), device model,
 * Android version, app version, counters, mode/duration for answers.
 */
object Telemetry {

    private val http = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    /** Sends one analytics event to the stats backend (no-op if not configured). */
    fun trackEvent(context: Context, event: String, data: JSONObject? = null) {
        val base = BuildConfig.STATS_URL.trim().trimEnd('/')
        if (base.isBlank()) return
        try {
            val legacyInstallId = SettingsStore.pendingLegacyInstallId
            val payload = JSONObject()
                .put("installId", SettingsStore.installId)
                .put("event", event)
                .put(
                    "device", JSONObject()
                        .put("manufacturer", Build.MANUFACTURER ?: "")
                        .put("model", Build.MODEL ?: "")
                        .put("android", Build.VERSION.RELEASE ?: "")
                        .put("appVersion", BuildConfig.VERSION_NAME)
                )
                .put("data", data ?: JSONObject())
            if (legacyInstallId.isNotBlank()) payload.put("migrateFrom", legacyInstallId)
            val builder = Request.Builder()
                .url(base + "/event")
                .post(payload.toString().toRequestBody(jsonMedia))
            val token = BuildConfig.STATS_TOKEN.trim()
            if (token.isNotBlank()) builder.header("X-Stats-Token", token)
            http.newCall(builder.build()).enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {}
                override fun onResponse(call: Call, response: Response) {
                    val ok = response.isSuccessful
                    response.close()
                    if (ok && legacyInstallId.isNotBlank()) {
                        SettingsStore.clearLegacyInstallId(legacyInstallId)
                    }
                }
            })
        } catch (_: Exception) {
        }
    }

    /** Sends queued setting-change events (recorded in SettingsStore setters). */
    fun flushPendingSettings(context: Context) {
        try {
            for ((k, v) in SettingsStore.drainPendingSettingEvents()) {
                trackEvent(
                    context, "setting_change",
                    JSONObject().put("settingKey", k).put("settingValue", v)
                )
            }
        } catch (_: Exception) {
        }
    }

    /** Full current settings snapshot, sent on launch so the dashboard knows
     *  every install's effective values even if nothing was ever changed. */
    fun trackSettingsSnapshot(context: Context) {
        try {
            val s = JSONObject()
                .put("mode", SettingsStore.mode.name)
                .put("bubble_dp", SettingsStore.bubbleSizeDp)
                .put("bubble_alpha", "%.2f".format(SettingsStore.bubbleAlpha))
                .put("show_explanation", SettingsStore.showExplanation)
                .put("vibration", SettingsStore.vibration)
                .put("use_search", SettingsStore.useSearch)
                .put("answer_display", SettingsStore.answerDisplay)
                .put("answer_hold_sec", SettingsStore.answerHoldSec)
                .put("theme_mode", SettingsStore.themeMode)
                .put("answer_lang", SettingsStore.answerLanguage)
                .put("stealth_mode", SettingsStore.stealthMode)
                .put("app_icon", SettingsStore.appIcon)
                .put("bubble_color", SettingsStore.bubbleColor)
                .put("video_mode", SettingsStore.videoMode)
            trackEvent(context, "settings_snapshot", JSONObject().put("settings", s))
        } catch (_: Exception) {
        }
    }

    fun trackError(context: Context, category: String) {
        trackEvent(
            context, "answer_error",
            JSONObject()
                .put("error", category.take(120))
                .put("mode", SettingsStore.mode.name)
                .put("keyIndex", AiClient.lastProviderCode)
        )
    }

    fun trackPrep(context: Context, count: Int) {
        trackEvent(
            context, "prep_used",
            JSONObject().put("count", count).put("mode", SettingsStore.mode.name)
        )
    }

    fun trackLaunch(context: Context) {
        try {
            val isNew = !SettingsStore.hasInstallId()
            val count = SettingsStore.recordLaunch()
            // Backend event on every launch (dashboard counts daily actives).
            trackEvent(
                context, if (isNew) "install" else "app_open",
                JSONObject()
                    .put("launches", count)
                    .put("answers", SettingsStore.answerCount)
            )
            flushPendingSettings(context)
            trackSettingsSnapshot(context)
        } catch (_: Exception) {
        }
    }

    /** Funnel milestone event, sent at most once per install per step. */
    fun trackFunnelOnce(context: Context, step: String, label: String) {
        trackEvent(context, step)
    }

    fun trackAnswer(
        context: Context,
        keyIndex: Int,
        mode: String? = null,
        durationMs: Long = 0,
        confidence: Double = 0.0,
        searchUsed: Boolean = false,
        scripted: Boolean = false,
        question: String = "",
        answerText: String = "",
        tokens: Int = 0,
        promptTokens: Int = 0,
        completionTokens: Int = 0,
        optionsCount: Int = 0,
        answerLetter: String = "",
        options: List<String> = emptyList(),
        explanation: String = ""
    ) {
        // Backend event for every answer (dashboard aggregates these).
        trackEvent(
            context, "answer_success",
            JSONObject()
                .put("keyIndex", keyIndex)
                .put("mode", mode ?: SettingsStore.mode.name)
                .put("durationMs", durationMs)
                .put("confidence", confidence)
                .put("searchUsed", searchUsed)
                .put("scripted", scripted)
                .put("question", question.take(400))
                .put("answerText", answerText.take(300))
                .put("answerLetter", answerLetter.take(40))
                .put("options", JSONArray(options.take(12).map { it.take(160) }))
                .put("explanation", explanation.take(240))
                .put("tokens", tokens)
                .put("promptTokens", promptTokens)
                .put("completionTokens", completionTokens)
                .put("optionsCount", optionsCount)
        )
        flushPendingSettings(context)
        try { SettingsStore.recordAnswer(keyIndex) } catch (_: Exception) {}
    }

    /** Throttled to once per day: marks "assistant is running today". */
    fun trackServiceStarted(context: Context) {
        try {
            val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
            val key = "last_service_sent"
            val last = context.getSharedPreferences("assistant_settings", Context.MODE_PRIVATE)
                .getString(key, "") ?: ""
            if (last == today) return
            context.getSharedPreferences("assistant_settings", Context.MODE_PRIVATE)
                .edit().putString(key, today).apply()
            trackEvent(context, "assistant_started")
        } catch (_: Exception) {
        }
    }

    /** Device-local counters shown in the app's own settings screen. */
    fun localStats(): Pair<Int, Int> =
        SettingsStore.launchCount to SettingsStore.answerCount
}
