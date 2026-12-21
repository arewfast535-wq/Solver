package com.testhelper.app

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private enum class AppScreen(val title: String) {
    HOME("Головна"),
    VIDEO("Відео"),
    OWN_KEY("Свій ключ"),
    SETTINGS("Налаштування"),
    HISTORY("Історія")
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SettingsStore.init(this)
        val controller =
            androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
        val night = resources.configuration.uiMode and
            android.content.res.Configuration.UI_MODE_NIGHT_MASK ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        val darkInit = when (SettingsStore.themeMode) {
            "dark" -> true
            "system" -> night
            else -> false
        }
        controller.isAppearanceLightStatusBars = !darkInit
        controller.isAppearanceLightNavigationBars = !darkInit
        setContent {
            HelperScreen()
        }
    }
}

@Composable
private fun HelperScreen() {
    val context = LocalContext.current
    val activity = context as? Activity

    var screen by remember { mutableStateOf(AppScreen.HOME) }
    var onboardingDone by remember { mutableStateOf(SettingsStore.onboardingCompleted) }
    var themeMode by remember { mutableStateOf(SettingsStore.themeMode) }
    val systemDark = isSystemInDarkTheme()
    val dark = when (themeMode) {
        "dark" -> true
        "system" -> systemDark
        else -> false
    }
    var answerDisplay by remember { mutableStateOf(SettingsStore.answerDisplay) }
    var answerHoldSec by remember { mutableStateOf(SettingsStore.answerHoldSec) }

    var mode by remember { mutableStateOf(SettingsStore.mode) }
    var bubbleDp by remember { mutableStateOf(SettingsStore.bubbleSizeDp.toFloat()) }
    var showExplanation by remember { mutableStateOf(SettingsStore.showExplanation) }
    var vibration by remember { mutableStateOf(SettingsStore.vibration) }
    var bubbleAlpha by remember { mutableStateOf(SettingsStore.bubbleAlpha) }
    var answerOutput by remember { mutableStateOf(SettingsStore.answerOutput) }
    var answerCardSize by remember { mutableStateOf(SettingsStore.answerCardSize) }

    var hasOverlay by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    var ignoringBattery by remember { mutableStateOf(isIgnoringBattery(context)) }
    var serviceOn by remember { mutableStateOf(AssistantService.isRunning) }
    var history by remember { mutableStateOf(SettingsStore.loadHistory()) }
    var statsLaunches by remember { mutableStateOf(SettingsStore.launchCount) }
    var statsAnswers by remember { mutableStateOf(SettingsStore.answerCount) }
    var showAccessHint by remember { mutableStateOf(false) }
    var showOemHint by remember { mutableStateOf(false) }
    var videoMode by remember { mutableStateOf(SettingsStore.videoMode) }
    var stealth by remember { mutableStateOf(SettingsStore.stealthMode) }
    var bubbleColor by remember { mutableStateOf(SettingsStore.bubbleColor) }
    var filmingCustom by remember { mutableStateOf(SettingsStore.filmingCustom) }
    var updateInfo by remember { mutableStateOf<UpdateChecker.Info?>(null) }
    var updateBanner by remember { mutableStateOf<UpdateChecker.Info?>(null) }
    var updateAutoStart by remember { mutableStateOf(false) }
    var gateDecision by remember { mutableStateOf(GateChecker.cachedDecision(context)) }
    var autostartAllowed by remember { mutableStateOf(isAutostartAllowed(context)) }

    val brand = Build.MANUFACTURER.lowercase()
    val isXiaomi = brand.contains("xiaomi") || brand.contains("redmi") || brand.contains("poco")
    val isSamsung = brand.contains("samsung")

    LaunchedEffect(dark) {
        activity?.let { act ->
            val controller =
                androidx.core.view.WindowCompat.getInsetsController(act.window, act.window.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
        }
    }

    fun refreshStatuses() {
        hasOverlay = Settings.canDrawOverlays(context)
        ignoringBattery = isIgnoringBattery(context)
        autostartAllowed = isAutostartAllowed(context)
        serviceOn = AssistantService.isRunning
        history = SettingsStore.loadHistory()
        statsLaunches = SettingsStore.launchCount
        statsAnswers = SettingsStore.answerCount
    }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                refreshStatuses()
                // Keep the update banner honest: it may reappear after the
                // quiet window or disappear once the user actually updates.
                updateBanner = UpdateChecker.bannerInfo(context)
                UpdateChecker.check(context) { info ->
                    if (info != null) {
                        Handler(Looper.getMainLooper()).post {
                            updateBanner = UpdateChecker.bannerInfo(context)
                            // The user may have tapped "Пізніше" while the
                            // check was in flight: never reopen the dialog.
                            if (!UpdateChecker.isSnoozed(context, info.version)) {
                                updateInfo = info
                            }
                        }
                    }
                }
                // Re-check access on every return to the foreground: a ban or
                // min-version rule applied while the app was in the background
                // must take effect without a cold restart.
                GateChecker.checkAsync(context, force = true) { decision ->
                    gateDecision = decision
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(Unit) {
        while (true) {
            delay(1800)
            refreshStatuses()
        }
    }

    LaunchedEffect(hasOverlay) {
        if (hasOverlay) {
            Telemetry.trackFunnelOnce(context, "overlay_allowed", "Разрешил показ поверх окон")
        }
    }

    fun startServiceWith(resultCode: Int, data: Intent?) {
        if (data == null) return
        val intent = Intent(context, AssistantService::class.java).apply {
            putExtra(AssistantService.EXTRA_RESULT_CODE, resultCode)
            putExtra(AssistantService.EXTRA_RESULT_DATA, data)
        }
        ContextCompat.startForegroundService(context, intent)
        Toast.makeText(context, "Запущено. Торкніться зірки на тесті", Toast.LENGTH_LONG).show()
        serviceOn = true
    }

    val projectionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            startServiceWith(result.resultCode, result.data)
        } else {
            Toast.makeText(context, "Доступ до екрана не надано", Toast.LENGTH_SHORT).show()
        }
    }

    val notificationLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE)
            as android.media.projection.MediaProjectionManager
        projectionLauncher.launch(manager.createScreenCaptureIntent())
    }

    fun proceedLaunchInternal() {
        if (GateChecker.cachedBlocked(context)) {
            gateDecision = GateChecker.cachedDecision(context)
            return
        }
        if (SettingsStore.videoMode && BuildConfig.VIDEO_SECTION) {
            // Filming mode needs no screen capture (it would clash with the
            // screen recorder's session): answers are scripted by tap order.
            val intent = Intent(context, AssistantService::class.java)
            ContextCompat.startForegroundService(context, intent)
            serviceOn = true
            Toast.makeText(
                context,
                "Режим зйомки: натискайте зірку на кожному питанні",
                Toast.LENGTH_LONG
            ).show()
            return
        }
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            return
        }
        val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE)
            as android.media.projection.MediaProjectionManager
        projectionLauncher.launch(manager.createScreenCaptureIntent())
    }

    fun proceedLaunch() {
        proceedLaunchInternal()
    }

    fun launchAssistant() {
        if (!SettingsStore.hasOwnProvider() && !SettingsStore.hasActivePremium()) {
            screen = AppScreen.OWN_KEY
            Toast.makeText(context, "Спочатку додайте свій API-ключ", Toast.LENGTH_LONG).show()
            return
        }
        if (!Settings.canDrawOverlays(context)) {
            openOverlaySettings(context)
            return
        }
        if (SettingsStore.videoMode && BuildConfig.VIDEO_SECTION) {
            // No capture consent needed in filming mode.
            proceedLaunch()
            return
        }
        // Explain the range choice first — most people would just tap "Next".
        showAccessHint = true
    }

    fun stopAssistant() {
        val intent = Intent(context, AssistantService::class.java).setAction(AssistantService.ACTION_STOP)
        try {
            context.startService(intent)
        } catch (_: Exception) {
            context.stopService(Intent(context, AssistantService::class.java))
        }
        SettingsStore.serviceRunning = false
        serviceOn = false
        Toast.makeText(context, "Вимкнено", Toast.LENGTH_SHORT).show()
    }

    fun setThemeMode(value: String) {
        themeMode = value
        SettingsStore.themeMode = value
    }

    fun openUpdateChannel(overrideUrl: String = "") {
        val url = overrideUrl.ifBlank { BuildConfig.TG_CHANNEL_URL }.ifBlank { "https://t.me/qrewsolver" }
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: Exception) {
        }
    }

    LaunchedEffect(Unit) {
        updateBanner = UpdateChecker.bannerInfo(context)
        GateChecker.checkAsync(context) { decision ->
            gateDecision = decision
        }
    }

    fun openTelegramChannel() {
        val url = BuildConfig.TG_CHANNEL_URL
        if (url.isBlank()) return
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: Exception) {
        }
    }

    fun sendBubbleUpdate() {
        if (!AssistantService.isRunning) return
        val intent = Intent(context, AssistantService::class.java)
            .setAction(AssistantService.ACTION_UPDATE_BUBBLE)
            .putExtra(AssistantService.EXTRA_BUBBLE_SIZE, SettingsStore.bubbleSizeDp)
            .putExtra(AssistantService.EXTRA_BUBBLE_ALPHA, SettingsStore.bubbleAlpha)
            .putExtra(AssistantService.EXTRA_BUBBLE_COLOR, SettingsStore.bubbleColor)
            .putExtra(AssistantService.EXTRA_STEALTH, SettingsStore.stealthMode)
        try {
            ContextCompat.startForegroundService(context, intent)
        } catch (_: Exception) {
        }
    }

    val palette = if (dark) DarkPalette else LightPalette
    val batteryOk = ignoringBattery || autostartAllowed
    val batteryTitle = if (isXiaomi) "Автозапуск і фон" else "Робота у фоні"

    MaterialTheme(
        colorScheme = appColorScheme(palette, dark),
        typography = interTypography()
    ) {
        CompositionLocalProvider(LocalPalette provides palette) {
            updateInfo?.let { info ->
                UpdateDialog(
                    info = info,
                    autoStart = updateAutoStart,
                    onDismiss = {
                        UpdateChecker.snooze(context, info.version)
                        updateInfo = null
                        updateAutoStart = false
                        updateBanner = UpdateChecker.bannerInfo(context)
                    },
                    onOpenTelegram = { openUpdateChannel(info.telegramUrl) }
                )
            }

            gateDecision?.takeIf { it.blocked }?.let { decision ->
                val fatal = decision.code != "daily_limit"
                val canDismissGate = !fatal || decision.allowLater
                AlertDialog(
                    onDismissRequest = { if (canDismissGate) gateDecision = null },
                    containerColor = palette.card,
                    properties = androidx.compose.ui.window.DialogProperties(
                        dismissOnBackPress = canDismissGate,
                        dismissOnClickOutside = canDismissGate
                    ),
                    title = {
                        Text(
                            decision.title.ifBlank {
                                when (decision.code) {
                                    "banned" -> "Доступ заблоковано"
                                    "outdated" -> "Потрібне оновлення"
                                    "version_blocked" -> "Версію заблоковано"
                                    "daily_limit" -> "Ліміт на сьогодні вичерпано"
                                    else -> "Сервіс тимчасово зупинено"
                                }
                            },
                            color = palette.ink,
                            fontWeight = FontWeight.Bold
                        )
                    },
                    text = {
                        Column {
                            Text(
                                decision.message.ifBlank {
                                    when (decision.code) {
                                        "banned" -> "Доступ до Solver для цього встановлення заблоковано адміністратором."
                                        "outdated" -> "Ви користуєтеся застарілою версією Solver. Оновіть застосунок, щоб продовжити користуватися."
                                        "daily_limit" -> "Вичерпано денний ліміт відповідей. Ліміт оновиться завтра."
                                        else -> "Сервіс тимчасово зупинено. Спробуйте пізніше або слідкуйте за каналом."
                                    }
                                },
                                color = palette.body,
                                fontSize = 13.5.sp,
                                lineHeight = 19.sp
                            )
                            if (decision.reason.isNotBlank() && decision.code != "banned" &&
                                !decision.message.contains(decision.reason)
                            ) {
                                Spacer(Modifier.height(8.dp))
                                Text("Причина: ${decision.reason}", color = palette.muted, fontSize = 13.sp)
                            }
                        }
                    },
                    confirmButton = {
                        if (decision.showTelegram) {
                            TextButton(onClick = {
                                if (canDismissGate) gateDecision = null
                                val url = decision.tgChannelUrl.ifBlank { BuildConfig.TG_CHANNEL_URL }
                                    .ifBlank { "https://t.me/qrewsolver" }
                                try {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                                } catch (_: Exception) {
                                }
                            }) { Text("Наш Telegram-канал", color = palette.accent) }
                        }
                    },
                    dismissButton = if (canDismissGate) {
                        {
                            TextButton(onClick = { gateDecision = null }) { Text("Пізніше", color = palette.muted) }
                        }
                    } else null
                )
            }

            if (!onboardingDone) {
                OnboardingScreen(
                    hasOverlay = hasOverlay,
                    batteryOk = batteryOk,
                    isXiaomi = isXiaomi,
                    isSamsung = isSamsung,
                    onOpenOverlay = { openOverlaySettings(context) },
                    onBatteryClick = { showOemHint = true },
                    onFinish = {
                        SettingsStore.onboardingCompleted = true
                        onboardingDone = true
                        screen = AppScreen.HOME
                    },
                    onOpenKeySettings = {
                        SettingsStore.onboardingCompleted = true
                        onboardingDone = true
                        screen = AppScreen.OWN_KEY
                    },
                    onStartAssistant = {
                        SettingsStore.onboardingCompleted = true
                        onboardingDone = true
                        launchAssistant()
                    }
                )
            } else {
                Scaffold(
                    containerColor = palette.bg,
                    bottomBar = {
                        Column {
                            HorizontalDivider(color = palette.stroke, thickness = 1.dp)
                            NavigationBar(
                                containerColor = palette.card,
                                tonalElevation = 0.dp,
                                modifier = Modifier.navigationBarsPadding()
                            ) {
                                NavItem(AppScreen.HOME, Icons.Filled.Home, screen) { screen = it }
                                if (BuildConfig.VIDEO_SECTION) {
                                    NavItem(AppScreen.VIDEO, Icons.Filled.PlayArrow, screen) { screen = it }
                                }
                                NavItem(AppScreen.HISTORY, Icons.AutoMirrored.Filled.List, screen) { screen = it }
                                NavItem(AppScreen.SETTINGS, Icons.Filled.Settings, screen) { screen = it }
                            }
                        }
                    }
                ) { padding ->
                    Box(
                        Modifier
                            .fillMaxSize()
                            .padding(padding)
                            .background(palette.bg)
                    ) {
                        AnimatedContent(
                            targetState = screen,
                            transitionSpec = {
                                fadeIn(tween(220)) togetherWith fadeOut(tween(140))
                            },
                            label = "screen"
                        ) { currentScreen ->
                            when (currentScreen) {
                                AppScreen.HOME -> HomeScreen(
                                    serviceOn = serviceOn,
                                    hasOverlay = hasOverlay,
                                    batteryOk = batteryOk,
                                    dark = dark,
                                    onToggleTheme = { setThemeMode(if (dark) "light" else "dark") },
                                    mode = mode,
                                    onModeChange = {
                                        mode = it
                                        SettingsStore.mode = it
                                    },
                                    onStart = { launchAssistant() },
                                    onStop = { stopAssistant() },
                                    onOverlayClick = { openOverlaySettings(context) },
                                    onBatteryClick = { showOemHint = true },
                                    onOpenOwnKey = { screen = AppScreen.OWN_KEY },
                                    onOpenHistory = { screen = AppScreen.HISTORY },
                                    history = history,
                                    statsLaunches = statsLaunches,
                                    statsAnswers = statsAnswers,
                                    updateBanner = updateBanner,
                                    onUpdateOpen = {
                                        updateBanner?.let {
                                            updateAutoStart = false
                                            updateInfo = it
                                        }
                                    },
                                    onUpdateAction = {
                                        updateBanner?.let {
                                            updateAutoStart = true
                                            updateInfo = it
                                        }
                                    },
                                    onUpdateHide = {
                                        updateBanner?.let { info ->
                                            UpdateChecker.hideBanner(context, info.version)
                                            updateBanner = null
                                        }
                                    }
                                )
                                AppScreen.VIDEO -> VideoScreen(
                                    videoMode = videoMode,
                                    onVideoModeChange = {
                                        videoMode = it
                                        SettingsStore.videoMode = it
                                    },
                                    serviceOn = serviceOn,
                                    hasOverlay = hasOverlay,
                                    onStart = { launchAssistant() },
                                    onStop = { stopAssistant() },
                                    customAnswers = filmingCustom,
                                    onCustomCount = { n ->
                                        val resized = List(n) { i -> filmingCustom.getOrNull(i) ?: "" }
                                        filmingCustom = resized
                                        SettingsStore.filmingCustom = resized
                                    },
                                    onCustomLetter = { idx, letter ->
                                        val updated = filmingCustom.toMutableList()
                                        if (idx in updated.indices) {
                                            updated[idx] = letter
                                            filmingCustom = updated
                                            SettingsStore.filmingCustom = updated
                                        }
                                    },
                                    onResetCustom = {
                                        val defaults = PresetAnswers.filming8.map { it.letter }
                                        filmingCustom = defaults
                                        SettingsStore.filmingCustom = defaults
                                    }
                                )
                                AppScreen.OWN_KEY -> OwnKeyScreen(
                                    onBack = { screen = AppScreen.SETTINGS }
                                )
                                AppScreen.SETTINGS -> SettingsScreen(
                                    themeMode = themeMode,
                                    onThemeMode = { setThemeMode(it) },
                                    bubbleDp = bubbleDp,
                                    onBubbleChange = {
                                        bubbleDp = it
                                        SettingsStore.bubbleSizeDp = it.toInt()
                                        sendBubbleUpdate()
                                    },
                                    bubbleAlpha = bubbleAlpha,
                                    onBubbleAlphaChange = {
                                        bubbleAlpha = it
                                        SettingsStore.bubbleAlpha = it
                                        sendBubbleUpdate()
                                    },
                                    answerOutput = answerOutput,
                                    onAnswerOutput = {
                                        answerOutput = it
                                        SettingsStore.answerOutput = it
                                    },
                                    answerCardSize = answerCardSize,
                                    onAnswerCardSize = {
                                        answerCardSize = it
                                        SettingsStore.answerCardSize = it
                                    },
                                    showExplanation = showExplanation,
                                    onShowExplanation = {
                                        showExplanation = it
                                        SettingsStore.showExplanation = it
                                    },
                                    vibration = vibration,
                                    onVibration = {
                                        vibration = it
                                        SettingsStore.vibration = it
                                    },
                                    answerDisplay = answerDisplay,
                                    onAnswerDisplay = {
                                        answerDisplay = it
                                        SettingsStore.answerDisplay = it
                                    },
                                    answerHoldSec = answerHoldSec,
                                    onAnswerHoldSec = {
                                        answerHoldSec = it
                                        SettingsStore.answerHoldSec = it
                                    },
                                    stealth = stealth,
                                    onStealth = {
                                        stealth = it
                                        SettingsStore.stealthMode = it
                                        sendBubbleUpdate()
                                        Telemetry.trackEvent(
                                            context, "stealth_changed",
                                            JSONObject().put("enabled", it)
                                        )
                                    },
                                    bubbleColor = bubbleColor,
                                    onBubbleColor = {
                                        bubbleColor = it
                                        SettingsStore.bubbleColor = it
                                        sendBubbleUpdate()
                                        Telemetry.trackEvent(
                                            context, "bubble_color_changed",
                                            JSONObject().put("index", it)
                                        )
                                    },
                                    onOpenOwnKey = { screen = AppScreen.OWN_KEY },
                                    onOpenTelegram = { openTelegramChannel() },
                                    onUpdateFound = { updateInfo = it },
                                    statsLaunches = statsLaunches,
                                    statsAnswers = statsAnswers
                                )
                                AppScreen.HISTORY -> HistoryScreen(
                                    history = history,
                                    onClear = {
                                        SettingsStore.clearHistory()
                                        history = emptyList()
                                    },
                                    onGoHome = { screen = AppScreen.HOME }
                                )
                            }
                        }
                    }
                }
            }

            if (showAccessHint) {
                AlertDialog(
                    onDismissRequest = { showAccessHint = false },
                    containerColor = palette.card,
                    title = {
                        Text(
                            "Доступ до екрана",
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold,
                            color = palette.ink
                        )
                    },
                    text = {
                        Text(
                            if (Build.VERSION.SDK_INT >= 34) {
                                "У системному вікні НЕ натискайте одразу «Далі».\n\n" +
                                    "Спочатку в полі «Діапазон» перемкніть з «Показати один додаток» на «Показати весь екран» — і тільки після цього натискайте «Далі»."
                            } else {
                                "У системному вікні натисніть «Почати» (або «Дозволити»), щоб дати доступ до екрана."
                            },
                            fontSize = 13.5.sp,
                            lineHeight = 19.sp,
                            color = palette.body
                        )
                    },
                    confirmButton = {
                        TextButton(onClick = {
                            showAccessHint = false
                            proceedLaunch()
                        }) {
                            Text("Зрозуміло, продовжити", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = palette.accent)
                        }
                    },
                    dismissButton = {
                        TextButton(onClick = { showAccessHint = false }) {
                            Text("Скасувати", fontSize = 14.sp, color = palette.muted)
                        }
                    }
                )
            }

            if (showOemHint) {
                val hintText = when {
                    isXiaomi -> "Для Xiaomi (HyperOS) потрібно:\n\n1) Автозапуск для Solver — увімкнути.\n2) Батарея застосунку — «Без обмежень».\n\nІнакше система зупинятиме зірку у фоні."
                    isSamsung -> "Для Samsung (One UI) потрібно:\n\n1) Батарея застосунку — «Необмежено».\n2) Прибрати Solver зі списку «сплячих» застосунків\n\nІнакше система зупинятиме зірку у фоні."
                    else -> "Дозвольте роботу у фоні без обмежень, щоб система не зупиняла помічника."
                }
                AlertDialog(
                    onDismissRequest = { showOemHint = false },
                    containerColor = palette.card,
                    title = {
                        Text(
                            batteryTitle,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.Bold,
                            color = palette.ink
                        )
                    },
                    text = {
                        Text(hintText, fontSize = 13.5.sp, lineHeight = 19.sp, color = palette.body)
                    },
                    confirmButton = {
                        TextButton(onClick = {
                            showOemHint = false
                            openBatterySettings(context, isXiaomi)
                        }) {
                            Text("Відкрити налаштування", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = palette.accent)
                        }
                    },
                    dismissButton = {
                        TextButton(onClick = { showOemHint = false }) {
                            Text("Скасувати", fontSize = 14.sp, color = palette.muted)
                        }
                    }
                )
            }
        }
    }
}

private fun isIgnoringBattery(context: Context): Boolean {
    val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    return pm.isIgnoringBatteryOptimizations(context.packageName)
}

/**
 * Best-effort Xiaomi/HyperOS autostart check via AppOps (op 10008).
 * The battery exemption alone does not reflect the autostart toggle, which
 * made the access row keep showing "Дозволити" after autostart was granted.
 */
private fun isAutostartAllowed(context: Context): Boolean {
    return try {
        val ops = context.getSystemService("appops") as? android.app.AppOpsManager ?: return false
        val checkOp = ops.javaClass.getMethod(
            "checkOpNoThrow",
            java.lang.Integer.TYPE,
            java.lang.Integer.TYPE,
            String::class.java
        )
        val result = checkOp.invoke(
            ops, 10008, android.os.Process.myUid(), context.packageName
        ) as Int
        result == android.app.AppOpsManager.MODE_ALLOWED
    } catch (_: Exception) {
        false
    }
}

private fun openOverlaySettings(context: Context) {
    try {
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${context.packageName}")
        )
        context.startActivity(intent)
    } catch (_: Exception) {
        try {
            context.startActivity(
                Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:${context.packageName}")
                )
            )
        } catch (_: Exception) {
        }
    }
    Toast.makeText(context, "Дозвольте поверх інших програм", Toast.LENGTH_LONG).show()
}

private fun openBatterySettings(context: Context, isXiaomi: Boolean) {
    if (isXiaomi) {
        try {
            val autostart = Intent().setComponent(
                android.content.ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.permcenter.autostart.AutoStartManagementActivity"
                )
            )
            if (autostart.resolveActivity(context.packageManager) != null) {
                context.startActivity(autostart)
                return
            }
        } catch (_: Exception) {
        }
    }
    try {
        val intent = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:${context.packageName}")
        )
        context.startActivity(intent)
    } catch (_: Exception) {
        try {
            // Literal action string: the constant only exists on API 30+.
            context.startActivity(Intent("android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS"))
        } catch (_: Exception) {
            try {
                context.startActivity(
                    Intent(
                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:${context.packageName}")
                    )
                )
            } catch (_: Exception) {
            }
        }
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.NavItem(
    target: AppScreen,
    icon: ImageVector,
    current: AppScreen,
    onSelect: (AppScreen) -> Unit
) {
    val p = LocalPalette.current
    NavigationBarItem(
        selected = current == target,
        onClick = { onSelect(target) },
        icon = { Icon(icon, contentDescription = target.title, modifier = Modifier.size(22.dp)) },
        label = {
            Text(
                target.title,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        colors = NavigationBarItemDefaults.colors(
            selectedIconColor = p.accent,
            selectedTextColor = p.accent,
            indicatorColor = p.accentSoft2,
            unselectedIconColor = p.muted,
            unselectedTextColor = p.muted
        )
    )
}

@Composable
private fun HomeScreen(
    serviceOn: Boolean,
    hasOverlay: Boolean,
    batteryOk: Boolean,
    dark: Boolean,
    onToggleTheme: () -> Unit,
    mode: AssistMode,
    onModeChange: (AssistMode) -> Unit,
    onStart: () -> Unit,
    onStop: () -> Unit,
    onOverlayClick: () -> Unit,
    onBatteryClick: () -> Unit,
    onOpenOwnKey: () -> Unit = {},
    onOpenHistory: () -> Unit = {},
    history: List<HistoryItem> = emptyList(),
    statsLaunches: Int = 0,
    statsAnswers: Int = 0,
    updateBanner: UpdateChecker.Info? = null,
    onUpdateOpen: () -> Unit = {},
    onUpdateAction: () -> Unit = {},
    onUpdateHide: () -> Unit = {}
) {
    val p = LocalPalette.current
    val todayAnswers = SettingsStore.todayAnswerCount()
    val ownCfg = SettingsStore.ownProviderConfig()
    val ownPreset = OwnProviders.byId(SettingsStore.ownProvider)
    val premiumActive = SettingsStore.hasActivePremium()
    val hasAccess = ownCfg != null || premiumActive

    ScreenColumn {
        // Header: brand + quiet theme switch
        Row(verticalAlignment = Alignment.CenterVertically) {
            LogoBox(38)
            Spacer(Modifier.width(11.dp))
            Text(
                buildAnnotatedString {
                    append("Solver")
                    withStyle(SpanStyle(color = p.accent)) { append(".") }
                },
                fontSize = 22.sp,
                fontWeight = FontWeight.ExtraBold,
                color = p.ink,
                modifier = Modifier.weight(1f)
            )
            Box(
                Modifier
                    .size(40.dp)
                    .shadow(
                        elevation = if (p.isDark) 0.dp else 4.dp,
                        shape = CircleShape,
                        ambientColor = Color(0xFF1C2050).copy(alpha = 0.06f),
                        spotColor = Color(0xFF1C2050).copy(alpha = 0.10f)
                    )
                    .clip(CircleShape)
                    .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
                    .border(1.dp, p.stroke, CircleShape)
                    .clickable(onClick = onToggleTheme),
                contentAlignment = Alignment.Center
            ) {
                if (dark) {
                    Text("☀", fontSize = 17.sp, color = p.body, textAlign = TextAlign.Center)
                } else {
                    Icon(
                        painter = painterResource(R.drawable.ic_moon),
                        contentDescription = "Темна тема",
                        tint = p.body,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        }

        // Quiet update reminder.
        var shownBanner by remember { mutableStateOf(updateBanner) }
        LaunchedEffect(updateBanner) {
            if (updateBanner != null) shownBanner = updateBanner
        }
        AnimatedVisibility(
            visible = updateBanner != null,
            enter = fadeIn(tween(220)) + expandVertically(tween(260)),
            exit = fadeOut(tween(140)) + shrinkVertically(tween(200))
        ) {
            (updateBanner ?: shownBanner)?.let { banner ->
                UpdateBannerCard(
                    version = banner.version,
                    onOpen = onUpdateOpen,
                    onUpdate = onUpdateAction,
                    onHide = onUpdateHide
                )
            }
        }

        // Rich dark hero card.
        val heroShape = RoundedCornerShape(28.dp)
        val infinite = rememberInfiniteTransition(label = "heroPulse")
        val pulse by infinite.animateFloat(
            initialValue = 1f,
            targetValue = 0.35f,
            animationSpec = infiniteRepeatable(tween(1100), RepeatMode.Reverse),
            label = "heroPulseAlpha"
        )
        val heroPill = when {
            serviceOn -> "АКТИВНО"
            !hasAccess -> "ПОТРІБЕН КЛЮЧ"
            !hasOverlay -> "ПОТРІБЕН ДОЗВІЛ"
            else -> "ГОТОВО ДО ЗАПУСКУ"
        }
        val heroDot = when {
            serviceOn -> p.success
            !hasAccess || !hasOverlay -> Color(0xFFFFC66B)
            else -> Color(0xFF9EA6FF)
        }
        val heroTitle = when {
            serviceOn -> "Помічник працює"
            !hasAccess -> "Підключіть доступ"
            !hasOverlay -> "Дозвольте показ"
            else -> "Усе готово"
        }
        val heroSubtitle = when {
            serviceOn -> "Натисніть кнопку на екрані тесту."
            !hasAccess -> "Додайте API-ключ — це безкоштовно."
            !hasOverlay -> "Щоб кнопка була видна на тесті."
            else -> "Запустіть перед початком тесту."
        }
        Box(
            Modifier
                .fillMaxWidth()
                .shadow(
                    elevation = if (p.isDark) 0.dp else 20.dp,
                    shape = heroShape,
                    ambientColor = p.accent.copy(alpha = 0.20f),
                    spotColor = p.accent.copy(alpha = 0.32f)
                )
                .clip(heroShape)
                .background(Brush.linearGradient(listOf(p.heroStart, p.heroEnd)))
                .border(1.dp, Color.White.copy(alpha = 0.08f), heroShape)
        ) {
            Box(
                Modifier
                    .size(250.dp)
                    .align(Alignment.TopEnd)
                    .offset(x = 90.dp, y = (-100).dp)
                    .background(
                        Brush.radialGradient(
                            listOf(p.accent2.copy(alpha = 0.55f), Color.Transparent)
                        ),
                        CircleShape
                    )
            )
            Box(
                Modifier
                    .size(190.dp)
                    .align(Alignment.BottomStart)
                    .offset(x = (-80).dp, y = 80.dp)
                    .background(
                        Brush.radialGradient(
                            listOf(p.accent.copy(alpha = 0.42f), Color.Transparent)
                        ),
                        CircleShape
                    )
            )
            Column(
                Modifier.padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Row(
                        Modifier
                            .clip(RoundedCornerShape(50))
                            .background(Color.White.copy(alpha = 0.10f))
                            .border(1.dp, Color.White.copy(alpha = 0.14f), RoundedCornerShape(50))
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(heroDot.copy(alpha = if (serviceOn) pulse else 1f))
                        )
                        Spacer(Modifier.width(7.dp))
                        Text(
                            heroPill,
                            fontSize = 9.5.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.8.sp,
                            color = Color.White.copy(alpha = 0.88f)
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    Box(
                        Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.09f))
                            .border(1.dp, Color.White.copy(alpha = 0.12f), CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Text("✦", fontSize = 15.sp, color = Color.White.copy(alpha = 0.90f))
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(
                        heroTitle,
                        fontSize = 26.sp,
                        lineHeight = 31.sp,
                        fontWeight = FontWeight.ExtraBold,
                        color = p.heroText
                    )
                    Text(
                        heroSubtitle,
                        fontSize = 13.sp,
                        lineHeight = 18.sp,
                        color = p.heroSub
                    )
                }
                Spacer(Modifier.height(2.dp))
                if (serviceOn) {
                    HeroGhostButton(
                        text = "Вимкнути",
                        onClick = onStop,
                        icon = Icons.Filled.Close
                    )
                } else {
                    HeroPrimaryButton(
                        text = when {
                            !hasAccess -> "Додати ключ"
                            !hasOverlay -> "Дозволити показ"
                            else -> "Запустити"
                        },
                        onClick = onStart,
                        icon = if (hasAccess && hasOverlay) Icons.Filled.PlayArrow else null
                    )
                }
            }
        }

        // Readiness tiles — always show what is ready and what needs attention.
        SectionHeader("Готовність")
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            StatusTile(
                title = "Ключ",
                value = when {
                    ownCfg != null -> "Готово"
                    premiumActive -> "Активовано"
                    else -> "Додати"
                },
                done = hasAccess,
                modifier = Modifier.weight(1f),
                onClick = onOpenOwnKey
            )
            StatusTile(
                title = "Поверх вікон",
                value = if (hasOverlay) "Готово" else "Дозволити",
                done = hasOverlay,
                modifier = Modifier.weight(1f),
                onClick = onOverlayClick
            )
            StatusTile(
                title = "Фон",
                value = if (batteryOk) "Готово" else "Дозволити",
                done = batteryOk,
                modifier = Modifier.weight(1f),
                onClick = onBatteryClick
            )
        }

        // Compact mode grid (2x2) with clear selected state.
        SectionHeader("Режим відповідей")
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            AssistMode.values().toList().chunked(2).forEach { rowItems ->
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    rowItems.forEach { item ->
                        ModeTile(
                            item = item,
                            selected = mode == item,
                            modifier = Modifier.weight(1f),
                            onClick = { onModeChange(item) }
                        )
                    }
                    if (rowItems.size == 1) Spacer(Modifier.weight(1f))
                }
            }
        }

        // Device activity snapshot.
        SectionHeader("Активність")
        AppCard(padding = 16.dp, spacing = 0.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                MetricCell("Сьогодні", todayAnswers, Modifier.weight(1f))
                Box(Modifier.width(1.dp).height(38.dp).background(p.stroke))
                MetricCell("Відповідей", statsAnswers, Modifier.weight(1f))
                Box(Modifier.width(1.dp).height(38.dp).background(p.stroke))
                MetricCell("Запусків", statsLaunches, Modifier.weight(1f))
            }
        }

        if (history.isNotEmpty()) {
            val last = history.first()
            SectionHeader("Остання відповідь")
            AppCard(onClick = onOpenHistory, padding = 16.dp, spacing = 6.dp) {
                if (last.question.isNotBlank()) {
                    Text(
                        last.question,
                        fontSize = 12.sp,
                        color = p.muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Text(
                    last.answer,
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink,
                    lineHeight = 20.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (last.timeMs > 0) {
                        Text(
                            SimpleDateFormat("dd.MM • HH:mm", Locale("uk")).format(Date(last.timeMs)),
                            fontSize = 11.sp,
                            color = p.faint
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    Text("Історія →", fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, color = p.accent)
                }
            }
        }

        Spacer(Modifier.height(2.dp))
    }
}

@Composable
private fun StatusTile(
    title: String,
    value: String,
    done: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val p = LocalPalette.current
    AppCard(modifier = modifier, onClick = onClick, padding = 12.dp, spacing = 8.dp) {
        StatusMark(done = done, size = 26.dp)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                title,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = p.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                value,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                color = if (done) p.success else p.warning,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun ModeTile(
    item: AssistMode,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val p = LocalPalette.current
    SelectableCard(
        selected = selected,
        onClick = onClick,
        modifier = modifier,
        padding = 13.dp
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(11.dp))
                    .background(
                        if (selected) Brush.linearGradient(listOf(p.accentFill, p.accent2))
                        else SolidColor(p.card)
                    )
                    .border(1.dp, if (selected) Color.Transparent else p.stroke, RoundedCornerShape(11.dp)),
                contentAlignment = Alignment.Center
            ) {
                val tint = if (selected) p.onAccent else p.accent
                when (item) {
                    AssistMode.FAST -> Icon(
                        painter = painterResource(R.drawable.ic_star),
                        contentDescription = null,
                        tint = tint,
                        modifier = Modifier.size(17.dp)
                    )
                    AssistMode.BALANCED -> Icon(Icons.Filled.CheckCircle, null, tint = tint, modifier = Modifier.size(18.dp))
                    AssistMode.AUTO -> Icon(Icons.Filled.Refresh, null, tint = tint, modifier = Modifier.size(18.dp))
                    AssistMode.MAX -> Icon(Icons.Filled.Star, null, tint = tint, modifier = Modifier.size(18.dp))
                }
            }
            Spacer(Modifier.width(9.dp))
            Text(
                item.title,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (selected) p.accentDeep else p.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Text(
            item.description,
            fontSize = 11.5.sp,
            color = p.muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun MetricCell(label: String, value: Int, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Column(modifier = modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value.toString(), fontSize = 21.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
        Spacer(Modifier.height(2.dp))
        Text(label, fontSize = 11.sp, color = p.muted, maxLines = 1)
    }
}

@Composable
private fun UpdateBannerCard(
    version: String,
    onOpen: () -> Unit,
    onUpdate: () -> Unit,
    onHide: () -> Unit
) {
    val p = LocalPalette.current
    AppCard(onClick = onOpen, padding = 0.dp, spacing = 0.dp) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, end = 4.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Brush.linearGradient(listOf(p.accentFill, p.accent2))),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Filled.Refresh,
                    contentDescription = null,
                    tint = p.onAccent,
                    modifier = Modifier.size(17.dp)
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    "Доступне оновлення",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    "Версія $version",
                    fontSize = 11.5.sp,
                    color = p.muted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(Modifier.width(6.dp))
            Box(
                Modifier
                    .heightIn(min = 34.dp)
                    .clip(RoundedCornerShape(50))
                    .background(Brush.linearGradient(listOf(p.accentFill, p.accent2)))
                    .clickable(onClick = onUpdate)
                    .padding(horizontal = 13.dp, vertical = 6.dp),
                contentAlignment = Alignment.Center
            ) {
                Text("Оновити", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = p.onAccent)
            }
            Box(
                Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onHide),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Filled.Close,
                    contentDescription = "Сховати нагадування",
                    tint = p.muted,
                    modifier = Modifier.size(14.dp)
                )
            }
        }
    }
}

@Composable
private fun VideoScreen(
    videoMode: Boolean,
    onVideoModeChange: (Boolean) -> Unit,
    serviceOn: Boolean,
    hasOverlay: Boolean,
    onStart: () -> Unit,
    onStop: () -> Unit,
    customAnswers: List<String>,
    onCustomCount: (Int) -> Unit,
    onCustomLetter: (Int, String) -> Unit,
    onResetCustom: () -> Unit
) {
    val p = LocalPalette.current
    ScreenColumn {
        ScreenHeader(title = "Відео", subtitle = "Окремий розділ для зйомки ролика")

        AppCard(padding = 16.dp) {
            SettingToggle("Режим зйомки", videoMode, onVideoModeChange)
            Text(
                "Без захоплення екрана (запис не перебивається): натискайте зірку на кожному питанні по порядку — кнопка покаже готову відповідь літерою.",
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
                color = p.muted
            )
        }

        if (BuildConfig.VIDEO_SECTION) {
            AppCard(padding = 16.dp) {
                Text("Свої відповіді для зйомки", fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                Text(
                    "Постав кількість питань і для кожного обери літеру правильного варіанту. При запуску відповіді йтимуть саме в цьому порядку.",
                    fontSize = 12.5.sp,
                    lineHeight = 17.sp,
                    color = p.muted
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OutlinedButton(
                        onClick = { onCustomCount((customAnswers.size - 1).coerceAtLeast(1)) },
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Text("−", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = p.accent)
                    }
                    Text(
                        "Питань: ${customAnswers.size}",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = p.ink,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedButton(
                        onClick = { onCustomCount((customAnswers.size + 1).coerceAtMost(30)) },
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Text("+", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = p.accent)
                    }
                }
                val letterOptions = listOf("A", "B", "C", "D", "E", "F")
                customAnswers.forEachIndexed { idx, selected ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            "${idx + 1}.",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = p.ink,
                            modifier = Modifier.width(30.dp)
                        )
                        letterOptions.forEach { letter ->
                            val isSelected = selected == letter
                            Box(
                                Modifier
                                    .size(38.dp)
                                    .clip(CircleShape)
                                    .background(if (isSelected) p.accentFill else p.soft)
                                    .border(1.dp, if (isSelected) p.accentFill else p.stroke, CircleShape)
                                    .clickable { onCustomLetter(idx, letter) },
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    letter,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (isSelected) p.onAccent else p.body
                                )
                            }
                        }
                    }
                }
                LinkButton("Повернути стандартні", onClick = onResetCustom)
            }
        }

        if (!serviceOn) {
            PrimaryButton(
                text = if (hasOverlay) "Запустити помічника" else "Дозволити поверх вікон",
                onClick = onStart,
                icon = Icons.Filled.PlayArrow
            )
        } else {
            SecondaryButton(
                text = "Вимкнути помічника",
                onClick = onStop,
                icon = Icons.Filled.Close
            )
        }

        Text(
            if (videoMode) {
                "Активно: відкривайте тест і натискайте зірку на кожному запитанні."
            } else {
                "Увімкніть режим зйомки вище — і запускайте помічника."
            },
            fontSize = 12.5.sp,
            lineHeight = 17.sp,
            color = p.muted
        )
        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun SettingsScreen(
    themeMode: String,
    onThemeMode: (String) -> Unit,
    bubbleDp: Float,
    onBubbleChange: (Float) -> Unit,
    bubbleAlpha: Float,
    onBubbleAlphaChange: (Float) -> Unit,
    answerOutput: String,
    onAnswerOutput: (String) -> Unit,
    answerCardSize: String,
    onAnswerCardSize: (String) -> Unit,
    showExplanation: Boolean,
    onShowExplanation: (Boolean) -> Unit,
    vibration: Boolean,
    onVibration: (Boolean) -> Unit,
    answerDisplay: String,
    onAnswerDisplay: (String) -> Unit,
    answerHoldSec: Int,
    onAnswerHoldSec: (Int) -> Unit,
    stealth: Boolean,
    onStealth: (Boolean) -> Unit,
    bubbleColor: Int,
    onBubbleColor: (Int) -> Unit,
    onOpenOwnKey: () -> Unit,
    onOpenTelegram: () -> Unit,
    onUpdateFound: (UpdateChecker.Info) -> Unit,
    statsLaunches: Int,
    statsAnswers: Int
) {
    val p = LocalPalette.current
    val context = LocalContext.current
    var updateChecking by remember { mutableStateOf(false) }
    var updateCheckMessage by remember { mutableStateOf("") }
    var bubbleExpanded by remember { mutableStateOf(false) }
    var aboutExpanded by remember { mutableStateOf(false) }
    val ownPreset = OwnProviders.byId(SettingsStore.ownProvider)
    val ownCfg = SettingsStore.ownProviderConfig()
    val ownKeyCount = SettingsStore.ownKeys(ownPreset.id).size
    val ownSummary = if (ownCfg != null) {
        ownPreset.label + " · " + ownCfg.model + (if (ownKeyCount > 1) " · ключів: $ownKeyCount" else "")
    } else {
        ownPreset.label + " · ключ не додано"
    }
    ScreenColumn {
        ScreenHeader(title = "Налаштування")

        // Prominent, always-tappable entry to API key & model settings.
        AppCard(onClick = onOpenOwnKey, padding = 16.dp, spacing = 0.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(Brush.linearGradient(listOf(p.accentFill, p.accent2))),
                    contentAlignment = Alignment.Center
                ) {
                    Text("API", fontSize = 11.sp, fontWeight = FontWeight.ExtraBold, color = p.onAccent)
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text("API-ключ і модель", fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                    Text(
                        ownSummary,
                        fontSize = 12.sp,
                        color = if (ownCfg != null) p.muted else p.warning,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Spacer(Modifier.width(8.dp))
                Box(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(p.accentSoft2)
                        .padding(horizontal = 11.dp, vertical = 7.dp)
                ) {
                    Text(
                        if (ownCfg != null) "Змінити" else "Додати",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = p.accentDeep
                    )
                }
            }
        }

        SectionLabel("Відповідь на екрані")
        AppCard(padding = 16.dp) {
            Text("Вивід відповіді", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ChoiceChip("Картка", answerOutput == "card") { onAnswerOutput("card") }
                ChoiceChip("У кнопці", answerOutput == "button") { onAnswerOutput("button") }
            }
            if (answerOutput == "card") {
                Text("Розмір вікна", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceChip("Мала", answerCardSize == AnswerCardMetrics.COMPACT) {
                        onAnswerCardSize(AnswerCardMetrics.COMPACT)
                    }
                    ChoiceChip("Середня", answerCardSize == AnswerCardMetrics.NORMAL) {
                        onAnswerCardSize(AnswerCardMetrics.NORMAL)
                    }
                    ChoiceChip("Велика", answerCardSize == AnswerCardMetrics.LARGE) {
                        onAnswerCardSize(AnswerCardMetrics.LARGE)
                    }
                }
                Text(
                    "Мала картка майже не закриває питання й варіанти.",
                    fontSize = 11.5.sp,
                    lineHeight = 15.sp,
                    color = p.muted
                )
            }
            Text("Що показувати", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ChoiceChip("Літера", answerDisplay == "letter") { onAnswerDisplay("letter") }
                ChoiceChip("Текст", answerDisplay == "text") { onAnswerDisplay("text") }
                ChoiceChip("Разом", answerDisplay == "both") { onAnswerDisplay("both") }
            }
            Text("Тримати відповідь", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ChoiceChip("5 с", answerHoldSec == 5) { onAnswerHoldSec(5) }
                ChoiceChip("10 с", answerHoldSec == 10) { onAnswerHoldSec(10) }
                ChoiceChip("20 с", answerHoldSec == 20) { onAnswerHoldSec(20) }
                ChoiceChip("Завжди", answerHoldSec == 0) { onAnswerHoldSec(0) }
            }
        }

        SectionLabel("Застосунок")
        AppCard(padding = 16.dp) {
            Text("Тема", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ChoiceChip("Світла", themeMode == "light") { onThemeMode("light") }
                ChoiceChip("Темна", themeMode == "dark") { onThemeMode("dark") }
                ChoiceChip("Системна", themeMode == "system") { onThemeMode("system") }
            }
            HorizontalDivider(color = p.stroke)
            SettingToggle("Коротке пояснення", showExplanation, onShowExplanation)
            HorizontalDivider(color = p.stroke)
            SettingToggle("Вібрація", vibration, onVibration)
            HorizontalDivider(color = p.stroke)
            SettingToggle(
                title = "Стелс-режим",
                checked = stealth,
                onChange = onStealth,
                subtitle = "Приглушена кнопка й картка, без вібрації."
            )
        }

        ExpandableCard(
            title = "Кнопка на екрані",
            subtitle = "Розмір, прозорість і колір",
            expanded = bubbleExpanded,
            onToggle = { bubbleExpanded = !bubbleExpanded }
        ) {
            SliderRow(title = "Розмір зірки", value = "${bubbleDp.toInt()} dp")
            Slider(
                value = bubbleDp,
                onValueChange = onBubbleChange,
                valueRange = 40f..76f,
                steps = 8,
                colors = sliderColors()
            )
            HorizontalDivider(color = p.stroke)
            SliderRow(title = "Прозорість зірки", value = "${(bubbleAlpha * 100).toInt()}%")
            Slider(
                value = bubbleAlpha,
                onValueChange = onBubbleAlphaChange,
                valueRange = 0.25f..1f,
                steps = 14,
                colors = sliderColors()
            )
            HorizontalDivider(color = p.stroke)
            Text("Колір зірки", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                val schemeColors = listOf(
                    Color(0xFF34343F) to "Корал",
                    Color(0xFF3B82F6) to "Синя",
                    Color(0xFF10B981) to "Зелена",
                    Color(0xFF8B5CF6) to "Фіолет",
                    Color(0xFFFFFFFF) to "Біла"
                )
                schemeColors.forEachIndexed { idx, entry ->
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(
                            Modifier
                                .size(38.dp)
                                .clip(CircleShape)
                                .background(entry.first)
                                .border(
                                    if (bubbleColor == idx) 2.dp else 1.dp,
                                    if (bubbleColor == idx) p.accent else p.strokeStrong,
                                    CircleShape
                                )
                                .clickable { onBubbleColor(idx) },
                            contentAlignment = Alignment.Center
                        ) {
                            if (bubbleColor == idx) {
                                Text(
                                    "✓",
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (idx == 4) Color(0xFF141821) else Color.White
                                )
                            }
                        }
                        Spacer(Modifier.height(3.dp))
                        Text(entry.second, fontSize = 10.sp, color = p.muted)
                    }
                }
            }
        }

        ExpandableCard(
            title = "Про застосунок",
            subtitle = "Версія ${BuildConfig.VERSION_NAME}",
            expanded = aboutExpanded,
            onToggle = { aboutExpanded = !aboutExpanded }
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Запусків", fontSize = 13.5.sp, color = p.body, modifier = Modifier.weight(1f))
                Text("$statsLaunches", fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Відповідей отримано", fontSize = 13.5.sp, color = p.body, modifier = Modifier.weight(1f))
                Text("$statsAnswers", fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Версія застосунку", fontSize = 13.5.sp, color = p.body, modifier = Modifier.weight(1f))
                Text(BuildConfig.VERSION_NAME, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            }
            SecondaryButton(
                text = if (updateChecking) "Перевіряю…" else "Перевірити оновлення",
                onClick = {
                    if (!updateChecking) {
                        updateChecking = true
                        updateCheckMessage = ""
                        // Manual check: bypass the 2h automatic-check cache, but
                        // keep the short cooldown inside UpdateChecker.
                        UpdateChecker.check(context, force = true) { info ->
                            Handler(Looper.getMainLooper()).post {
                                updateChecking = false
                                if (info != null) {
                                    updateCheckMessage = "Доступна версія ${info.version}"
                                    onUpdateFound(info)
                                } else {
                                    updateCheckMessage = "У вас остання версія"
                                }
                            }
                        }
                    }
                },
                enabled = !updateChecking
            )
            if (updateCheckMessage.isNotBlank()) {
                Text(updateCheckMessage, fontSize = 12.sp, color = p.muted)
            }
            if (BuildConfig.TG_CHANNEL_URL.isNotBlank()) {
                LinkButton("Наш Telegram-канал", onClick = onOpenTelegram, modifier = Modifier.align(Alignment.CenterHorizontally))
            }
        }

        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun OwnKeyScreen(onBack: () -> Unit) {
    val p = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var provider by remember { mutableStateOf(SettingsStore.ownProvider) }
    var keys by remember(provider) { mutableStateOf(SettingsStore.ownKeys(provider)) }
    var newKey by remember(provider) { mutableStateOf("") }
    var model by remember(provider) { mutableStateOf(SettingsStore.ownModel(provider)) }
    var base by remember(provider) { mutableStateOf(SettingsStore.ownBaseUrl(provider)) }
    var showNewKey by remember { mutableStateOf(false) }
    var checkMessage by remember { mutableStateOf("") }
    var checking by remember { mutableStateOf(false) }
    var expandedModel by remember(provider) { mutableStateOf<String?>(null) }
    var quotaMessage by remember { mutableStateOf("") }
    var quotaBusy by remember { mutableStateOf(false) }
    var promoBusy by remember { mutableStateOf(false) }
    var exaInput by remember { mutableStateOf("") }
    var showExaKey by remember { mutableStateOf(false) }
    var exaMessage by remember { mutableStateOf("") }
    var exaAuto by remember { mutableStateOf(SettingsStore.exaAutoVerify && SettingsStore.hasExaKey()) }
    var exaSaved by remember { mutableStateOf(SettingsStore.hasExaKey()) }
    var exaExpanded by remember { mutableStateOf(false) }
    var howExpanded by remember { mutableStateOf(false) }
    var clockTick by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            clockTick = System.currentTimeMillis()
        }
    }
    val preset = OwnProviders.byId(provider)
    val cfgNow = SettingsStore.ownProviderConfig()
    val selectedModel = OwnProviders.findModel(provider, model)
    val keyToken = keys.joinToString("|")
    var liveQuota by remember(provider) {
        mutableStateOf(SettingsStore.ownLiveQuota(provider, SettingsStore.ownKeys(provider).joinToString("|")))
    }
    LaunchedEffect(provider, keys.size, cfgNow?.model) {
        if (provider == "openrouter" && cfgNow != null) {
            withContext(Dispatchers.IO) { AiClient.refreshQuota(cfgNow) }
            liveQuota = SettingsStore.ownLiveQuota(provider, keys.joinToString("|"))
        } else {
            liveQuota = null
        }
    }

    fun edited() {
        checkMessage = ""
    }

    fun redeemPromo(raw: String) {
        if (promoBusy) return
        promoBusy = true
        checkMessage = ""
        quotaMessage = ""
        scope.launch {
            val res = withContext(Dispatchers.IO) { PromoClient.redeem(raw) }
            promoBusy = false
            checkMessage = res.message
            if (res.ok) {
                newKey = ""
                GateChecker.checkAsync(context, force = true) { _ -> }
            }
        }
    }

    ScreenColumn {
        ScreenHeader(
            title = "Свій API-ключ",
            subtitle = "Ключ зберігається лише на цьому телефоні",
            onBack = onBack
        )

        AppCard(padding = 16.dp, spacing = 0.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                StatusMark(done = cfgNow != null, size = 34.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        when {
                            cfgNow != null && keys.size > 1 -> "Ключі додані (${keys.size})"
                            cfgNow != null -> "Ключ додано"
                            else -> "Ключ ще не додано"
                        },
                        fontSize = 14.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = p.ink
                    )
                    Text(
                        if (cfgNow != null) preset.label + " · " + cfgNow.model + " · ключів: ${keys.size}" else "Виберіть провайдера й вставте ключ нижче",
                        fontSize = 12.sp,
                        color = p.muted,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }

        AppCard(padding = 16.dp, spacing = 12.dp) {
            Text("Провайдер", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            OwnProviders.presets.chunked(2).forEach { rowItems ->
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    rowItems.forEach { item ->
                        SelectableCard(
                            selected = provider == item.id,
                            onClick = {
                                provider = item.id
                                SettingsStore.ownProvider = item.id
                                keys = SettingsStore.ownKeys(item.id)
                                newKey = ""
                                showNewKey = false
                                checkMessage = ""
                                expandedModel = null
                                quotaMessage = ""
                                liveQuota = SettingsStore.ownLiveQuota(item.id, keys.joinToString("|"))
                            },
                            modifier = Modifier.weight(1f),
                            padding = 11.dp
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Box(
                                    Modifier
                                        .size(26.dp)
                                        .clip(CircleShape)
                                        .background(if (provider == item.id) p.accentFill else p.card),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(
                                        when (item.id) {
                                            "gemini" -> "G"
                                            "groq" -> "Q"
                                            "openrouter" -> "O"
                                            else -> "+"
                                        },
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = if (provider == item.id) p.onAccent else p.accent
                                    )
                                }
                                Text(
                                    item.label,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (provider == item.id) p.accentDeep else p.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                    if (rowItems.size == 1) Spacer(Modifier.weight(1f))
                }
            }
            Text(preset.note, fontSize = 12.sp, lineHeight = 16.sp, color = p.muted)
            if (preset.keyUrl.isNotBlank()) {
                LinkButton(
                    "Отримати ключ у " + preset.label,
                    onClick = {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(preset.keyUrl)))
                        }
                    }
                )
            }
        }

        if (OwnProviders.isCustom(provider)) {
            AppCard(padding = 16.dp) {
                Text("Свій провайдер", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                Text(
                    "Будь-який OpenAI-сумісний API. Адреса має починатися з https://, а ID моделі — точно збігатися з провайдером.",
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    color = p.muted
                )
                AppTextField(
                    value = model,
                    onValueChange = {
                        model = it
                        SettingsStore.setOwnModel(provider, it)
                        edited()
                    },
                    label = "ID моделі",
                    placeholder = "наприклад, gpt-4o-mini або deepseek-chat"
                )
                AppTextField(
                    value = base,
                    onValueChange = {
                        base = it
                        SettingsStore.setOwnBaseUrl(provider, it)
                        edited()
                    },
                    label = "Адреса API (Base URL)",
                    placeholder = "https://api.example.com/v1"
                )
            }
        }

        AppCard(padding = 16.dp) {
            Text("Ключі", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            Text(
                "Можна додати кілька ключів одного провайдера — Solver пробуватиме їх по черзі.",
                fontSize = 12.sp,
                lineHeight = 16.sp,
                color = p.muted
            )
            if (keys.isEmpty()) {
                Text("Ключ ще не додано", fontSize = 12.5.sp, color = p.muted)
            } else {
                keys.forEachIndexed { idx, storedKey ->
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            Text("Ключ ${idx + 1}", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                            Text(OwnProviders.maskKey(storedKey), fontSize = 11.5.sp, color = p.muted)
                        }
                        TextButton(onClick = {
                            val updated = keys.toMutableList().also { it.removeAt(idx) }
                            SettingsStore.setOwnKeys(provider, updated)
                            keys = updated
                            liveQuota = null
                            checkMessage = ""
                            quotaMessage = ""
                        }) {
                            Text("Видалити", fontSize = 12.sp, color = p.danger)
                        }
                    }
                }
            }
            AppTextField(
                value = newKey,
                onValueChange = { newKey = it },
                label = "Додати ключ",
                placeholder = "Вставте ключ; можна кілька через новий рядок або кому",
                singleLine = false,
                maxLines = 4,
                visualTransformation = if (showNewKey) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { showNewKey = !showNewKey }) {
                    Text(if (showNewKey) "Сховати" else "Показати", fontSize = 13.sp, color = p.accent)
                }
                Spacer(Modifier.weight(1f))
                Text("Зберігається автоматично", fontSize = 10.5.sp, color = p.faint)
            }
            PrimaryButton(
                text = "Додати ключ",
                onClick = {
                    if (PromoClient.looksLikePromoCode(newKey)) {
                        redeemPromo(newKey)
                    } else {
                        val added = SettingsStore.addOwnKeys(provider, newKey)
                        keys = SettingsStore.ownKeys(provider)
                        newKey = ""
                        checkMessage = if (added > 0) "Додано ключів: $added" else "Не додано: ключ уже є або закороткий (мінімум 8 символів)"
                        quotaMessage = ""
                        liveQuota = null
                    }
                },
                enabled = newKey.isNotBlank() && !promoBusy
            )
            SecondaryButton(
                text = if (checking) "Перевіряю…" else if (keys.size > 1) "Перевірити ключі (${keys.size})" else "Перевірити ключ",
                onClick = {
                    if (PromoClient.looksLikePromoCode(newKey)) {
                        redeemPromo(newKey)
                        return@SecondaryButton
                    }
                    if (newKey.isNotBlank()) {
                        SettingsStore.addOwnKeys(provider, newKey)
                        keys = SettingsStore.ownKeys(provider)
                        newKey = ""
                    }
                    val cfg = SettingsStore.ownProviderConfig()
                    if (cfg == null) {
                        checkMessage = if (keys.isEmpty()) {
                            "Спочатку вставте API-ключ"
                        } else if (model.isBlank()) {
                            "Вкажіть ID моделі"
                        } else {
                            "Адреса API має починатися з https://"
                        }
                        return@SecondaryButton
                    }
                    checking = true
                    checkMessage = ""
                    scope.launch {
                        val result = withContext(Dispatchers.IO) {
                            AiClient.testOwnProvider(cfg)
                        }
                        checkMessage = result
                        checking = false
                    }
                },
                enabled = !checking
            )
            if (checkMessage.isNotBlank()) {
                val checkOk = ownKeyCheckLooksOk(checkMessage) || checkMessage.startsWith("Додано ключів")
                Text(
                    checkMessage,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (checkOk) p.success else p.danger
                )
            }
        }

        if (!OwnProviders.isCustom(provider)) {
            AppCard(padding = 16.dp) {
                Text("Модель", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                Text(
                    "Безкоштовні моделі вже підібрані під тести й скріншоти. Можна змінити ID вручну.",
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    color = p.muted
                )
                preset.models.forEach { item ->
                    val selected = model == item.id
                    val expanded = expandedModel == item.id
                    val rowShape = RoundedCornerShape(16.dp)
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(rowShape)
                            .background(if (selected) p.accentSoft2 else p.soft)
                            .border(
                                if (selected) 1.5.dp else 1.dp,
                                if (selected) p.accent else p.stroke,
                                rowShape
                            )
                    ) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable {
                                    model = item.id
                                    SettingsStore.setOwnModel(provider, item.id)
                                    edited()
                                }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(item.label, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                                Text(item.note, fontSize = 11.sp, lineHeight = 14.sp, color = p.muted)
                            }
                            if (item.free) {
                                Text(
                                    "Безкоштовно",
                                    fontSize = 9.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = p.success,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(50))
                                        .background(p.successSoft)
                                        .padding(horizontal = 7.dp, vertical = 3.dp)
                                )
                            }
                            if (selected) {
                                Spacer(Modifier.width(6.dp))
                                Text("✓", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = p.accent)
                            }
                        }
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .padding(start = 8.dp, end = 12.dp, bottom = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TextButton(
                                onClick = { expandedModel = if (expanded) null else item.id },
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                                modifier = Modifier.heightIn(min = 30.dp)
                            ) {
                                Text(
                                    if (expanded) "Згорнути" else "Детальніше",
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = p.accent
                                )
                            }
                            Spacer(Modifier.weight(1f))
                            Text(OwnProviders.limitText(item), fontSize = 10.sp, color = p.muted)
                        }
                        if (expanded) {
                            Column(
                                Modifier.padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(5.dp)
                            ) {
                                Text(item.details, fontSize = 11.5.sp, lineHeight = 16.sp, color = p.body)
                                Text(
                                    "Скріншоти: ${OwnProviders.visionText(item)} · Швидкість: ${item.speed.ifBlank { "—" }}",
                                    fontSize = 11.sp,
                                    color = p.muted
                                )
                                Text(
                                    "Безкоштовний ліміт: ${OwnProviders.limitText(item)}",
                                    fontSize = 11.sp,
                                    color = p.muted
                                )
                                Text(
                                    OwnProviders.resetText(provider, clockTick),
                                    fontSize = 11.sp,
                                    lineHeight = 15.sp,
                                    color = p.muted
                                )
                            }
                        }
                    }
                }
                AppTextField(
                    value = model,
                    onValueChange = {
                        model = it
                        SettingsStore.setOwnModel(provider, it)
                        edited()
                    },
                    label = "ID моделі",
                    placeholder = preset.model
                )
            }
        }

        AppCard(padding = 16.dp) {
            Text("Ліміти й залишок", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            if (selectedModel != null) {
                Text(
                    "${selectedModel.label} · ${OwnProviders.limitText(selectedModel)}",
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.body
                )
            } else if (OwnProviders.isCustom(provider)) {
                Text(
                    "Ліміти залежать від вашого провайдера",
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.body
                )
            }
            val usedToday = SettingsStore.ownUsedToday(provider, model)
            Text(
                "Сьогодні з цього телефону: $usedToday запитів",
                fontSize = 12.sp,
                color = p.body
            )
            val quotaNow = liveQuota
            if (quotaNow != null) {
                val atMs = SettingsStore.ownLiveQuotaAtMs(provider, keyToken)
                val atText = if (atMs > 0) OwnProviders.clockText(atMs) else ""
                Text(
                    "OpenRouter зараз: залишилось ${quotaNow.remaining} із ${quotaNow.limit} безкоштовних запитів" +
                        (if (keys.size > 1) " (на ${keys.size} ключі)" else "") +
                        (if (atText.isNotBlank()) " · оновлено о $atText за київським часом" else ""),
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (quotaNow.remaining > 0) p.success else p.warning
                )
            }
            if (selectedModel != null && selectedModel.dailyLimit > 0 && keys.isNotEmpty()) {
                val totalLimit = selectedModel.dailyLimit * keys.size
                val approxLeft = (totalLimit - usedToday).coerceAtLeast(0)
                Text(
                    "Орієнтовно залишилось ~$approxLeft питань на сьогодні " +
                        "(ліміт ~${selectedModel.dailyLimit}/день × ${keys.size} ключ. = ~$totalLimit; рахуються лише запити з цього телефону).",
                    fontSize = 11.5.sp,
                    lineHeight = 15.sp,
                    color = p.muted
                )
            }
            if (keys.isNotEmpty() && model.isNotBlank()) {
                val pauseStates = keys.map { k ->
                    maxOf(
                        SettingsStore.ownModelPausedUntil(provider, k, model),
                        SettingsStore.ownKeyPausedUntil(provider, k)
                    )
                }
                val activePauses = pauseStates.filter { it > clockTick }
                if (activePauses.isNotEmpty()) {
                    val until = activePauses.maxOrNull() ?: 0L
                    val untilText = OwnProviders.clockText(until)
                    val allPaused = activePauses.size == keys.size
                    Text(
                        if (allPaused) {
                            "Ліміт вичерпано на всіх ключах. Наступна спроба — після $untilText за київським часом " +
                                "(через ${OwnProviders.formatDuration(until - clockTick)}). Можна вибрати іншу модель."
                        } else {
                            "Частина ключів на паузі до $untilText за київським часом (${keys.size - activePauses.size} ще працюють)."
                        },
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (allPaused) p.danger else p.warning
                    )
                }
            }
            val resetLine = OwnProviders.resetText(provider, clockTick)
            if (resetLine.isNotBlank()) {
                Text(resetLine, fontSize = 11.5.sp, lineHeight = 15.sp, color = p.muted)
            }
            if (preset.quotaNote.isNotBlank()) {
                Text(preset.quotaNote, fontSize = 11.5.sp, lineHeight = 15.sp, color = p.muted)
            }
            if (provider == "openrouter") {
                SecondaryButton(
                    text = if (quotaBusy) "Оновлюю…" else "Оновити залишок OpenRouter",
                    onClick = {
                        val cfg = SettingsStore.ownProviderConfig()
                        if (cfg == null) {
                            quotaMessage = "Спочатку вкажіть ключ і модель"
                            return@SecondaryButton
                        }
                        quotaBusy = true
                        quotaMessage = ""
                        val token = keys.joinToString("|")
                        scope.launch {
                            val res = withContext(Dispatchers.IO) { AiClient.refreshQuota(cfg) }
                            liveQuota = SettingsStore.ownLiveQuota(provider, token)
                            quotaMessage = res
                            quotaBusy = false
                        }
                    },
                    enabled = !quotaBusy
                )
                if (quotaMessage.isNotBlank()) {
                    Text(
                        quotaMessage,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (quotaMessage.startsWith("OpenRouter:")) p.success else p.danger
                    )
                }
            }
        }

        ExpandableCard(
            title = "Пошук в інтернеті (Exa)",
            subtitle = when {
                exaSaved && exaAuto -> "Увімкнено"
                exaSaved -> "Ключ додано, вимкнено"
                else -> "Необов'язково"
            },
            expanded = exaExpanded,
            onToggle = { exaExpanded = !exaExpanded }
        ) {
            Text(
                "Exa перевіряє відповіді через пошук в інтернеті — менше помилок. У пошук іде лише текст питання, без скріншота; ключ зберігається на телефоні.",
                fontSize = 12.sp,
                lineHeight = 16.sp,
                color = p.muted
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                StatusMark(done = exaSaved, size = 30.dp)
                Spacer(Modifier.width(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        if (exaSaved) "Ключ Exa додано" else "Ключ Exa не додано",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = p.ink
                    )
                    Text(
                        if (exaSaved) "Exa вмикається перемикачем нижче" else "Додайте ключ, щоб перевіряти відповіді з пошуком",
                        fontSize = 11.5.sp,
                        color = p.muted
                    )
                }
            }
            LinkButton(
                "Отримати ключ Exa",
                onClick = {
                    runCatching {
                        context.startActivity(
                            Intent(Intent.ACTION_VIEW, Uri.parse("https://dashboard.exa.ai/api-keys"))
                        )
                    }
                }
            )
            AppTextField(
                value = exaInput,
                onValueChange = { exaInput = it; exaMessage = "" },
                label = "Ключ Exa",
                placeholder = "Вставте ключ Exa (необов'язково)",
                visualTransformation = if (showExaKey) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { showExaKey = !showExaKey }) {
                    Text(if (showExaKey) "Сховати" else "Показати", fontSize = 13.sp, color = p.accent)
                }
                Spacer(Modifier.weight(1f))
                Text("Зберігається лише на телефоні", fontSize = 10.5.sp, color = p.faint)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                PrimaryButton(
                    text = "Зберегти ключ",
                    onClick = {
                        SettingsStore.exaKey = exaInput.trim()
                        exaSaved = SettingsStore.hasExaKey()
                        exaInput = ""
                        exaMessage = "Ключ Exa збережено"
                    },
                    enabled = exaInput.isNotBlank(),
                    modifier = Modifier.weight(1f)
                )
                if (exaSaved) {
                    SecondaryButton(
                        text = "Видалити",
                        onClick = {
                            SettingsStore.exaKey = ""
                            SettingsStore.exaAutoVerify = false
                            exaSaved = false
                            exaAuto = false
                            exaMessage = "Ключ Exa видалено"
                        },
                        modifier = Modifier.weight(1f)
                    )
                }
            }
            if (exaMessage.isNotBlank()) {
                Text(
                    exaMessage,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (exaMessage.contains("збережено")) p.success else p.danger
                )
            }
            SettingToggle(
                title = "Використовувати Exa",
                checked = exaAuto,
                onChange = {
                    exaAuto = it
                    SettingsStore.exaAutoVerify = it
                },
                subtitle = "Увімкнено: пошук перевіряє відповіді (подвійний ліміт моделі). Вимкнено: ключ зберігається.",
                enabled = exaSaved
            )
            Text(
                "Exa Starter — безкоштовно \$10 на місяць (скидається 1-го числа, не накопичується); цього вистачає на сотні перевірок.",
                fontSize = 11.sp,
                lineHeight = 15.sp,
                color = p.muted
            )
        }

        ExpandableCard(
            title = "Як це працює",
            expanded = howExpanded,
            onToggle = { howExpanded = !howExpanded }
        ) {
            Text(
                "• Ключі зберігаються лише на цьому телефоні й не надсилаються на сервер Solver.\n" +
                    "• Запити йдуть напряму до вашого провайдера — витрати й ліміти ваші.\n" +
                    "• Якщо модель або ключ не працює чи вичерпав ліміт, Solver тихо пробує наступний ключ, іншу модель або інший налаштований провайдер.\n" +
                    "• Повідомлення про помилку з'являється лише коли всі доступні моделі перестали відповідати.\n" +
                    "• Exa (необов'язково) — лише пошук для перевірки відповіді; ключ Exa зберігається на телефоні й не надсилається на сервер Solver.\n" +
                    "• Безкоштовні ключі: Google AI Studio (Gemini), Groq Console, OpenRouter (моделі з «free»).",
                fontSize = 12.5.sp,
                lineHeight = 18.sp,
                color = p.body
            )
        }

        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun HistoryScreen(history: List<HistoryItem>, onClear: () -> Unit, onGoHome: () -> Unit) {
    val p = LocalPalette.current
    ScreenColumn {
        ScreenHeader(
            title = "Історія",
            trailing = {
                if (history.isNotEmpty()) {
                    LinkButton("Очистити", onClick = onClear)
                }
            }
        )

        if (history.isEmpty()) {
            AppCard(padding = 24.dp) {
                Column(
                    Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    LogoBox(52)
                    Spacer(Modifier.height(2.dp))
                    Text("Поки порожньо", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                    Text(
                        "Відповіді зʼявляться після першого запуску.",
                        fontSize = 12.5.sp,
                        color = p.muted,
                        textAlign = TextAlign.Center
                    )
                    Spacer(Modifier.height(2.dp))
                    PrimaryButton("На головну", onGoHome)
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                history.take(20).forEach { item ->
                    AppCard(padding = 16.dp, spacing = 5.dp) {
                        if (item.question.isNotBlank()) {
                            Text(item.question, fontSize = 12.5.sp, color = p.muted, lineHeight = 17.sp)
                        }
                        if (item.timeMs > 0) {
                            Text(
                                SimpleDateFormat("dd.MM.yyyy • HH:mm", Locale("uk")).format(Date(item.timeMs)),
                                fontSize = 11.sp,
                                color = p.faint
                            )
                        }
                        Text(item.answer, fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink, lineHeight = 20.sp)
                        if (item.explanation.isNotBlank()) {
                            Text(item.explanation, fontSize = 12.5.sp, color = p.body, lineHeight = 17.sp)
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(4.dp))
    }
}
