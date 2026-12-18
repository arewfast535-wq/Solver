package com.testhelper.app

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * One-time premium promo codes (SOLVER-XXXX-XXXX-XXXX). The code is pasted
 * into the same field where a provider API key is normally added; only the
 * code itself is sent to the stats backend (provider keys never leave the
 * device). Redemption is bound to the stable install id and grants premium
 * server-pool answers for the code's duration.
 */
object PromoClient {

    data class RedeemResult(
        val ok: Boolean,
        val message: String,
        val premiumUntil: Long = 0L,
        val daysLeft: Int = 0,
        val already: Boolean = false,
        val extended: Boolean = false
    )

    private const val PREFIX = "SOLVER"
    private val KYIV_TZ = TimeZone.getTimeZone("Europe/Kyiv")

    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun userAgent(): String = "Solver/${BuildConfig.VERSION_NAME} (Android)"

    private fun normalize(raw: String): String =
        raw.trim().uppercase().replace(Regex("[^A-Z0-9]"), "")

    /** True when the input is meant as a promo code, not a provider API key. */
    fun looksLikePromoCode(raw: String): Boolean {
        val norm = normalize(raw)
        return norm.length >= PREFIX.length && norm.startsWith(PREFIX)
    }

    /** Canonical display form SOLVER-XXXX-XXXX-XXXX (or empty when blank). */
    fun formatCode(raw: String): String {
        val norm = normalize(raw)
        if (norm.isEmpty()) return ""
        val body = if (norm.startsWith(PREFIX)) norm.removePrefix(PREFIX) else norm
        if (body.isEmpty()) return PREFIX
        return PREFIX + "-" + body.chunked(4).joinToString("-")
    }

    fun daysLeft(untilMs: Long, nowMs: Long = System.currentTimeMillis()): Int {
        val left = untilMs - nowMs
        if (left <= 0L) return 0
        return ((left + 86_399_999L) / 86_400_000L).toInt()
    }

    fun remainingText(untilMs: Long, nowMs: Long = System.currentTimeMillis()): String {
        val left = untilMs - nowMs
        if (left <= 0L) return "завершився"
        val days = left / 86_400_000L
        val hours = (left % 86_400_000L) / 3_600_000L
        val mins = (left % 3_600_000L) / 60_000L
        return when {
            days > 0 && hours > 0 -> "$days дн. $hours год"
            days > 0 -> "$days дн."
            hours > 0 && mins > 0 -> "$hours год $mins хв"
            hours > 0 -> "$hours год"
            else -> "${mins.coerceAtLeast(1)} хв"
        }
    }

    fun formatUntil(untilMs: Long): String {
        if (untilMs <= 0L) return ""
        val fmt = SimpleDateFormat("d MMMM yyyy, HH:mm", Locale("uk"))
        fmt.timeZone = KYIV_TZ
        return fmt.format(Date(untilMs))
    }

    /**
     * Redeems a promo code for this install (synchronous; call from IO).
     * Persists the returned premium expiry so the app can route answers
     * immediately, even before the next /api/config refresh.
     */
    fun redeem(rawCode: String): RedeemResult {
        val norm = normalize(rawCode)
        if (norm.length < PREFIX.length + 4) {
            return RedeemResult(false, "Введіть коректний промокод виду SOLVER-XXXX-XXXX-XXXX.")
        }
        val base = BuildConfig.STATS_URL.trim().trimEnd('/')
        if (base.isBlank()) {
            return RedeemResult(false, "Промокоди зараз недоступні. Перевірте інтернет і спробуйте ще раз.")
        }
        return try {
            val payload = JSONObject()
                .put("installId", SettingsStore.installId)
                .put("code", norm)
                .put("vc", BuildConfig.VERSION_CODE)
                .put("vn", BuildConfig.VERSION_NAME)
            val builder = Request.Builder()
                .url(base + "/api/promo/redeem")
                .header("Content-Type", "application/json")
                .header("User-Agent", userAgent())
                .post(payload.toString().toRequestBody(jsonMedia))
            val token = BuildConfig.STATS_TOKEN.trim()
            if (token.isNotBlank()) builder.header("X-Stats-Token", token)
            http.newCall(builder.build()).execute().use { response ->
                val text = response.body?.string().orEmpty()
                val root = try {
                    if (text.trimStart().startsWith("{")) JSONObject(text) else null
                } catch (_: Exception) {
                    null
                }
                if (response.isSuccessful && root != null && root.optBoolean("ok", false)) {
                    val until = root.optLong("premiumUntil", 0L)
                    val daysLeft = root.optInt("daysLeft", daysLeft(until))
                    val already = root.optBoolean("already", false)
                    val extended = root.optBoolean("extended", false)
                    val durationDays = root.optInt("durationDays", 30)
                    if (until > 0L) {
                        SettingsStore.premiumUntilMs = until
                    }
                    val untilText = formatUntil(until)
                    val message = when {
                        already -> "Цей промокод уже активовано. Преміум діє до $untilText" +
                            (if (daysLeft > 0) " (ще $daysLeft дн.)" else "") + "."
                        extended -> "Промокод активовано. Преміум продовжено до $untilText" +
                            (if (daysLeft > 0) " (ще $daysLeft дн.)" else "") + "."
                        else -> "Промокод активовано! Преміум на $durationDays дн. діє до $untilText" +
                            (if (daysLeft > 0) " (ще $daysLeft дн.)" else "") + "."
                    }
                    return RedeemResult(
                        ok = true,
                        message = message,
                        premiumUntil = until,
                        daysLeft = daysLeft,
                        already = already,
                        extended = extended
                    )
                }
                val code = root?.optString("code", "").orEmpty()
                val serverMsg = root?.optString("error", "").orEmpty()
                val message = when {
                    code == "not_found" -> "Промокод не знайдено. Перевірте код."
                    code == "used" -> "Цей промокод уже використано."
                    code == "revoked" -> "Цей промокод скасовано."
                    code == "invalid_code" -> "Введіть коректний промокод виду SOLVER-XXXX-XXXX-XXXX."
                    code == "install_required" -> serverMsg.ifBlank {
                        "Не вдалося визначити встановлення. Перезапустіть застосунок."
                    }
                    response.code == 403 && serverMsg.isNotBlank() -> serverMsg
                    response.code == 429 -> "Забагато спроб. Спробуйте за хвилину."
                    response.code == 401 -> "Сервіс тимчасово недоступний. Спробуйте пізніше."
                    serverMsg.isNotBlank() && serverMsg.length <= 240 &&
                        !serverMsg.trimStart().startsWith("{") -> serverMsg
                    else -> "Не вдалося активувати промокод. Перевірте інтернет і спробуйте ще раз."
                }
                RedeemResult(false, message)
            }
        } catch (_: Exception) {
            RedeemResult(false, "Немає з'єднання із сервером. Перевірте інтернет і спробуйте ще раз.")
        }
    }
}
