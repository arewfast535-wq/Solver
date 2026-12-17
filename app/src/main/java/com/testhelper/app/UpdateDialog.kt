package com.testhelper.app

import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private sealed class InstallState {
    object Idle : InstallState()
    data class Downloading(val percent: Int) : InstallState()
    data class Ready(val file: File) : InstallState()
    data class NeedPermission(val file: File) : InstallState()
    data class Error(val message: String) : InstallState()
}

/**
 * Update dialog that downloads the release APK and opens the system installer.
 *
 * The Telegram channel stays available as a secondary "Деталі в Telegram" link,
 * so a small bug-fix release no longer requires a trip to the channel.
 */
@Composable
fun UpdateDialog(
    info: UpdateChecker.Info,
    autoStart: Boolean = false,
    onDismiss: () -> Unit,
    onOpenTelegram: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    var state by remember(info.version) { mutableStateOf<InstallState>(InstallState.Idle) }
    val apkUrl = remember(info.apkUrl) { info.apkUrl.ifBlank { BuildConfig.UPDATE_APK_URL } }

    fun startInstall(file: File) {
        when (val result = UpdateInstaller.install(context, file)) {
            is UpdateInstaller.InstallResult.Started -> state = InstallState.Ready(file)
            is UpdateInstaller.InstallResult.NeedPermission -> {
                state = InstallState.NeedPermission(file)
                UpdateInstaller.openInstallPermissionSettings(context)
            }
            is UpdateInstaller.InstallResult.Failed -> state = InstallState.Error(result.message)
        }
    }

    fun startDownload() {
        if (apkUrl.isBlank()) {
            state = InstallState.Error("Немає посилання на APK. Відкрийте Telegram-канал.")
            return
        }
        state = InstallState.Downloading(0)
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                UpdateInstaller.download(context, apkUrl) { percent ->
                    mainHandler.post {
                        if (state is InstallState.Downloading) {
                            state = InstallState.Downloading(percent)
                        }
                    }
                }
            }
            when (result) {
                is UpdateInstaller.Result.Ready -> startInstall(result.file)
                is UpdateInstaller.Result.Failed -> state = InstallState.Error(result.message)
            }
        }
    }

    LaunchedEffect(autoStart, apkUrl) {
        if (autoStart && apkUrl.isNotBlank() && state is InstallState.Idle) {
            startDownload()
        }
    }

    DisposableEffect(Unit) {
        onDispose { UpdateInstaller.cancel() }
    }

    fun dismiss() {
        UpdateInstaller.cancel()
        onDismiss()
    }

    AlertDialog(
        onDismissRequest = { dismiss() },
        title = { Text("Є нова версія Solver ${info.version}") },
        // The M3 dialog surface comes from the dark scheme here while onSurface
        // is the light-theme ink, so the title needs an explicit color.
        titleContentColor = Color.White,
        text = {
            Column {
                Box(
                    Modifier
                        .heightIn(max = 240.dp)
                        .verticalScroll(rememberScrollState())
                ) {
                    Text(
                        info.notes.ifBlank {
                            "Виправлення помилок і покращення стабільності."
                        },
                        fontSize = 14.sp
                    )
                }
                when (val current = state) {
                    is InstallState.Downloading -> {
                        Spacer(Modifier.height(12.dp))
                        LinearProgressIndicator(
                            progress = { current.percent / 100f },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp),
                            color = MaterialTheme.colorScheme.primary,
                            trackColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.18f)
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "Завантаження… ${current.percent}%",
                            fontSize = 12.5.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    is InstallState.Ready -> {
                        Spacer(Modifier.height(10.dp))
                        Text(
                            "APK завантажено. Натисніть «Встановити».",
                            fontSize = 12.5.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        if (AssistantService.isRunning) {
                            Text(
                                "Помічник зупиниться під час встановлення.",
                                fontSize = 12.5.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    is InstallState.NeedPermission -> {
                        Spacer(Modifier.height(10.dp))
                        Text(
                            "Дозвольте встановлення з цього джерела в налаштуваннях, " +
                                "поверніться й натисніть «Встановити».",
                            fontSize = 12.5.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    is InstallState.Error -> {
                        Spacer(Modifier.height(10.dp))
                        Text(
                            current.message,
                            fontSize = 12.5.sp,
                            color = MaterialTheme.colorScheme.error
                        )
                    }
                    InstallState.Idle -> Unit
                }
                TextButton(
                    onClick = onOpenTelegram,
                    contentPadding = PaddingValues(0.dp)
                ) {
                    Text("Деталі в Telegram", fontSize = 13.sp)
                }
            }
        },
        confirmButton = {
            when (val current = state) {
                is InstallState.Downloading -> {
                    TextButton(onClick = {}, enabled = false) { Text("Завантаження…") }
                }
                is InstallState.Ready -> {
                    TextButton(onClick = { startInstall(current.file) }) { Text("Встановити") }
                }
                is InstallState.NeedPermission -> {
                    TextButton(onClick = { startInstall(current.file) }) { Text("Встановити") }
                }
                is InstallState.Error -> {
                    TextButton(
                        onClick = {
                            if (apkUrl.isBlank()) onOpenTelegram() else startDownload()
                        }
                    ) {
                        Text(if (apkUrl.isBlank()) "Відкрити Telegram" else "Спробувати ще")
                    }
                }
                InstallState.Idle -> {
                    TextButton(
                        onClick = {
                            if (apkUrl.isBlank()) onOpenTelegram() else startDownload()
                        }
                    ) {
                        Text(if (apkUrl.isBlank()) "Відкрити Telegram" else "Оновити")
                    }
                }
            }
        },
        dismissButton = {
            TextButton(onClick = { dismiss() }) { Text("Пізніше") }
        }
    )
}
