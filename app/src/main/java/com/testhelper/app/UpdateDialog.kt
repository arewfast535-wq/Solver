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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

private sealed class InstallState {
    object Idle : InstallState()
    data class Downloading(val percent: Int) : InstallState()
    data class Ready(val file: File) : InstallState()
    data class NeedPermission(val file: File) : InstallState()
    data class Error(
        val message: String,
        val retry: UpdateInstaller.RetryAction = UpdateInstaller.RetryAction.Download,
        val file: File? = null
    ) : InstallState()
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
    val disposed = remember { AtomicBoolean(false) }
    val lifecycleOwner = LocalLifecycleOwner.current
    var state by remember(info.version) { mutableStateOf<InstallState>(InstallState.Idle) }
    val apkUrl = remember(info.apkUrl) { info.apkUrl.ifBlank { BuildConfig.UPDATE_APK_URL } }

    fun startInstall(file: File) {
        when (val result = UpdateInstaller.install(context, file)) {
            is UpdateInstaller.InstallResult.Started -> state = InstallState.Ready(file)
            is UpdateInstaller.InstallResult.NeedPermission -> {
                state = InstallState.NeedPermission(file)
                UpdateInstaller.openInstallPermissionSettings(context)
            }
            is UpdateInstaller.InstallResult.Failed ->
                state = InstallState.Error(result.message, result.retry, file)
        }
    }

    fun startDownload() {
        if (apkUrl.isBlank()) {
            state = InstallState.Error(
                if (info.showTelegram) "Немає посилання на APK. Відкрийте Telegram-канал."
                else "Немає посилання на APK. Спробуйте пізніше."
            )
            return
        }
        state = InstallState.Downloading(0)
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                UpdateInstaller.download(context, apkUrl, info.sha256) { percent ->
                    mainHandler.post {
                        if (!disposed.get() && state is InstallState.Downloading) {
                            state = InstallState.Downloading(percent)
                        }
                    }
                }
            }
            // The dialog may have been dismissed while the blocking request
            // was finishing; never open the installer after "Пізніше".
            if (disposed.get()) return@launch
            when (result) {
                is UpdateInstaller.Result.Ready -> startInstall(result.file)
                is UpdateInstaller.Result.Failed -> state = InstallState.Error(result.message)
            }
        }
    }

    LaunchedEffect(autoStart, apkUrl, info.version) {
        if (autoStart && apkUrl.isNotBlank() && state is InstallState.Idle) {
            startDownload()
        }
    }

    // After the user returns from the "install unknown apps" settings screen,
    // move the dialog out of the "grant permission" hint when access is granted.
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                val current = state
                if (current is InstallState.NeedPermission &&
                    UpdateInstaller.canInstallPackages(context)
                ) {
                    // The system Settings screen just granted "Install unknown
                    // apps": continue straight to the system installer.
                    startInstall(current.file)
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    DisposableEffect(Unit) {
        onDispose {
            disposed.set(true)
            mainHandler.removeCallbacksAndMessages(null)
            UpdateInstaller.cancel()
        }
    }

    fun dismiss() {
        disposed.set(true)
        UpdateInstaller.cancel()
        onDismiss()
    }

    AlertDialog(
        onDismissRequest = { if (info.showLater) dismiss() },
        properties = DialogProperties(
            dismissOnBackPress = info.showLater,
            dismissOnClickOutside = info.showLater
        ),
        title = {
            Text(
                info.title.ifBlank { "Доступне оновлення Solver ${info.version}" }
            )
        },
        titleContentColor = MaterialTheme.colorScheme.onSurface,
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
                            "Увімкніть перемикач «Дозволити встановлення з цього джерела» " +
                                "для Solver у Налаштуваннях. Після повернення встановлення " +
                                "продовжиться автоматично.",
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
                if (info.showTelegram) {
                    TextButton(
                        onClick = onOpenTelegram,
                        contentPadding = PaddingValues(0.dp)
                    ) {
                        Text("Деталі в Telegram", fontSize = 13.sp)
                    }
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
                    TextButton(
                        onClick = { UpdateInstaller.openInstallPermissionSettings(context) }
                    ) { Text("Відкрити налаштування") }
                }
                is InstallState.Error -> {
                    val canRetryInstall = current.retry == UpdateInstaller.RetryAction.Install &&
                        current.file != null
                    val openTelegram = info.showTelegram && (
                        current.retry == UpdateInstaller.RetryAction.Telegram ||
                            (!canRetryInstall && apkUrl.isBlank())
                        )
                    TextButton(
                        onClick = {
                            when {
                                current.retry == UpdateInstaller.RetryAction.Telegram && info.showTelegram ->
                                    onOpenTelegram()
                                canRetryInstall -> startInstall(current.file!!)
                                apkUrl.isNotBlank() -> startDownload()
                                info.showTelegram -> onOpenTelegram()
                                info.showLater -> dismiss()
                            }
                        }
                    ) {
                        Text(
                            when {
                                openTelegram -> "Відкрити Telegram"
                                canRetryInstall -> "Встановити"
                                apkUrl.isNotBlank() -> "Спробувати ще"
                                else -> "Закрити"
                            }
                        )
                    }
                }
                InstallState.Idle -> {
                    TextButton(
                        onClick = {
                            when {
                                apkUrl.isNotBlank() -> startDownload()
                                info.showTelegram -> onOpenTelegram()
                                info.showLater -> dismiss()
                            }
                        }
                    ) {
                        Text(
                            when {
                                apkUrl.isNotBlank() -> "Оновити"
                                info.showTelegram -> "Відкрити Telegram"
                                else -> "Закрити"
                            }
                        )
                    }
                }
            }
        },
        dismissButton = if (info.showLater) {
            {
                TextButton(onClick = { dismiss() }) { Text("Пізніше") }
            }
        } else null
    )
}
