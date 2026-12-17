package com.testhelper.app

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Checks the public GitHub repo's latest release on app entry/resume and
 * reports whether it is newer than the installed build. Silent by design: the
 * UI (MainActivity) decides whether to show anything. Results are cached for
 * 2h so small bug-fix releases reach users on their next app open without
 * hammering the GitHub API; a dismissed version is snoozed for 48h.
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
    private const val SNOOZE_MS = 48 * 60 * 60 * 1000L

    // The banner is a quiet reminder after "Пізніше": it stays on the home
    // screen while the installed build is outdated. Closing the banner hides
    // it for the same 48h window as the dialog; a newer release brings it back.
    private const val KEY_BANNER_HIDDEN_VERSION = "banner_hidden_version"
    private const val KEY_BANNER_HIDDEN_AT = "banner_hidden_at_ms"

    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .build()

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
        return Info(
            version = version,
            title = prefs.getString("cached_title", "") ?: "",
            notes = prefs.getString("cached_notes", "") ?: "",
            apkUrl = prefs.getString("cached_apk_url", "") ?: ""
        )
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
        val cachedInfo = if (cachedVersion.isNotBlank() && isNewer(cachedVersion) &&
            !snoozed(prefs, cachedVersion)
        ) {
            Info(
                version = cachedVersion,
                title = prefs.getString("cached_title", "") ?: "",
                notes = prefs.getString("cached_notes", "") ?: "",
                apkUrl = prefs.getString("cached_apk_url", "") ?: ""
            )
        } else {
            null
        }
        cachedInfo?.let(onResult)

        val lastCheck = prefs.getLong("last_check_ms", 0L)
        if (System.currentTimeMillis() - lastCheck < CHECK_INTERVAL_MS) {
            // Do not follow a cached hit with null: that would reset the UI.
            if (cachedInfo == null) onResult(null)
            return
        }

        Thread {
            var info: Info? = null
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
                        }
                    }
                }
            } catch (_: Exception) {
                info = null
            }
            try {
                prefs.edit().putLong("last_check_ms", System.currentTimeMillis()).apply()
                if (info != null) {
                    prefs.edit()
                        .putString("cached_version", info!!.version)
                        .putString("cached_title", info!!.title)
                        .putString("cached_notes", info!!.notes)
                        .putString("cached_apk_url", info!!.apkUrl)
                        .apply()
                }
            } catch (_: Exception) {
            }
            val fresh = info?.takeIf { isNewer(it.version) && !snoozed(prefs, it.version) }
            // If the cached release was already reported, a failed/quiet
            // refresh must not send a second null result.
            if (fresh != null || cachedInfo == null) onResult(fresh)
        }.start()
    }
}
