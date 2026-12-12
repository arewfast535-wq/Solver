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
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Anonymous usage events -> owner's Telegram chat via a bot.
 * No-op until TG_BOT_TOKEN / TG_CHAT_ID are provided at build time (.env).
 * Event payload: random install id (no personal data), device model,
 * Android version, launch/answer counters, API key index used.
 */
object Telemetry {

    private val http = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun deviceLine(): String =
        "${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}"

    fun trackLaunch(context: Context) {
        val token = BuildConfig.TG_BOT_TOKEN
        val chatId = BuildConfig.TG_CHAT_ID
        if (token.isBlank() || chatId.isBlank()) return
        try {
            val isNew = !SettingsStore.hasInstallId()
            val count = SettingsStore.recordLaunch()
            val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
            val shouldSend = isNew || SettingsStore.lastLaunchSentDate != today
            if (!shouldSend) return
            SettingsStore.lastLaunchSentDate = today
            val shortId = SettingsStore.installId.take(6)
            val text = if (isNew) {
                "Новая установка Solver\n" +
                    "install: $shortId\n${deviceLine()}\n" +
                    "Запуск #1 · ответов: 0"
            } else {
                val days = ((System.currentTimeMillis() - SettingsStore.installDateMs) / 86_400_000L)
                    .coerceAtLeast(0)
                val usages = SettingsStore.keyUsageCounts().joinToString(" · ")
                "Запуск #$count\ninstall: $shortId\n${deviceLine()}\n" +
                    "Всего ответов: ${SettingsStore.answerCount}\n" +
                    "Ключи (1/2/3/4): $usages\nС нами: $days дн."
            }
            sendAsync(token, chatId, text)
        } catch (_: Exception) {
        }
    }

    /** Funnel milestone, sent at most once per install per step. */
    fun trackFunnelOnce(context: Context, step: String, label: String) {
        val token = BuildConfig.TG_BOT_TOKEN
        val chatId = BuildConfig.TG_CHAT_ID
        if (token.isBlank() || chatId.isBlank()) return
        try {
            if (SettingsStore.funnelDone(step)) return
            SettingsStore.markFunnelDone(step)
            val text = "$label\n" +
                "install: ${SettingsStore.installId.take(6)}\n${deviceLine()}\n" +
                "Запусков: ${SettingsStore.launchCount} · Ответов: ${SettingsStore.answerCount}"
            sendAsync(token, chatId, text)
        } catch (_: Exception) {
        }
    }

    fun trackAnswer(context: Context, keyIndex: Int) {
        val token = BuildConfig.TG_BOT_TOKEN
        val chatId = BuildConfig.TG_CHAT_ID
        if (token.isBlank() || chatId.isBlank()) return
        try {
            val total = SettingsStore.recordAnswer(keyIndex)
            val keyLabel = if (keyIndex in 0..7) "ключ ${keyIndex + 1}" else "сценарий"
            val header = if (total == 1) "Первая победа! Использовал ответ #1 ($keyLabel)" else "Использовал ответ #$total ($keyLabel)"
            val text = "$header\n" +
                "install: ${SettingsStore.installId.take(6)}\n${deviceLine()}\n" +
                "Запусков: ${SettingsStore.launchCount}"
            sendAsync(token, chatId, text)
        } catch (_: Exception) {
        }
    }

    /** Throttled to once per day: marks "assistant is running today". */
    fun trackServiceStarted(context: Context) {
        val token = BuildConfig.TG_BOT_TOKEN
        val chatId = BuildConfig.TG_CHAT_ID
        if (token.isBlank() || chatId.isBlank()) return
        try {
            val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
            val key = "last_service_sent"
            val last = context.getSharedPreferences("assistant_settings", Context.MODE_PRIVATE)
                .getString(key, "") ?: ""
            if (last == today) return
            context.getSharedPreferences("assistant_settings", Context.MODE_PRIVATE)
                .edit().putString(key, today).apply()
            val text = "Помощник запущен\n" +
                "install: ${SettingsStore.installId.take(6)}\n${deviceLine()}\n" +
                "Запусков: ${SettingsStore.launchCount} · Ответов: ${SettingsStore.answerCount}"
            sendAsync(token, chatId, text)
        } catch (_: Exception) {
        }
    }

    /** Device-local counters shown in the app's own settings screen. */
    fun localStats(): Pair<Int, Int> =
        SettingsStore.launchCount to SettingsStore.answerCount

    private fun sendAsync(token: String, chatId: String, text: String) {
        try {
            val payload = JSONObject()
                .put("chat_id", chatId)
                .put("text", text)
                .put("disable_web_page_preview", true)
            val request = Request.Builder()
                .url("https://api.telegram.org/bot$token/sendMessage")
                .post(payload.toString().toRequestBody(jsonMedia))
                .build()
            http.newCall(request).enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                }

                override fun onResponse(call: Call, response: Response) {
                    response.close()
                }
            })
        } catch (_: Exception) {
        }
    }
}
