package com.testhelper.app

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Checks for app updates every 2h on app entry/resume and reports whether a
 * newer build should be offered. The owner's stats backend is asked first
 * (`/api/update`) so releases uploaded from the dashboard reach users directly;
 * the public GitHub release endpoint remains as a fallback when the backend is
 * unreachable or STATS_URL is not configured. Results are cached for 2h, failed
 * attempts retry after 10 min, a dismissed version is snoozed for 48h.
 *
 * The server can also control the dialog: title, notes, APK link, whether the
 * "Пізніше" button is shown, whether the Telegram button is shown (and which
 * URL it opens), and whether the home-screen banner appears.
 */
object UpdateChecker {

    data class Info(
        val version: String,
        val title: String,
        val notes: String,
        val apkUrl: String,
        val versionCode: Int = 0,
        val sizeBytes: Long = 0L,
        val sha256: String = "",
        val showLater: Boolean = true,
        val showTelegram: Boolean = true,
        val telegramUrl: String = "",
        val showBanner: Boolean = true
    )

    private const val LATEST_RELEASE_URL =
        "https://api.github.com/repos/arewfast535-wq/Solver/releases/latest"
    private const val PREFS = "update_checker"
    private const val CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000L
    private const val FAIL_RETRY_MS = 10 * 60 * 1000L
    private const val SNOOZE_MS = 48 * 60 * 60 * 1000L
    private const val MANUAL_COOLDOWN_MS = 30_000L
    private const val KEY_LAST_CHECK = "last_check_ms"
    private const val KEY_LAST_FAIL = "last_fail_ms"
    private const val KEY_LAST_MANUAL = "last_manual_check_ms"

    // The banner is a quiet reminder after "Пізніше": it stays on the home
    // screen while the installed build is outdated. Closing the banner hides
    // it for the same 48h window as the dialog; a newer release brings it back.
    private const val KEY_BANNER_HIDDEN_VERSION = "banner_hidden_version"
    private const val KEY_BANNER_HIDDEN_AT = "banner_hidden_at_ms"

    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .callTimeout(20, TimeUnit.SECONDS)
        .build()

    private val checking = AtomicBoolean(false)

    private fun cachedInfo(prefs: android.content.SharedPreferences, version: String): Info =
        Info(
            version = version,
            title = prefs.getString("cached_title", "") ?: "",
            notes = prefs.getString("cached_notes", "") ?: "",
            apkUrl = (prefs.getString("cached_apk_url", "") ?: "")
                .ifBlank { BuildConfig.UPDATE_APK_URL },
            versionCode = prefs.getInt("cached_version_code", 0),
            sizeBytes = prefs.getLong("cached_size", 0L),
            sha256 = prefs.getString("cached_sha256", "") ?: "",
            showLater = prefs.getBoolean("cached_show_later", true),
            showTelegram = prefs.getBoolean("cached_show_telegram", true),
            telegramUrl = prefs.getString("cached_telegram_url", "") ?: "",
            showBanner = prefs.getBoolean("cached_show_banner", true)
        )

    fun parseVersion(raw: String): List<Int> =
        raw.trim().trimStart('v', 'V')
            .split('.', '-', '_')
            .map { part -> part.takeWhile { it.isDigit() }.toIntOrNull() ?: 0 }

    fun isNewer(remote: String): Boolean {
        val r = parseVersion(remote)
        val c = parseVersion(BuildConfig.VERSION_NAME)
        for (i in 0 until maxOf(r.size, c.size)) {
            val rv = r.getOrElse(i) { 0 }
            val cv = c.getOrElse(i) { 0 }
            if (rv != cv) return rv > cv
        }
        return false
    }

    private fun isNewer(info: Info): Boolean {
        if (info.versionCode > 0) return info.versionCode > BuildConfig.VERSION_CODE
        return isNewer(info.version)
    }

    private fun snoozed(prefs: android.content.SharedPreferences, version: String): Boolean {
        if (prefs.getString("snoozed_version", "") != version) return false
        return System.currentTimeMillis() - prefs.getLong("snoozed_at_ms", 0L) < SNOOZE_MS
    }

    fun isSnoozed(context: Context, version: String): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return snoozed(prefs, version)
    }

    fun snooze(context: Context, version: String) {
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("snoozed_version", version)
                .putLong("snoozed_at_ms", System.currentTimeMillis())
                .apply()
        } catch (_: Exception) {
        }
    }

    private fun bannerHidden(prefs: android.content.SharedPreferences, version: String): Boolean {
        if (prefs.getString(KEY_BANNER_HIDDEN_VERSION, "") != version) return false
        return System.currentTimeMillis() - prefs.getLong(KEY_BANNER_HIDDEN_AT, 0L) < SNOOZE_MS
    }

    /**
     * Newer release that should stay visible as an in-app banner. Unlike the
     * dialog this ignores the 48h snooze, so after "Пізніше" the user still has
     * a quiet way back to the update. Only an explicit banner close hides it;
     * the owner can also disable the banner for a release.
     */
    fun bannerInfo(context: Context): Info? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val version = prefs.getString("cached_version", "") ?: ""
        if (version.isBlank() || bannerHidden(prefs, version)) return null
        val info = cachedInfo(prefs, version)
        if (!info.showBanner || !isNewer(info)) return null
        return info
    }

    fun hideBanner(context: Context, version: String) {
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_BANNER_HIDDEN_VERSION, version)
                .putLong(KEY_BANNER_HIDDEN_AT, System.currentTimeMillis())
                .apply()
        } catch (_: Exception) {
        }
    }

    private fun parseServerRelease(body: String): Info? {
        val root = JSONObject(body)
        val rel = root.optJSONObject("release") ?: return null
        val version = rel.optString("version", "").trim().trimStart('v', 'V')
        if (version.isBlank()) return null
        return Info(
            version = version,
            title = rel.optString("title", "").trim(),
            notes = rel.optString("notes", "").trim().take(4000),
            apkUrl = rel.optString("apkUrl", "").trim(),
            versionCode = rel.optInt("versionCode", 0),
            sizeBytes = rel.optLong("size", 0L),
            sha256 = rel.optString("sha256", "").trim(),
            showLater = rel.optBoolean("showLater", true),
            showTelegram = rel.optBoolean("showTelegram", true),
            telegramUrl = rel.optString("telegramUrl", "").trim(),
            showBanner = rel.optBoolean("showBanner", true)
        )
    }

    /**
     * Asks the site's update endpoint. Returns null when the backend could not
     * be reached (so GitHub fallback is allowed); returns a Pair otherwise,
     * where the second value is null when the server explicitly says there is
     * no update (respecting a release removed from distribution).
     */
    private fun fetchFromBackend(): Pair<Info?, Boolean>? {
        val base = BuildConfig.STATS_URL.trim().trimEnd('/')
        if (base.isBlank()) return null
        return try {
            val qs = "platform=android&vc=" + BuildConfig.VERSION_CODE +
                "&vn=" + URLEncoder.encode(BuildConfig.VERSION_NAME, "UTF-8")
            val request = Request.Builder()
                .url("$base/api/update?$qs")
                .header("User-Agent", "Solver/${BuildConfig.VERSION_NAME} (Android)")
                .header("Accept", "application/json")
                .build()
            http.newCall(request).execute().use { response ->
                val body = response.body?.string().orEmpty()
                if (!response.isSuccessful || body.isBlank()) return null
                val root = JSONObject(body)
                val hasUpdate = root.optBoolean("hasUpdate", false)
                if (!hasUpdate) return Pair(null, true)
                val info = parseServerRelease(body) ?: return Pair(null, true)
                Pair(info, true)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun fetchFromGithub(): Info? {
        return try {
            val request = Request.Builder()
                .url(LATEST_RELEASE_URL)
                .header("User-Agent", "Solver/${BuildConfig.VERSION_NAME} (Android)")
                .header("Accept", "application/vnd.github+json")
                .build()
            http.newCall(request).execute().use { response ->
                val body = response.body?.string().orEmpty()
                if (!response.isSuccessful || body.isBlank()) return null
                val root = JSONObject(body)
                val tag = root.optString("tag_name", "").trim()
                if (tag.isBlank()) return null
                var apkUrl = ""
                val assets = root.optJSONArray("assets")
                if (assets != null) {
                    for (i in 0 until assets.length()) {
                        val a = assets.optJSONObject(i) ?: continue
                        if (a.optString("name") == "Solver.apk") {
                            apkUrl = a.optString("browser_download_url", "")
                            break
                        }
                    }
                }
                Info(
                    version = tag.trimStart('v', 'V'),
                    title = root.optString("name", "").trim(),
                    notes = root.optString("body", "").trim().take(4000),
                    apkUrl = apkUrl.ifBlank { BuildConfig.UPDATE_APK_URL }
                )
            }
        } catch (_: Exception) {
            null
        }
    }

    /**
     * [onResult] is called on a background thread (cached hit may fire
     * immediately). Passes null when no newer version should be shown.
     */
    fun check(context: Context, force: Boolean = false, onResult: (Info?) -> Unit) {
        val appContext = context.applicationContext
        val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        // Instant path: a previously fetched newer release.
        val cachedVersion = prefs.getString("cached_version", "") ?: ""
        val cachedCandidate = if (cachedVersion.isNotBlank()) cachedInfo(prefs, cachedVersion) else null
        val cached = if (cachedCandidate != null && isNewer(cachedCandidate) &&
            !snoozed(prefs, cachedVersion)
        ) {
            cachedCandidate
        } else {
            null
        }
        cached?.let(onResult)

        val now = System.currentTimeMillis()
        val lastCheck = prefs.getLong(KEY_LAST_CHECK, 0L)
        val lastFail = prefs.getLong(KEY_LAST_FAIL, 0L)
        val lastAttempt = maxOf(lastCheck, lastFail)
        val waitMs = if (lastFail > lastCheck) FAIL_RETRY_MS else CHECK_INTERVAL_MS
        if (force) {
            // A manual check bypasses the 2h/10min window, but a short cooldown
            // still protects the GitHub API from repeated taps.
            val lastManual = prefs.getLong(KEY_LAST_MANUAL, 0L)
            if (lastManual > 0 && now - lastManual < MANUAL_COOLDOWN_MS) {
                if (cached == null) onResult(null)
                return
            }
            prefs.edit().putLong(KEY_LAST_MANUAL, now).apply()
        } else if (now - lastAttempt < waitMs) {
            // Do not follow a cached hit with null: that would reset the UI.
            if (cached == null) onResult(null)
            return
        }
        // Resumes can happen in quick succession while a request is in flight.
        if (!checking.compareAndSet(false, true)) {
            if (cached == null) onResult(null)
            return
        }

        Thread {
            var fresh: Info? = null
            try {
                var info: Info? = null
                var ok = false
                val backend = fetchFromBackend()
                if (backend != null) {
                    info = backend.first
                    ok = true
                } else {
                    val gh = fetchFromGithub()
                    if (gh != null) {
                        info = gh
                        ok = true
                    }
                }
                try {
                    if (ok) {
                        val editor = prefs.edit()
                            .putLong(KEY_LAST_CHECK, System.currentTimeMillis())
                            .remove(KEY_LAST_FAIL)
                        if (info != null) {
                            val parsed = info
                            editor
                                .putString("cached_version", parsed.version)
                                .putString("cached_title", parsed.title)
                                .putString("cached_notes", parsed.notes)
                                .putString("cached_apk_url", parsed.apkUrl)
                                .putInt("cached_version_code", parsed.versionCode)
                                .putLong("cached_size", parsed.sizeBytes)
                                .putString("cached_sha256", parsed.sha256)
                                .putBoolean("cached_show_later", parsed.showLater)
                                .putBoolean("cached_show_telegram", parsed.showTelegram)
                                .putString("cached_telegram_url", parsed.telegramUrl)
                                .putBoolean("cached_show_banner", parsed.showBanner)
                        } else {
                            // Server explicitly said "no update" (e.g. the owner
                            // removed the release from distribution): clear cache.
                            editor
                                .remove("cached_version")
                                .remove("cached_title")
                                .remove("cached_notes")
                                .remove("cached_apk_url")
                                .remove("cached_version_code")
                                .remove("cached_size")
                                .remove("cached_sha256")
                                .remove("cached_show_later")
                                .remove("cached_show_telegram")
                                .remove("cached_telegram_url")
                                .remove("cached_show_banner")
                        }
                        editor.apply()
                    } else {
                        prefs.edit()
                            .putLong(KEY_LAST_FAIL, System.currentTimeMillis())
                            .apply()
                    }
                } catch (_: Exception) {
                }
                fresh = info?.takeIf { isNewer(it) && !snoozed(prefs, it.version) }
            } finally {
                checking.set(false)
            }
            // If the cached release was already reported, a failed/quiet
            // refresh must not send a second null result.
            if (fresh != null || cached == null) onResult(fresh)
        }.start()
    }
}
