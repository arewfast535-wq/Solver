package com.testhelper.app

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Update checks: the app checks silently while it is in the foreground every
 * 5 minutes (see UpdatePolicy), never waking the device in background. Successful
 * results are valid for 5 minutes; failed/offline attempts back off exponentially
 * (2 → 5 → 15 min, reset on success) and only one request may be in flight.
 * The owner's stats backend is asked first (`/api/update`), the GitHub fallback
 * is additionally rate-limited to one call per 5 minutes.
 *
 * A release the user closed (dialog "Пізніше" or banner "×") stays quiet for
 * that exact version; only a newer release may prompt again automatically.
 * Manual checks from Settings bypass the schedule (with a 30 s tap cooldown)
 * and report failures separately instead of pretending the app is up to date.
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

    enum class Status { UPDATE_AVAILABLE, UP_TO_DATE, FAILED, THROTTLED }

    data class CheckResult(
        val info: Info?,
        val status: Status,
        val fromCache: Boolean = false
    )

    private const val LATEST_RELEASE_URL =
        "https://api.github.com/repos/arewfast535-wq/Solver/releases/latest"
    private const val PREFS = "update_checker"
    private const val KEY_LAST_CHECK = "last_check_ms"
    private const val KEY_LAST_ATTEMPT = "last_attempt_ms"
    private const val KEY_LAST_FAIL = "last_fail_ms"
    private const val KEY_FAIL_COUNT = "fail_count"
    private const val KEY_LAST_MANUAL = "last_manual_check_ms"
    private const val KEY_LAST_GITHUB = "last_github_attempt_ms"

    // The banner is a quiet reminder after "Пізніше": it stays on the home
    // screen while the installed build is outdated. Closing the banner hides
    // it for that version; a newer release brings it back.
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

    private fun snoozed(prefs: android.content.SharedPreferences, version: String): Boolean =
        UpdatePolicy.isVersionDismissed(prefs.getString("snoozed_version", ""), version)

    fun isSnoozed(context: Context, version: String): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return snoozed(prefs, version)
    }

    /** The user closed the update dialog for this version: don't auto-open it again. */
    fun snooze(context: Context, version: String) {
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("snoozed_version", version)
                .putLong("snoozed_at_ms", System.currentTimeMillis())
                .apply()
        } catch (_: Exception) {
        }
    }

    private fun bannerHidden(prefs: android.content.SharedPreferences, version: String): Boolean =
        UpdatePolicy.isVersionDismissed(prefs.getString(KEY_BANNER_HIDDEN_VERSION, ""), version)

    /**
     * Newer release that should stay visible as an in-app banner. Unlike the
     * dialog this ignores the dialog dismissal, so after "Пізніше" the user
     * still has a quiet way back to the update. Only an explicit banner close
     * hides it for this version; the owner can also disable the banner.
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

    /** Milliseconds until the next automatic network attempt (0 = due now). */
    fun msUntilNextCheckMs(context: Context): Long {
        if (checking.get()) return UpdatePolicy.INTERRUPTED_ATTEMPT_MS
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return UpdatePolicy.msUntilNextCheck(
            nowMs = System.currentTimeMillis(),
            lastSuccessMs = prefs.getLong(KEY_LAST_CHECK, 0L),
            lastFailMs = prefs.getLong(KEY_LAST_FAIL, 0L),
            lastAttemptMs = prefs.getLong(KEY_LAST_ATTEMPT, 0L),
            failCount = prefs.getInt(KEY_FAIL_COUNT, 0)
        )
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
     * Silent/scheduled check (force = false) or explicit manual check (force = true).
     * [onResult] is called on a background thread. A cached newer release may be
     * reported immediately; automatic callers should respect isSnoozed() so a
     * dismissed version never re-opens its dialog, while manual checks report
     * the update regardless (the user asked explicitly).
     */
    fun check(context: Context, force: Boolean = false, onResult: (CheckResult) -> Unit) {
        val appContext = context.applicationContext
        val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        // Instant path: a previously fetched newer release.
        val cachedVersion = prefs.getString("cached_version", "") ?: ""
        val cachedCandidate = if (cachedVersion.isNotBlank()) cachedInfo(prefs, cachedVersion) else null
        val cachedNewer = cachedCandidate?.takeIf { isNewer(it) }
        val cachedVisible = cachedNewer?.takeIf { force || !snoozed(prefs, it.version) }
        if (cachedVisible != null) {
            onResult(CheckResult(cachedVisible, Status.UPDATE_AVAILABLE, fromCache = true))
        }

        val now = System.currentTimeMillis()
        val lastAttempt = prefs.getLong(KEY_LAST_ATTEMPT, 0L)
        val lastSuccess = prefs.getLong(KEY_LAST_CHECK, 0L)
        val lastFail = prefs.getLong(KEY_LAST_FAIL, 0L)
        val failCount = prefs.getInt(KEY_FAIL_COUNT, 0)

        if (force) {
            // A manual check bypasses the 5 min schedule, but protects against
            // double taps and repeated GitHub fallback calls.
            val lastManual = prefs.getLong(KEY_LAST_MANUAL, 0L)
            if (lastManual > 0 && now - lastManual < UpdatePolicy.MANUAL_COOLDOWN_MS) {
                if (cachedVisible == null) onResult(CheckResult(null, Status.THROTTLED))
                return
            }
            prefs.edit().putLong(KEY_LAST_MANUAL, now).apply()
        } else {
            val wait = UpdatePolicy.msUntilNextCheck(now, lastSuccess, lastFail, lastAttempt, failCount)
            if (wait > 0L) {
                // Not due yet; the cached update (if any) was already emitted above.
                return
            }
        }
        // Resumes/polling can trigger checking while a request is in flight.
        if (!checking.compareAndSet(false, true)) {
            if (cachedVisible == null) onResult(CheckResult(null, Status.THROTTLED))
            return
        }
        // Mark the attempt immediately so parallel loops see it as in-flight.
        prefs.edit().putLong(KEY_LAST_ATTEMPT, now).apply()

        Thread {
            var result: CheckResult
            try {
                var info: Info? = null
                var ok = false
                val backend = fetchFromBackend()
                if (backend != null) {
                    info = backend.first
                    ok = true
                } else {
                    val startedAt = System.currentTimeMillis()
                    val lastGithub = prefs.getLong(KEY_LAST_GITHUB, 0L)
                    val githubAllowed = startedAt - lastGithub >= UpdatePolicy.GITHUB_MIN_INTERVAL_MS
                    if (githubAllowed) {
                        prefs.edit().putLong(KEY_LAST_GITHUB, startedAt).apply()
                        val gh = fetchFromGithub()
                        if (gh != null) {
                            info = gh
                            ok = true
                        }
                    }
                }
                val finishedAt = System.currentTimeMillis()
                try {
                    if (ok) {
                        val editor = prefs.edit()
                            .putLong(KEY_LAST_CHECK, finishedAt)
                            .remove(KEY_LAST_FAIL)
                            .putInt(KEY_FAIL_COUNT, 0)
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
                            .putLong(KEY_LAST_FAIL, finishedAt)
                            .putInt(KEY_FAIL_COUNT, (failCount + 1).coerceAtMost(10))
                            .apply()
                    }
                } catch (_: Exception) {
                }
                val fresh = info?.takeIf { isNewer(it) }
                result = when {
                    !ok -> CheckResult(null, Status.FAILED)
                    fresh != null -> CheckResult(fresh, Status.UPDATE_AVAILABLE)
                    else -> CheckResult(null, Status.UP_TO_DATE)
                }
            } catch (_: Exception) {
                result = CheckResult(null, Status.FAILED)
            } finally {
                checking.set(false)
            }
            onResult(result)
        }.start()
    }
}
