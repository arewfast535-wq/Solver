package com.testhelper.app

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * Downloads the release APK and hands it to the system package installer.
 *
 * Android never installs a sideloaded app silently: the user still confirms
 * the install in the system dialog. This helper only removes the trip to
 * Telegram and the manual file search from the update flow.
 */
object UpdateInstaller {

    sealed class Result {
        data class Ready(val file: File) : Result()
        data class Failed(val message: String) : Result()
    }

    enum class RetryAction { Download, Install, Telegram }

    sealed class InstallResult {
        object Started : InstallResult()
        object NeedPermission : InstallResult()
        data class Failed(
            val message: String,
            val retry: RetryAction = RetryAction.Download
        ) : InstallResult()
    }

    private const val UPDATE_DIR = "updates"
    private const val MAX_APK_BYTES = 80L * 1024 * 1024
    private const val MIME_APK = "application/vnd.android.package-archive"

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var activeCall: Call? = null

    /** Cancels the APK download that may still be running after the dialog closes. */
    fun cancel() {
        try {
            activeCall?.cancel()
        } catch (_: Exception) {
        }
        activeCall = null
    }

    /**
     * Blocking download. Call from a background thread; [onProgress] receives
     * 0..100 on the same background thread.
     */
    fun download(
        context: Context,
        url: String,
        expectedSha256: String = "",
        onProgress: (Int) -> Unit
    ): Result {
        if (url.isBlank()) {
            return Result.Failed("Немає посилання на APK. Відкрийте Telegram-канал.")
        }
        if (!url.trim().startsWith("https://", ignoreCase = true)) {
            return Result.Failed("Посилання на оновлення має бути HTTPS. Відкрийте Telegram-канал.")
        }
        val dir = File(context.filesDir, UPDATE_DIR).apply { mkdirs() }
        dir.listFiles()?.forEach { runCatching { it.delete() } }
        val part = File(dir, "solver-update.apk.part")
        val target = File(dir, "solver-update.apk")
        val wantSha = expectedSha256.trim().lowercase()
        val digest = if (wantSha.isNotEmpty()) MessageDigest.getInstance("SHA-256") else null
        var call: Call? = null
        return try {
            val request = Request.Builder()
                .url(url.trim())
                .header("User-Agent", "Solver/${BuildConfig.VERSION_NAME} (Android)")
                .build()
            call = http.newCall(request)
            activeCall = call
            call.execute().use { response ->
                if (!response.isSuccessful) {
                    return Result.Failed("Не вдалося завантажити оновлення. Спробуйте пізніше.")
                }
                val body = response.body
                    ?: return Result.Failed("Не вдалося завантажити оновлення. Спробуйте пізніше.")
                val total = body.contentLength()
                if (total > MAX_APK_BYTES) {
                    return Result.Failed("Файл оновлення завеликий. Відкрийте Telegram-канал.")
                }
                var written = 0L
                var lastPercent = -1
                body.byteStream().use { input ->
                    part.outputStream().use { output ->
                        val buffer = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            written += read
                            if (written > MAX_APK_BYTES) {
                                runCatching { part.delete() }
                                return Result.Failed("Файл оновлення завеликий. Відкрийте Telegram-канал.")
                            }
                            output.write(buffer, 0, read)
                            digest?.update(buffer, 0, read)
                            if (total > 0) {
                                val percent = ((written * 100) / total).toInt().coerceIn(0, 100)
                                if (percent != lastPercent) {
                                    lastPercent = percent
                                    onProgress(percent)
                                }
                            }
                        }
                    }
                }
                if (written < 1024 * 1024) {
                    runCatching { part.delete() }
                    return Result.Failed("Завантажений файл пошкоджено. Спробуйте ще раз.")
                }
                if (digest != null) {
                    val got = digest.digest().joinToString("") { "%02x".format(it) }
                    if (got != wantSha) {
                        runCatching { part.delete() }
                        return Result.Failed("Завантажений файл пошкоджено. Спробуйте ще раз.")
                    }
                }
                if (!part.renameTo(target)) {
                    part.copyTo(target, overwrite = true)
                    part.delete()
                }
                if (lastPercent != 100) onProgress(100)
                Result.Ready(target)
            }
        } catch (e: Exception) {
            runCatching { part.delete() }
            runCatching { target.delete() }
            if (call?.isCanceled() == true) {
                Result.Failed("Завантаження скасовано.")
            } else {
                Result.Failed("Не вдалося завантажити оновлення. Перевірте з'єднання.")
            }
        } finally {
            if (activeCall === call) activeCall = null
        }
    }

    fun canInstallPackages(context: Context): Boolean =
        context.packageManager.canRequestPackageInstalls()

    fun openInstallPermissionSettings(context: Context) {
        val intents = listOf(
            Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ),
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES),
            Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:${context.packageName}")
            )
        )
        for (intent in intents) {
            try {
                context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return
            } catch (_: Exception) {
            }
        }
    }

    fun install(context: Context, file: File): InstallResult {
        if (!file.exists() || file.length() < 1024 * 1024) {
            return InstallResult.Failed("Файл оновлення пошкоджено. Спробуйте завантажити ще раз.")
        }
        val archive = archiveInfo(context, file)
            ?: return InstallResult.Failed("Не вдалося перевірити APK. Спробуйте ще раз.")
        if (archive.packageName != context.packageName) {
            return InstallResult.Failed("Файл не є оновленням Solver.", RetryAction.Telegram)
        }
        val installed = installedInfo(context)
        if (installed != null) {
            if (versionCode(archive) <= versionCode(installed)) {
                return InstallResult.Failed("Це не новіша версія застосунку.", RetryAction.Telegram)
            }
            if (!sameSigner(archive, installed)) {
                return InstallResult.Failed(
                    "Підпис оновлення не збігається. Завантажте APK із Telegram-каналу.",
                    RetryAction.Telegram
                )
            }
        }
        if (!canInstallPackages(context)) {
            return InstallResult.NeedPermission
        }
        return try {
            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                file
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, MIME_APK)
                clipData = ClipData.newRawUri("apk", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            InstallResult.Started
        } catch (_: Exception) {
            InstallResult.Failed(
                "Не вдалося відкрити системний інсталятор. Відкрийте Telegram-канал.",
                RetryAction.Install
            )
        }
    }

    @Suppress("DEPRECATION")
    private fun archiveInfo(context: Context, file: File): PackageInfo? {
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        return context.packageManager.getPackageArchiveInfo(file.absolutePath, flags)
    }

    @Suppress("DEPRECATION")
    private fun installedInfo(context: Context): PackageInfo? {
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        return try {
            context.packageManager.getPackageInfo(context.packageName, flags)
        } catch (_: Exception) {
            null
        }
    }

    @Suppress("DEPRECATION")
    private fun versionCode(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            info.versionCode.toLong()
        }

    @Suppress("DEPRECATION")
    private fun signerBytes(info: PackageInfo): List<String> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners ?: emptyArray()
        } else {
            info.signatures ?: emptyArray()
        }
        return signatures
            .map { signature ->
                signature.toByteArray().joinToString("") { byte ->
                    "%02x".format(byte.toInt() and 0xFF)
                }
            }
            .sorted()
    }

    private fun sameSigner(archive: PackageInfo, installed: PackageInfo): Boolean {
        val archiveSigners = signerBytes(archive)
        val installedSigners = signerBytes(installed)
        // Some OEM package managers do not expose archive signing info. Let the
        // system installer do the final signature check in that case.
        if (archiveSigners.isEmpty() || installedSigners.isEmpty()) return true
        return archiveSigners == installedSigners
    }
}
