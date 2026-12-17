package com.testhelper.app

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Checks the public GitHub repo's latest release on app entry/resume and
 * reports whether it is newer than the installed build. Silent by design: the
 * UI (MainActivity) decides whether to show anything. Results are cached for
 * 2h so small bug-fix releases reach users on their next app open without
 * hammering the GitHub API; failed attempts retry after 10 min; a dismissed
 * version is snoozed for 48h.
 *
 * The dialog and the persistent home-screen banner use the same cached
 * release but have separate dismissal state: after "Пізніше" the dialog stays
 * quiet for 48h while the banner keeps reminding the user quietly.
 */
object UpdateChecker {

    data class Info(
        val version: String,
        val title: String,
        val notes: String,
        val apkUrl: String
    )

    private const val LATEST_RELEASE_URL =
        "https://api.github.com/repos/arewfast535-wq/Solver/releases/latest"
    private const val PREFS = "update_checker"
    private const val CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000L
    private const val FAIL_RETRY_MS = 10 * 60 * 1000L
    private const val SNOOZE_MS = 48 * 60 * 60 * 1000L
    private const val KEY_LAST_CHECK = "last_check_ms"
    private const val KEY_LAST_FAIL = "last_fail_ms"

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
                .ifBlank { BuildConfig.UPDATE_APK_URL }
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
     * a quiet way back to the update. Only an explicit banner close hides it.
     */
    fun bannerInfo(context: Context): Info? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val version = prefs.getString("cached_version", "") ?: ""
        if (version.isBlank() || !isNewer(version) || bannerHidden(prefs, version)) return null
        return cachedInfo(prefs, version)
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

    /**
     * [onResult] is called on a background thread (cached hit may fire
     * immediately). Passes null when no newer version should be shown.
     */
    fun check(context: Context, onResult: (Info?) -> Unit) {
        val appContext = context.applicationContext
        val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        // Instant path: a previously fetched newer release.
        val cachedVersion = prefs.getString("cached_version", "") ?: ""
        val cached = if (cachedVersion.isNotBlank() && isNewer(cachedVersion) &&
            !snoozed(prefs, cachedVersion)
        ) {
            cachedInfo(prefs, cachedVersion)
        } else {
            null
        }
        cached?.let(onResult)

        val now = System.currentTimeMillis()
        val lastCheck = prefs.getLong(KEY_LAST_CHECK, 0L)
        val lastFail = prefs.getLong(KEY_LAST_FAIL, 0L)
        val lastAttempt = maxOf(lastCheck, lastFail)
        val waitMs = if (lastFail > lastCheck) FAIL_RETRY_MS else CHECK_INTERVAL_MS
        if (now - lastAttempt < waitMs) {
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
                try {
                    val request = Request.Builder()
                        .url(LATEST_RELEASE_URL)
                        .header("User-Agent", "Solver/${BuildConfig.VERSION_NAME} (Android)")
                        .header("Accept", "application/vnd.github+json")
                        .build()
                    http.newCall(request).execute().use { response ->
                        val body = response.body?.string().orEmpty()
                        if (response.isSuccessful && body.isNotBlank()) {
                            val root = JSONObject(body)
                            val tag = root.optString("tag_name", "").trim()
                            if (tag.isNotBlank()) {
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
                                info = Info(
                                    version = tag.trimStart('v', 'V'),
                                    title = root.optString("name", "").trim(),
                                    notes = root.optString("body", "").trim().take(4000),
                                    apkUrl = apkUrl.ifBlank { BuildConfig.UPDATE_APK_URL }
                                )
                                ok = true
                            }
                        }
                    }
                } catch (_: Exception) {
                    info = null
                }
                try {
                    if (ok && info != null) {
                        val parsed = info!!
                        prefs.edit()
                            .putLong(KEY_LAST_CHECK, System.currentTimeMillis())
                            .remove(KEY_LAST_FAIL)
                            .putString("cached_version", parsed.version)
                            .putString("cached_title", parsed.title)
                            .putString("cached_notes", parsed.notes)
                            .putString("cached_apk_url", parsed.apkUrl)
                            .apply()
                    } else {
                        prefs.edit()
                            .putLong(KEY_LAST_FAIL, System.currentTimeMillis())
                            .apply()
                    }
                } catch (_: Exception) {
                }
                fresh = info?.takeIf { isNewer(it.version) && !snoozed(prefs, it.version) }
            } finally {
                checking.set(false)
            }
            // If the cached release was already reported, a failed/quiet
            // refresh must not send a second null result.
            if (fresh != null || cached == null) onResult(fresh)
        }.start()
    }
}
