package com.testhelper.app

import android.Manifest
import android.app.Activity
import android.content.ComponentName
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
import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.BitmapFactory
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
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
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val Coral = Color(0xFFFF4D2E)
private val Coral2 = Color(0xFFFF8A3D)
private val CoralBrush = Brush.linearGradient(listOf(Color(0xFFFF4D2E), Color(0xFFFF8A3D)))
private val ReadyGreen = Color(0xFF22B57F)
private val PauseAmber = Color(0xFFFFB224)
private val HeroDark1 = Color(0xFF1E1E24)
private val HeroDark2 = Color(0xFF17141A)
private val LogoBox = Color(0xFF17171B)

private data class AppPalette(
    val bg: Color,
    val card: Color,
    val soft: Color,
    val stroke: Color,
    val ink: Color,
    val body: Color,
    val muted: Color,
    val faint: Color,
    val coralSoft: Color,
    val coralDeep: Color
)

private val LightPalette = AppPalette(
    bg = Color(0xFFF7F5F0),
    card = Color(0xFFFFFFFF),
    soft = Color(0xFFF2EEE6),
    stroke = Color(0xFFEAE4D9),
    ink = Color(0xFF1B1A17),
    body = Color(0xFF45423C),
    muted = Color(0xFF7D7970),
    faint = Color(0xFFAAA59B),
    coralSoft = Color(0xFFFFEDE7),
    coralDeep = Color(0xFFB93A24)
)

private val DarkPalette = AppPalette(
    bg = Color(0xFF0C0C0F),
    card = Color(0xFF18181F),
    soft = Color(0xFF22222B),
    stroke = Color(0xFF2A2A34),
    ink = Color(0xFFFAFAF7),
    body = Color(0xFFD9D9DF),
    muted = Color(0xFF9B9BA4),
    faint = Color(0xFF6E6E76),
    coralSoft = Color(0xFF3A211B),
    coralDeep = Color(0xFFFF8A70)
)

private val LocalPalette = compositionLocalOf { LightPalette }

private val Inter = FontFamily(
    Font(R.font.inter_regular, FontWeight.Normal),
    Font(R.font.inter_medium, FontWeight.Medium),
    Font(R.font.inter_semibold, FontWeight.SemiBold),
    Font(R.font.inter_bold, FontWeight.Bold),
    Font(R.font.inter_extrabold, FontWeight.ExtraBold)
)

private fun interTypography() = Typography(
    bodyLarge = TextStyle(fontFamily = Inter, fontSize = 15.sp),
    bodyMedium = TextStyle(fontFamily = Inter, fontSize = 14.sp),
    bodySmall = TextStyle(fontFamily = Inter, fontSize = 13.sp),
    titleLarge = TextStyle(fontFamily = Inter, fontSize = 20.sp, fontWeight = FontWeight.Bold),
    titleMedium = TextStyle(fontFamily = Inter, fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
    titleSmall = TextStyle(fontFamily = Inter, fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
    labelLarge = TextStyle(fontFamily = Inter, fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontFamily = Inter, fontSize = 12.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontFamily = Inter, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
)

private enum class AppScreen(val title: String) {
    HOME("Головна"),
    VIDEO("Відео"),
    PREP("Перевір себе"),
    OWN_KEY("Свій ключ"),
    SETTINGS("Налаштування"),
    HISTORY("Історія")
}

private fun decodeScaledBitmap(context: Context, uri: Uri): android.graphics.Bitmap? {
    return try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, bounds)
        }
        var sample = 1
        while (bounds.outWidth / sample > 1600 || bounds.outHeight / sample > 1600) {
            sample *= 2
        }
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        context.contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, opts)
        }
    } catch (_: Exception) {
        null
    }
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
            MaterialTheme(
                colorScheme = darkColorScheme(
                    primary = Coral,
                    background = LightPalette.bg,
                    surface = LightPalette.card,
                    onPrimary = Color.White,
                    onBackground = LightPalette.ink,
                    onSurface = LightPalette.ink
                ),
                typography = interTypography()
            ) {
                Surface(modifier = Modifier.fillMaxSize(), color = LightPalette.bg) {
                    HelperScreen()
                }
            }
        }
    }
}

@Composable
private fun HelperScreen() {
    val context = LocalContext.current
    val activity = context as? Activity

    var screen by remember { mutableStateOf(AppScreen.HOME) }
    var themeMode by remember { mutableStateOf(SettingsStore.themeMode) }
    val systemDark = isSystemInDarkTheme()
    val dark = when (themeMode) {
        "dark" -> true
        "system" -> systemDark
        else -> false
    }
    var answerDisplay by remember { mutableStateOf(SettingsStore.answerDisplay) }
    var answerHoldSec by remember { mutableStateOf(SettingsStore.answerHoldSec) }
    var prepInput by remember { mutableStateOf("") }
    var prepLoading by remember { mutableStateOf(false) }
    var prepResults by remember { mutableStateOf<List<PrepItem>>(emptyList()) }
    val prepScope = rememberCoroutineScope()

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
    var prepMode by remember { mutableStateOf(SettingsStore.mode) }
    var appIcon by remember { mutableStateOf(SettingsStore.appIcon) }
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
                        android.os.Handler(android.os.Looper.getMainLooper()).post {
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

    fun runPrepText() {
        val lines = prepInput.lines().map { it.trim() }.filter { it.isNotBlank() }
        if (lines.isEmpty()) {
            Toast.makeText(context, "Вставте хоча б одне питання", Toast.LENGTH_SHORT).show()
            return
        }
        prepLoading = true
        prepResults = emptyList()
        val useMode = prepMode
        prepScope.launch {
            // Questions run in parallel (requests are paced inside the
            // client), so a list finishes much faster than sequentially.
            val deferred = lines.map { qText ->
                async(kotlinx.coroutines.Dispatchers.IO) {
                    val query = if (SettingsStore.hasExaKey() && SettingsStore.exaAutoVerify) {
                        ExaClient.buildQuery(qText, extractOptionsFromText(qText))
                    } else {
                        ""
                    }
                    val digest = if (query.isNotBlank()) {
                        ExaClient.searchDigest(query)
                    } else {
                        null
                    }
                    val searchUsed = digest != null
                    val searchContext = digest?.let { ExaClient.verificationPrompt(it) }
                    val startedMs = System.currentTimeMillis()
                    val r = try {
                        AiClient.analyzeTextQuestion(
                            qText,
                            SettingsStore.answerLanguage,
                            useMode,
                            searchContext = searchContext
                        )
                    } catch (_: Exception) {
                        null
                    }
                    if (r != null) {
                        Telemetry.trackEvent(
                            context, "answer_success",
                            JSONObject()
                                .put("mode", "PREP_" + useMode.name)
                                .put("question", qText.take(400))
                                .put("answerText", r.text.take(300))
                                .put("answerLetter", r.letter.take(40))
                                .put("options", org.json.JSONArray(extractOptionsFromText(qText)))
                                .put("explanation", r.explanation.take(240))
                                .put("durationMs", System.currentTimeMillis() - startedMs)
                                .put("confidence", r.confidence)
                                .put("searchUsed", searchUsed)
                                .put("keyIndex", AiClient.lastProviderCode)
                                .put("tokens", AiClient.lastTotalTokens)
                                .put("promptTokens", AiClient.lastPromptTokens)
                                .put("completionTokens", AiClient.lastCompletionTokens)
                        )
                    }
                    PrepItem(
                        qText,
                        r?.letter ?: "?",
                        r?.text?.ifBlank { "Помилка" } ?: "Помилка",
                        r?.explanation ?: ""
                    )
                }
            }
            val out = deferred.awaitAll()
            prepResults = out
            if (out.isNotEmpty()) {
                SettingsStore.recordPrep()
                Telemetry.trackPrep(context, out.size)
            }
            prepLoading = false
        }
    }

    fun runPrepPhotos(uris: List<Uri>) {
        prepLoading = true
        prepResults = emptyList()
        prepScope.launch {
            val out = mutableListOf<PrepItem>()
            for (uri in uris) {
                val bmp = withContext(kotlinx.coroutines.Dispatchers.IO) {
                    decodeScaledBitmap(context, uri)
                }
                if (bmp == null) {
                    out.add(PrepItem("Фото питання", "?", "Не вдалося прочитати фото"))
                    prepResults = out.toList()
                    continue
                }
                val startedMs = System.currentTimeMillis()
                val r = try {
                    withContext(kotlinx.coroutines.Dispatchers.IO) {
                        AiClient.analyzeScreenshot(
                            bmp, prepMode, SettingsStore.answerLanguage
                        )
                    }
                } catch (_: Exception) {
                    null
                }
                bmp.recycle()
                val first = r?.answers?.firstOrNull()
                val joinedLetters = if (r != null && r.answers.isNotEmpty() &&
                    r.answers.all { it.letter.isNotBlank() }
                ) {
                    r.answers.joinToString(", ") { it.letter }.take(48)
                } else {
                    ""
                }
                val joinedText = when {
                    r == null || first == null -> "Помилка розпізнавання"
                    r.answers.size > 1 -> {
                        val pairs = r.answers.any { it.text.contains("—") || it.text.contains("–") }
                        r.answers.joinToString(if (pairs) "\n" else " • ") { it.text }
                    }
                    else -> first.text
                }
                if (r != null && first != null) {
                    Telemetry.trackEvent(
                        context, "answer_success",
                        JSONObject()
                            .put("mode", "PREP_PHOTO_" + prepMode.name)
                            .put("question", r.question.take(400))
                            .put("answerText", joinedText.take(300))
                            .put("answerLetter", joinedLetters.take(40))
                            .put("options", org.json.JSONArray(r.options.take(12)))
                            .put("explanation", r.explanation.take(240))
                            .put("durationMs", System.currentTimeMillis() - startedMs)
                            .put("confidence", r.confidence)
                            .put("keyIndex", AiClient.lastProviderCode)
                            .put("tokens", AiClient.lastTotalTokens)
                            .put("promptTokens", AiClient.lastPromptTokens)
                            .put("completionTokens", AiClient.lastCompletionTokens)
                            .put("optionsCount", if (r.options.isNotEmpty()) r.options.size else r.answers.size)
                    )
                }
                out.add(
                    PrepItem(
                        r?.question?.ifBlank { "Фото питання" } ?: "Фото питання",
                        if (r == null || first == null) "?" else joinedLetters,
                        joinedText,
                        r?.explanation ?: ""
                    )
                )
                prepResults = out.toList()
            }
            if (out.isNotEmpty()) {
                SettingsStore.recordPrep()
                Telemetry.trackPrep(context, out.size)
            }
            prepLoading = false
        }
    }

    val galleryLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.GetMultipleContents()
    ) { uris ->
        if (uris.isNotEmpty()) runPrepPhotos(uris)
    }

    fun applyAppIcon(index: Int) {
        val names = listOf("IconDark", "IconCoral", "IconBlue", "IconGreen", "IconViolet", "IconWhite")
        val pm = context.packageManager
        names.forEachIndexed { i, alias ->
            try {
                pm.setComponentEnabledSetting(
                    ComponentName(context.packageName, "com.testhelper.app.$alias"),
                    if (i == index) PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                    else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                    PackageManager.DONT_KILL_APP
                )
            } catch (_: Exception) {
            }
        }
    }

    fun openUpdateChannel(overrideUrl: String = "") {
        val url = overrideUrl.ifBlank { BuildConfig.TG_CHANNEL_URL }.ifBlank { "https://t.me/qrewsolver" }
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: Exception) {
        }
    }

    LaunchedEffect(Unit) {
        applyAppIcon(SettingsStore.appIcon)
        updateBanner = UpdateChecker.bannerInfo(context)
        GateChecker.checkAsync(context) { decision ->
            gateDecision = decision
        }
    }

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
                    }
                )
            },
            titleContentColor = Color.White,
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
                        }
                    )
                    if (decision.reason.isNotBlank() && decision.code != "banned" &&
                        !decision.message.contains(decision.reason)
                    ) {
                        Spacer(Modifier.height(8.dp))
                        Text("Причина: ${decision.reason}")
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
                    }) { Text("Наш Telegram-канал") }
                }
            },
            dismissButton = if (canDismissGate) {
                {
                    TextButton(onClick = { gateDecision = null }) { Text("Пізніше") }
                }
            } else null
        )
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

    AnimatedContent(
        targetState = dark,
        transitionSpec = {
            (fadeIn(tween(320)) + scaleIn(tween(320), initialScale = 0.985f)) togetherWith
                fadeOut(tween(220)) using SizeTransform(clip = false)
        },
        label = "theme"
    ) { isDark ->
        val p = if (isDark) DarkPalette else LightPalette
        CompositionLocalProvider(LocalPalette provides p) {
        Scaffold(
            containerColor = p.bg,
            bottomBar = {
                Column {
                    HorizontalDivider(color = p.stroke, thickness = 1.dp)
                    NavigationBar(
                        containerColor = p.card,
                        tonalElevation = 0.dp,
                        modifier = Modifier.navigationBarsPadding()
                    ) {
                        NavItem(AppScreen.HOME, Icons.Filled.Home, screen) { screen = it }
                        if (BuildConfig.VIDEO_SECTION) {
                            NavItem(AppScreen.VIDEO, Icons.Filled.PlayArrow, screen) { screen = it }
                        }
                        NavItem(AppScreen.SETTINGS, Icons.Filled.Settings, screen) { screen = it }
                        NavItem(AppScreen.HISTORY, Icons.AutoMirrored.Filled.List, screen) { screen = it }
                    }
                }
            }
        ) { padding ->
            Box(
                Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .background(p.bg)
            ) {
                when (screen) {
                    AppScreen.HOME -> HomeScreen(
                        serviceOn = serviceOn,
                        hasOverlay = hasOverlay,
                        ignoringBattery = ignoringBattery,
                        autostartAllowed = autostartAllowed,
                        dark = dark,
                        onToggleTheme = { setThemeMode(if (dark) "light" else "dark") },
                        mode = mode,
                        onModeChange = {
                            mode = it
                            SettingsStore.mode = it
                        },
                        onStart = { launchAssistant() },
                        onStop = { stopAssistant() },
                        batteryTitle = if (isXiaomi) "Автозапуск і фон" else "Робота у фоні",
                        onOverlayClick = { openOverlaySettings(context) },
                        onBatteryClick = { showOemHint = true },
                        onOpenOwnKey = { screen = AppScreen.OWN_KEY },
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
                    AppScreen.PREP -> PrepScreen(
                        input = prepInput,
                        onInputChange = { prepInput = it },
                        loading = prepLoading,
                        results = prepResults,
                        onAnalyze = { runPrepText() },
                        onPickPhotos = { galleryLauncher.launch("image/*") },
                        onBack = { screen = AppScreen.SETTINGS },
                        mode = prepMode,
                        onModeChange = { prepMode = it }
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
                        appIcon = appIcon,
                        onAppIcon = {
                            appIcon = it
                            SettingsStore.appIcon = it
                            applyAppIcon(it)
                            Telemetry.trackEvent(
                                context, "icon_changed",
                                JSONObject().put("index", it)
                            )
                            Toast.makeText(context, "Іконку змінено", Toast.LENGTH_SHORT).show()
                        },
                        onOpenPrepTest = { screen = AppScreen.PREP },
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

        if (showAccessHint) {
            val dp = LocalPalette.current
            AlertDialog(
                onDismissRequest = { showAccessHint = false },
                containerColor = dp.card,
                title = {
                    Text(
                        "Доступ до екрана",
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        color = dp.ink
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
                        color = dp.body
                    )
                },
                confirmButton = {
                    TextButton(onClick = {
                        showAccessHint = false
                        proceedLaunch()
                    }) {
                        Text("Зрозуміло, продовжити", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Coral)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showAccessHint = false }) {
                        Text("Скасувати", fontSize = 14.sp, color = dp.muted)
                    }
                }
            )
        }

        if (showOemHint) {
            val dp = LocalPalette.current
            val hintText = when {
                isXiaomi -> "Для Xiaomi (HyperOS) потрібно:\n\n1) Автозапуск для Solver — увімкнути.\n2) Батарея застосунку — «Без обмежень».\n\nІнакше система зупинятиме зірку у фоні."
                isSamsung -> "Для Samsung (One UI) потрібно:\n\n1) Батарея застосунку — «Необмежено».\n2) Прибрати Solver зі списку «сплячих» застосунків\n\nІнакше система зупинятиме зірку у фоні."
                else -> "Дозвольте роботу у фоні без обмежень, щоб система не зупиняла помічника."
            }
            AlertDialog(
                onDismissRequest = { showOemHint = false },
                containerColor = dp.card,
                title = {
                    Text(
                        if (isXiaomi) "Автозапуск і фон" else "Робота у фоні",
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Bold,
                        color = dp.ink
                    )
                },
                text = {
                    Text(hintText, fontSize = 13.5.sp, lineHeight = 19.sp, color = dp.body)
                },
                confirmButton = {
                    TextButton(onClick = {
                        showOemHint = false
                        openBatterySettings(context, isXiaomi)
                    }) {
                        Text("Відкрити налаштування", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Coral)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showOemHint = false }) {
                        Text("Скасувати", fontSize = 14.sp, color = dp.muted)
                    }
                }
            )
        }
        }
    }
}

/** Options typed after a text question ("А) ...", "1. ...") for stats audit. */
private fun extractOptionsFromText(text: String): List<String> {
    val out = mutableListOf<String>()
    val marker = Regex("""^(?:[А-ЯҐЄІЇа-яґєіїA-Za-z]|\d+)[\.\)]\s+(.+)$""")
    for (rawLine in text.lines()) {
        val m = marker.find(rawLine.trim()) ?: continue
        val opt = m.groupValues[1].trim()
        if (opt.isNotBlank()) out.add(opt.take(160))
        if (out.size >= 12) break
    }
    return out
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
                ComponentName(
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
        label = { Text(target.title, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold) },
        colors = NavigationBarItemDefaults.colors(
            selectedIconColor = Coral,
            selectedTextColor = Coral,
            indicatorColor = p.coralSoft,
            unselectedIconColor = p.faint,
            unselectedTextColor = p.faint
        )
    )
}

@Composable
private fun ScreenColumn(content: @Composable () -> Unit) {
    val p = LocalPalette.current
    Box(
        Modifier
            .fillMaxSize()
            .background(p.bg)
    ) {
        Box(
            Modifier
                .size(340.dp)
                .align(Alignment.TopEnd)
                .offset(x = 130.dp, y = (-120).dp)
                .clip(CircleShape)
                .background(Coral.copy(alpha = 0.07f))
        )
        Box(
            Modifier
                .size(260.dp)
                .align(Alignment.BottomStart)
                .offset(x = (-120).dp, y = 110.dp)
                .clip(CircleShape)
                .background(Coral.copy(alpha = 0.05f))
        )
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .padding(horizontal = 20.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)
        ) {
            content()
        }
    }
}

@Composable
private fun LogoBox(size: Int) {
    // In-app logo follows the launcher icon variant chosen in settings.
    val logoRes = when (SettingsStore.appIcon) {
        1 -> R.drawable.app_logo_coral
        2 -> R.drawable.app_logo_blue
        3 -> R.drawable.app_logo_green
        4 -> R.drawable.app_logo_violet
        5 -> R.drawable.app_logo_white
        else -> R.drawable.app_logo_dark
    }
    val p = LocalPalette.current
    Box(
        Modifier
            .size(size.dp)
            .shadow(8.dp, RoundedCornerShape((size * 0.28f).dp), spotColor = Color.Black.copy(alpha = 0.25f), ambientColor = Color.Black.copy(alpha = 0.12f))
            .clip(RoundedCornerShape((size * 0.28f).dp))
            .background(LogoBox)
            .border(1.dp, p.stroke, RoundedCornerShape((size * 0.28f).dp))
    ) {
        Image(
            painter = painterResource(logoRes),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize()
        )
    }
}

@Composable
private fun HomeScreen(
    serviceOn: Boolean,
    hasOverlay: Boolean,
    ignoringBattery: Boolean,
    autostartAllowed: Boolean = false,
    dark: Boolean,
    onToggleTheme: () -> Unit,
    mode: AssistMode,
    onModeChange: (AssistMode) -> Unit,
    onStart: () -> Unit,
    onStop: () -> Unit,
    batteryTitle: String,
    onOverlayClick: () -> Unit,
    onBatteryClick: () -> Unit,
    onOpenOwnKey: () -> Unit = {},
    updateBanner: UpdateChecker.Info? = null,
    onUpdateOpen: () -> Unit = {},
    onUpdateAction: () -> Unit = {},
    onUpdateHide: () -> Unit = {}
) {
    val p = LocalPalette.current
    ScreenColumn {
        // Header: dark logo box + Solver wordmark + theme toggle + status
        Row(verticalAlignment = Alignment.CenterVertically) {
            LogoBox(38)
            Spacer(Modifier.width(11.dp))
            Text(
                buildAnnotatedString {
                    append("Solver")
                    withStyle(SpanStyle(color = Coral)) { append(".") }
                },
                fontSize = 21.sp,
                fontWeight = FontWeight.ExtraBold,
                color = p.ink,
                modifier = Modifier.weight(1f)
            )
            Box(
                Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(p.soft)
                    .border(1.dp, p.stroke, CircleShape)
                    .clickable(onClick = onToggleTheme),
                contentAlignment = Alignment.Center
            ) {
                if (dark) {
                    Text("☀", fontSize = 17.sp, color = p.ink, textAlign = TextAlign.Center)
                } else {
                    Icon(
                        painter = painterResource(R.drawable.ic_moon),
                        contentDescription = "Темна тема",
                        tint = p.ink,
                        modifier = Modifier.size(19.dp)
                    )
                }
            }
            Spacer(Modifier.width(8.dp))
            StatusPill(active = serviceOn)
        }

        // Quiet update reminder. The dialog nudges once; after "Пізніше" this
        // strip keeps the new version reachable without blocking the screen.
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
                    dark = dark,
                    onOpen = onUpdateOpen,
                    onUpdate = onUpdateAction,
                    onHide = onUpdateHide
                )
            }
        }

        // BYOK is the only way Solver answers now: keep the key card visible
        // until a usable key exists, then collapse it into a quiet status row.
        val ownCfg = SettingsStore.ownProviderConfig()
        val ownPreset = OwnProviders.byId(SettingsStore.ownProvider)
        if (ownCfg == null) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(22.dp))
                    .background(p.coralSoft)
                    .border(1.dp, Coral.copy(alpha = 0.35f), RoundedCornerShape(22.dp))
                    .padding(16.dp)
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Додайте свій API-ключ", fontSize = 15.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                    Text(
                        "Solver відповідає лише через ваш ключ. Gemini, Groq і OpenRouter мають безкоштовні моделі — налаштування займає пару хвилин.",
                        fontSize = 12.sp,
                        lineHeight = 16.sp,
                        color = p.body
                    )
                    Button(
                        onClick = onOpenOwnKey,
                        modifier = Modifier.fillMaxWidth().height(46.dp),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
                    ) {
                        Text("Додати ключ", fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        } else {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(18.dp))
                    .background(p.card)
                    .border(1.dp, p.stroke, RoundedCornerShape(18.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(ReadyGreen)
                )
                Spacer(Modifier.width(9.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text("Ключ активний", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                    Text(
                        ownPreset.label + " · " + ownCfg.model,
                        fontSize = 11.sp,
                        color = p.muted,
                        maxLines = 1
                    )
                }
                TextButton(onClick = onOpenOwnKey) {
                    Text("Змінити", fontSize = 12.5.sp, color = Coral)
                }
            }
        }

        // Hero card: dark in dark theme, soft light card in light theme
        val heroHeading = if (dark) Color.White else p.ink
        val heroSub = if (dark) Color.White.copy(alpha = 0.62f) else p.muted
        val heroPillBg = if (dark) Color.White.copy(alpha = 0.08f) else p.coralSoft
        val heroPillBorder = if (dark) Color.White.copy(alpha = 0.12f) else p.stroke
        val heroPillText = if (dark) Color.White.copy(alpha = 0.75f) else p.coralDeep
        Box(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(28.dp))
                .background(
                    if (dark) {
                        Brush.linearGradient(listOf(HeroDark1, HeroDark2))
                    } else {
                        Brush.linearGradient(listOf(Color.White, Color(0xFFFFF1EA)))
                    }
                )
                .then(if (dark) Modifier else Modifier.border(1.dp, p.stroke, RoundedCornerShape(28.dp)))
        ) {
            Box(
                Modifier
                    .size(230.dp)
                    .align(Alignment.TopEnd)
                    .clip(CircleShape)
                    .background(Coral.copy(alpha = if (dark) 0.20f else 0.12f))
            )
            Column(
                Modifier.padding(22.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Row(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(heroPillBg)
                        .border(1.dp, heroPillBorder, RoundedCornerShape(50))
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(if (serviceOn) ReadyGreen else PauseAmber)
                    )
                    Spacer(Modifier.width(7.dp))
                    Text(
                        if (serviceOn) "АКТИВНО" else "ПАУЗА",
                        fontSize = 9.5.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 1.4.sp,
                        color = heroPillText
                    )
                }
                Text(
                    if (serviceOn) "Працює" else "На паузі",
                    fontSize = 26.sp,
                    fontWeight = FontWeight.ExtraBold,
                    color = heroHeading
                )
                Text(
                    if (serviceOn) "Торкнися зірки на екрані тесту." else "Натисни «Запустити», щоб почати.",
                    fontSize = 13.5.sp,
                    color = heroSub
                )
                Spacer(Modifier.height(2.dp))
                if (!serviceOn) {
                    Button(
                        onClick = onStart,
                        modifier = Modifier.fillMaxWidth().height(54.dp).shadow(14.dp, RoundedCornerShape(50), spotColor = Coral.copy(alpha = 0.35f), ambientColor = Coral.copy(alpha = 0.20f)),
                        shape = RoundedCornerShape(50),
                        colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
                    ) {
                        Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(19.dp))
                        Spacer(Modifier.width(7.dp))
                        Text(
                            if (hasOverlay) "Запустити" else "Дозволити поверх вікон",
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                } else {
                    OutlinedButton(
                        onClick = onStop,
                        modifier = Modifier.fillMaxWidth().height(54.dp),
                        shape = RoundedCornerShape(50),
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = if (dark) Color.White else p.ink
                        )
                    ) {
                        Icon(Icons.Filled.Close, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(7.dp))
                        Text("Вимкнути", fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }

        // Access list
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "ДОСТУП",
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.6.sp,
                    color = p.faint
                )
                Spacer(Modifier.width(12.dp))
                Box(Modifier.weight(1f).height(1.dp).background(p.stroke))
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(24.dp))
                    .background(p.card)
                    .border(1.dp, p.stroke, RoundedCornerShape(24.dp))
                    .padding(vertical = 8.dp)
            ) {
                AccessRow(
                    num = "01",
                    title = "Доступ до екрана",
                    ready = serviceOn,
                    actionText = "Запустити",
                    onClick = { if (!serviceOn) onStart() }
                )
                RowDivider()
                AccessRow(
                    num = "02",
                    title = "Поверх вікон",
                    ready = hasOverlay,
                    actionText = "Дозволити",
                    onClick = { if (!hasOverlay) onOverlayClick() }
                )
                RowDivider()
                AccessRow(
                    num = "03",
                    title = batteryTitle,
                    ready = ignoringBattery || autostartAllowed,
                    actionText = "Дозволити",
                    onClick = { if (!ignoringBattery && !autostartAllowed) onBatteryClick() }
                )
            }
            Text(
                if (Build.VERSION.SDK_INT >= 34) {
                    "В діалозі: «Діапазон» → «Показати весь екран», потім «Далі»."
                } else {
                    "У діалозі натисніть «Почати», щоб дати доступ до екрана."
                },
                fontSize = 11.5.sp,
                color = p.faint,
                modifier = Modifier.padding(start = 4.dp)
            )
        }

        // Modes — 2x2 grid
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Режим роботи", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = p.ink)
            AssistMode.values().toList().chunked(2).forEach { rowItems ->
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    rowItems.forEach { item ->
                        ModeCard(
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

        Spacer(Modifier.height(2.dp))
    }
}

/**
 * Small inline card on Home that keeps a new release visible after the update
 * dialog was dismissed. Tapping the card reopens the full notes dialog, the
 * "Оновити" pill goes straight to the download channel and the cross hides
 * the reminder for the same 48h window as the dialog.
 */
@Composable
private fun UpdateBannerCard(
    version: String,
    dark: Boolean,
    onOpen: () -> Unit,
    onUpdate: () -> Unit,
    onHide: () -> Unit
) {
    val p = LocalPalette.current
    val background = if (dark) {
        Brush.linearGradient(listOf(Color(0xFF26191B), Color(0xFF1B1417)))
    } else {
        Brush.linearGradient(listOf(Color(0xFFFFF6F1), Color(0xFFFFE7DC)))
    }
    val titleColor = if (dark) Color.White else p.ink
    val subColor = if (dark) Color.White.copy(alpha = 0.60f) else p.muted
    Row(
        Modifier
            .fillMaxWidth()
            .shadow(
                12.dp,
                RoundedCornerShape(20.dp),
                spotColor = Coral.copy(alpha = if (dark) 0.30f else 0.22f),
                ambientColor = Coral.copy(alpha = 0.10f)
            )
            .clip(RoundedCornerShape(20.dp))
            .background(background)
            .border(
                1.dp,
                Coral.copy(alpha = if (dark) 0.32f else 0.20f),
                RoundedCornerShape(20.dp)
            )
            .clickable(onClick = onOpen)
            .padding(start = 12.dp, end = 4.dp, top = 9.dp, bottom = 9.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier
                .size(34.dp)
                .clip(CircleShape)
                .background(CoralBrush),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                Icons.Filled.Refresh,
                contentDescription = null,
                tint = Color.White,
                modifier = Modifier.size(18.dp)
            )
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(
                "Доступне оновлення",
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = titleColor,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                "Версія $version",
                fontSize = 11.5.sp,
                color = subColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.width(6.dp))
        Box(
            Modifier
                .heightIn(min = 34.dp)
                .clip(RoundedCornerShape(50))
                .background(Coral)
                .clickable(onClick = onUpdate)
                .padding(horizontal = 14.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center
        ) {
            Text("Оновити", fontSize = 12.5.sp, fontWeight = FontWeight.Bold, color = Color.White)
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
                tint = if (dark) Color.White.copy(alpha = 0.55f) else p.faint,
                modifier = Modifier.size(14.dp)
            )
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
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text("Відео", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
            Text("Окремий розділ для зйомки ролика", fontSize = 12.5.sp, color = p.muted)
        }

        InfoCard {
            SettingToggle("Режим зйомки", videoMode, onVideoModeChange)
            Text(
                "Без захоплення екрана (запис не перебивається): натискайте зірку на кожному питанні по порядку — кнопка покаже готову відповідь літерою.",
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
                color = p.muted
            )
        }

        if (BuildConfig.VIDEO_SECTION) {
            InfoCard {
                Text("Свої відповіді для зйомки", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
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
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Text("−", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Coral)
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
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                    ) {
                        Text("+", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Coral)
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
                                    .size(40.dp)
                                    .clip(CircleShape)
                                    .background(if (isSelected) Coral else p.soft)
                                    .border(1.dp, if (isSelected) Coral else p.stroke, CircleShape)
                                    .clickable { onCustomLetter(idx, letter) },
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    letter,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isSelected) Color.White else p.body
                                )
                            }
                        }
                    }
                }
                TextButton(onClick = onResetCustom) {
                    Text("Повернути стандартні", fontSize = 13.sp, color = Coral)
                }
            }
        }

        if (!serviceOn) {
            Button(
                onClick = onStart,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                shape = RoundedCornerShape(15.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
            ) {
                Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(7.dp))
                Text(
                    if (hasOverlay) "Запустити помічника" else "Дозволити поверх вікон",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        } else {
            OutlinedButton(
                onClick = onStop,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                shape = RoundedCornerShape(15.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = p.ink)
            ) {
                Icon(Icons.Filled.Close, contentDescription = null, modifier = Modifier.size(19.dp))
                Spacer(Modifier.width(7.dp))
                Text("Вимкнути помічника", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            }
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
private fun PrepScreen(
    input: String,
    onInputChange: (String) -> Unit,
    loading: Boolean,
    results: List<PrepItem>,
    onAnalyze: () -> Unit,
    onPickPhotos: () -> Unit,
    onBack: () -> Unit,
    mode: AssistMode,
    onModeChange: (AssistMode) -> Unit
) {
    val p = LocalPalette.current
    val context = LocalContext.current
    val shortTitles = mapOf(
        AssistMode.FAST to "Швидкий",
        AssistMode.BALANCED to "Баланс",
        AssistMode.AUTO to "Авто",
        AssistMode.MAX to "Макс"
    )
    ScreenColumn {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(p.card)
                    .border(1.dp, p.stroke, CircleShape)
                    .clickable(onClick = onBack),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Filled.ArrowBack,
                    contentDescription = "Назад",
                    tint = p.ink,
                    modifier = Modifier.size(19.dp)
                )
            }
            Spacer(Modifier.width(11.dp))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("Перевір себе", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                Text(
                    "Перевір, як помічник відповідає — без запуску на самому тесті",
                    fontSize = 12.sp,
                    color = p.muted
                )
            }
        }

        InfoCard {
            Text("Режим перевірки", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            AssistMode.values().toList().chunked(2).forEach { rowItems ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    rowItems.forEach { item ->
                        PositionChip(shortTitles[item] ?: item.title, mode == item) { onModeChange(item) }
                    }
                }
            }
            TextButton(onClick = {
                onInputChange(
                    "Скільки буде 7 × 8?\n" +
                        "Який хімічний символ кисню?\n" +
                        "Хто написав «Кобзаря»?"
                )
            }) {
                Text("Спробувати приклад", fontSize = 13.sp, color = Coral)
            }
            OutlinedTextField(
                value = input,
                onValueChange = onInputChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Питання", fontSize = 13.sp) },
                placeholder = { Text("кожне питання з нового рядка", fontSize = 13.sp) },
                minLines = 5,
                maxLines = 10,
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Coral.copy(alpha = 0.65f),
                    unfocusedBorderColor = p.stroke,
                    focusedContainerColor = p.soft,
                    unfocusedContainerColor = p.soft,
                    focusedTextColor = p.ink,
                    unfocusedTextColor = p.ink,
                    focusedLabelColor = p.coralDeep,
                    unfocusedLabelColor = p.muted,
                    cursorColor = Coral
                ),
                shape = RoundedCornerShape(16.dp)
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = onAnalyze,
                    enabled = !loading,
                    modifier = Modifier.weight(1f).height(52.dp).shadow(10.dp, RoundedCornerShape(18.dp), spotColor = Coral.copy(alpha = 0.32f), ambientColor = Coral.copy(alpha = 0.18f)),
                    shape = RoundedCornerShape(18.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
                ) {
                    Text(
                        if (loading) "Думає…" else "Отримати відповіді",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
                OutlinedButton(
                    onClick = onPickPhotos,
                    enabled = !loading,
                    modifier = Modifier.height(52.dp),
                    shape = RoundedCornerShape(18.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Coral)
                ) {
                    Text("З фото", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        if (results.isNotEmpty()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Відповіді (${results.size})",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = p.ink,
                    modifier = Modifier.weight(1f)
                )
                TextButton(onClick = {
                    val text = results.mapIndexed { i, it ->
                        "${i + 1}) ${it.question}\n${it.letter} — ${it.text}"
                    }.joinToString("\n\n")
                    val clipboard =
                        context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText("answers", text))
                    Toast.makeText(context, "Скопійовано ${results.size} відповідей", Toast.LENGTH_SHORT).show()
                }) {
                    Text("Копіювати все", fontSize = 13.sp, color = Coral)
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                results.forEach { item ->
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .shadow(6.dp, RoundedCornerShape(22.dp), ambientColor = Color.Black.copy(alpha = 0.05f), spotColor = Color.Black.copy(alpha = 0.10f))
                            .clip(RoundedCornerShape(22.dp))
                            .background(p.card)
                            .border(1.dp, p.stroke, RoundedCornerShape(22.dp))
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(item.question, fontSize = 12.5.sp, color = p.muted, lineHeight = 17.sp)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (item.letter.isNotBlank()) {
                                Box(
                                    Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(p.coralSoft)
                                        .padding(horizontal = 12.dp, vertical = 6.dp)
                                ) {
                                    Text(
                                        item.letter,
                                        fontSize = if (item.letter.length <= 6) 16.sp else 12.sp,
                                        fontWeight = FontWeight.ExtraBold,
                                        color = p.coralDeep
                                    )
                                }
                                Spacer(Modifier.width(12.dp))
                            }
                            Text(
                                item.text,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Medium,
                                color = p.ink,
                                lineHeight = 19.sp,
                                modifier = Modifier.weight(1f)
                            )
                        }
                        if (item.explanation.isNotBlank()) {
                            Text(
                                item.explanation,
                                fontSize = 12.5.sp,
                                color = p.muted,
                                lineHeight = 17.sp
                            )
                        }
                    }
                }
            }
        } else if (!loading) {
            Text(
                "Можна вставити кілька питань — по одному на рядок, або надіслати фото питань із галереї.",
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
                color = p.muted
            )
        }
        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun AccessRow(
    num: String,
    title: String,
    ready: Boolean,
    actionText: String,
    onClick: () -> Unit
) {
    val p = LocalPalette.current
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier
                .size(27.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(if (ready) ReadyGreen.copy(alpha = 0.13f) else p.soft),
            contentAlignment = Alignment.Center
        ) {
            Text(num, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold, color = if (ready) ReadyGreen else p.muted)
        }
        Spacer(Modifier.width(13.dp))
        Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink, modifier = Modifier.weight(1f))
        Text(
            if (ready) "Готово" else actionText,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (ready) ReadyGreen else Coral
        )
        Spacer(Modifier.width(5.dp))
        Text("›", fontSize = 16.sp, color = p.faint)
    }
}

@Composable
private fun RowDivider() {
    val p = LocalPalette.current
    Box(
        Modifier
            .fillMaxWidth()
            .padding(start = 56.dp, end = 16.dp)
            .height(1.dp)
            .background(p.stroke)
    )
}

@Composable
private fun ModeCard(item: AssistMode, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    Column(
        modifier
            .shadow(if (selected) 10.dp else 4.dp, RoundedCornerShape(22.dp), spotColor = if (selected) Coral.copy(alpha = 0.28f) else Color.Black.copy(alpha = 0.10f), ambientColor = Color.Black.copy(alpha = 0.06f))
            .clip(RoundedCornerShape(22.dp))
            .background(if (selected) Brush.linearGradient(listOf(p.coralSoft, p.card)) else Brush.linearGradient(listOf(p.card, p.card)))
            .border(
                if (selected) 2.dp else 1.dp,
                if (selected) Coral else p.stroke,
                RoundedCornerShape(22.dp)
            )
            .clickable(onClick = onClick)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Box(
            Modifier
                .size(38.dp)
                .clip(CircleShape)
                .background(if (selected) CoralBrush else Brush.linearGradient(listOf(p.coralSoft, p.coralSoft))),
            contentAlignment = Alignment.Center
        ) {
            val tint = if (selected) Color.White else Coral
            when (item) {
                AssistMode.FAST -> Icon(
                    painter = painterResource(R.drawable.ic_star),
                    contentDescription = null,
                    tint = if (selected) Color.White else Color(0xFF141414),
                    modifier = Modifier.size(18.dp)
                )
                AssistMode.BALANCED -> Icon(Icons.Filled.CheckCircle, null, tint = tint, modifier = Modifier.size(19.dp))
                AssistMode.AUTO -> Icon(Icons.Filled.Refresh, null, tint = tint, modifier = Modifier.size(19.dp))
                AssistMode.MAX -> Icon(Icons.Filled.Star, null, tint = tint, modifier = Modifier.size(19.dp))
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(item.title, fontSize = 15.sp, lineHeight = 18.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text(
                item.description,
                fontSize = 12.sp,
                lineHeight = 16.sp,
                color = p.muted,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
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
    appIcon: Int,
    onAppIcon: (Int) -> Unit,
    onOpenPrepTest: () -> Unit,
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
    val ownPreset = OwnProviders.byId(SettingsStore.ownProvider)
    val ownCfg = SettingsStore.ownProviderConfig()
    val ownKeyCount = SettingsStore.ownKeys(ownPreset.id).size
    val ownSummary = if (ownCfg != null) {
        ownPreset.label + " · " + ownCfg.model + (if (ownKeyCount > 1) " · ключів: $ownKeyCount" else "")
    } else {
        ownPreset.label + " · ключ не додано"
    }
    ScreenColumn {
        Text("Налаштування", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)

        InfoCard {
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
                                .shadow(if (bubbleColor == idx) 8.dp else 0.dp, CircleShape, spotColor = Coral.copy(alpha = 0.30f), ambientColor = Coral.copy(alpha = 0.10f))
                                .clip(CircleShape)
                                .background(entry.first)
                                .border(
                                    if (bubbleColor == idx) 2.dp else 1.dp,
                                    if (bubbleColor == idx) Coral else p.stroke,
                                    CircleShape
                                )
                                .clickable { onBubbleColor(idx) },
                            contentAlignment = Alignment.Center
                        ) {
                            if (bubbleColor == idx) {
                                Text("✓", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Color.White)
                            }
                        }
                        Spacer(Modifier.height(3.dp))
                        Text(entry.second, fontSize = 10.sp, color = p.muted)
                    }
                }
            }
        }

        InfoCard {
            Text("Іконка застосунку", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text(
                "Обери вигляд іконки на робочому столі та логотипа в застосунку.",
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
                color = p.muted
            )
            val iconVariants = listOf(
                R.drawable.app_logo_dark to "Темна",
                R.drawable.app_logo_coral to "Корал",
                R.drawable.app_logo_blue to "Синя",
                R.drawable.app_logo_green to "Зелена",
                R.drawable.app_logo_violet to "Фіолет",
                R.drawable.app_logo_white to "Біла"
            )
            iconVariants.chunked(3).forEachIndexed { rowIdx, rowItems ->
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    rowItems.forEachIndexed { colIdx, entry ->
                        val idx = rowIdx * 3 + colIdx
                        val selected = appIcon == idx
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Box(
                                Modifier
                                    .size(58.dp)
                                    .shadow(if (selected) 8.dp else 0.dp, RoundedCornerShape(17.dp), spotColor = Coral.copy(alpha = 0.25f), ambientColor = Coral.copy(alpha = 0.08f))
                                    .clip(RoundedCornerShape(17.dp))
                                    .border(
                                        if (selected) 2.5.dp else 1.dp,
                                        if (selected) Coral else p.stroke,
                                        RoundedCornerShape(17.dp)
                                    )
                                    .clickable { onAppIcon(idx) }
                            ) {
                                Image(
                                    painter = painterResource(entry.first),
                                    contentDescription = entry.second,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize()
                                )
                            }
                            Spacer(Modifier.height(3.dp))
                            Text(
                                entry.second,
                                fontSize = 10.5.sp,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                                color = if (selected) p.coralDeep else p.muted
                            )
                        }
                    }
                }
            }
        }

        InfoCard {
            Text("Відповідь на екрані", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text("Вивід відповіді", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PositionChip("Картка", answerOutput == "card") { onAnswerOutput("card") }
                PositionChip("У кнопці", answerOutput == "button") { onAnswerOutput("button") }
            }
            if (answerOutput == "card") {
                Text("Розмір вікна", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PositionChip("Мала", answerCardSize == AnswerCardMetrics.COMPACT) {
                        onAnswerCardSize(AnswerCardMetrics.COMPACT)
                    }
                    PositionChip("Середня", answerCardSize == AnswerCardMetrics.NORMAL) {
                        onAnswerCardSize(AnswerCardMetrics.NORMAL)
                    }
                    PositionChip("Велика", answerCardSize == AnswerCardMetrics.LARGE) {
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
                PositionChip("Літера", answerDisplay == "letter") { onAnswerDisplay("letter") }
                PositionChip("Текст", answerDisplay == "text") { onAnswerDisplay("text") }
                PositionChip("Разом", answerDisplay == "both") { onAnswerDisplay("both") }
            }
            Text("Тримати відповідь", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PositionChip("5 с", answerHoldSec == 5) { onAnswerHoldSec(5) }
                PositionChip("10 с", answerHoldSec == 10) { onAnswerHoldSec(10) }
                PositionChip("20 с", answerHoldSec == 20) { onAnswerHoldSec(20) }
                PositionChip("Завжди", answerHoldSec == 0) { onAnswerHoldSec(0) }
            }
        }

        InfoCard {
            Text("Поведінка", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text("Тема", fontSize = 13.5.sp, fontWeight = FontWeight.Medium, color = p.ink)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PositionChip("Світла", themeMode == "light") { onThemeMode("light") }
                PositionChip("Темна", themeMode == "dark") { onThemeMode("dark") }
                PositionChip("Системна", themeMode == "system") { onThemeMode("system") }
            }
            HorizontalDivider(color = p.stroke)
            SettingToggle("Коротке пояснення", showExplanation, onShowExplanation)
            HorizontalDivider(color = p.stroke)
            SettingToggle("Вібрація", vibration, onVibration)
            HorizontalDivider(color = p.stroke)
            SettingToggle("Стелс-режим", stealth, onStealth)
            Text(
                "Маленька напівпрозора зірка, приглушена картка відповіді і без вібрації.",
                fontSize = 11.5.sp,
                lineHeight = 15.sp,
                color = p.muted
            )
        }

        InfoCard {
            Text("Свій API-ключ", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text(
                ownSummary,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (ownCfg != null) ReadyGreen else p.coralDeep
            )
            Text(
                "Solver відповідає лише через ваш ключ. Gemini, Groq і OpenRouter мають безкоштовні моделі — ключ створюється за кілька хвилин. Ключ зберігається тільки на цьому телефоні.",
                fontSize = 12.sp,
                lineHeight = 17.sp,
                color = p.muted
            )
            OutlinedButton(
                onClick = onOpenOwnKey,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                shape = RoundedCornerShape(15.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Coral)
            ) {
                Text(if (ownCfg != null) "Модель і ключ" else "Додати ключ", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        InfoCard {
            Text("Перевір себе", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text(
                "Встав питання або прикріпи фото — і побачиш, як помічник відповідає, прямо тут.",
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
                color = p.muted
            )
            Button(
                onClick = onOpenPrepTest,
                modifier = Modifier.fillMaxWidth().height(52.dp).shadow(10.dp, RoundedCornerShape(18.dp), spotColor = Coral.copy(alpha = 0.32f), ambientColor = Coral.copy(alpha = 0.18f)),
                shape = RoundedCornerShape(18.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
            ) {
                Text("Почати перевірку", fontSize = 14.sp, fontWeight = FontWeight.Bold)
            }
        }

        InfoCard {
            Text("Статистика цього пристрою", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            SliderRow(title = "Запусків", value = "$statsLaunches")
            SliderRow(title = "Відповідей отримано", value = "$statsAnswers")
            HorizontalDivider(color = p.stroke)
            SliderRow(title = "Версія застосунку", value = BuildConfig.VERSION_NAME)
            OutlinedButton(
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
                enabled = !updateChecking,
                modifier = Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(15.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = Coral)
            ) {
                Text(
                    if (updateChecking) "Перевіряю…" else "Перевірити оновлення",
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
            if (updateCheckMessage.isNotBlank()) {
                Text(updateCheckMessage, fontSize = 12.sp, color = p.muted)
            }
            if (BuildConfig.TG_CHANNEL_URL.isNotBlank()) {
                Row {
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = onOpenTelegram) {
                        Text("Наш Telegram-канал", fontSize = 13.sp, color = Coral)
                    }
                }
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
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(p.card)
                    .border(1.dp, p.stroke, CircleShape)
                    .clickable(onClick = onBack),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Filled.ArrowBack,
                    contentDescription = "Назад",
                    tint = p.ink,
                    modifier = Modifier.size(19.dp)
                )
            }
            Spacer(Modifier.width(11.dp))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("Свій API-ключ", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                Text("Ключ зберігається лише на цьому телефоні", fontSize = 12.sp, color = p.muted)
            }
        }

        InfoCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(if (cfgNow != null) ReadyGreen.copy(alpha = 0.14f) else p.coralSoft),
                    contentAlignment = Alignment.Center
                ) {
                    Text(if (cfgNow != null) "✓" else "!", fontSize = 15.sp, fontWeight = FontWeight.Bold,
                        color = if (cfgNow != null) ReadyGreen else p.coralDeep)
                }
                Spacer(Modifier.width(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        when {
                            cfgNow != null && keys.size > 1 -> "Ключі додані (${keys.size}) · можна користуватися"
                            cfgNow != null -> "Ключ додано · можна користуватися"
                            else -> "Ключ ще не додано"
                        },
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.Bold,
                        color = p.ink
                    )
                    Text(
                        if (cfgNow != null) preset.label + " · " + cfgNow.model + " · ключів: ${keys.size}" else "Виберіть провайдера й вставте ключ нижче",
                        fontSize = 11.5.sp,
                        color = p.muted
                    )
                }
            }
        }

        InfoCard {
            Text("Провайдер", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
            OwnProviders.presets.chunked(2).forEach { rowItems ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    rowItems.forEach { item ->
                        PositionChip(item.label, provider == item.id) {
                            provider = item.id
                            SettingsStore.ownProvider = item.id
                            keys = SettingsStore.ownKeys(item.id)
                            newKey = ""
                            showNewKey = false
                            checkMessage = ""
                            expandedModel = null
                            quotaMessage = ""
                            liveQuota = SettingsStore.ownLiveQuota(item.id, keys.joinToString("|"))
                        }
                    }
                }
            }
            Text(preset.note, fontSize = 11.5.sp, lineHeight = 15.sp, color = p.muted)
            if (preset.keyUrl.isNotBlank()) {
                TextButton(onClick = {
                    runCatching {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(preset.keyUrl)))
                    }
                }) {
                    Text("Отримати ключ у " + preset.label, fontSize = 13.sp, color = Coral)
                }
            }
        }

        if (!OwnProviders.isCustom(provider)) {
            InfoCard {
                Text("Модель", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
                Text(
                    "Безкоштовні моделі вже підібрані під тести й скріншоти. Виберіть одну — ID можна змінити вручну.",
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    color = p.muted
                )
                preset.models.forEach { item ->
                    val selected = model == item.id
                    val expanded = expandedModel == item.id
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(15.dp))
                            .background(if (selected) p.coralSoft else p.soft)
                            .border(
                                if (selected) 1.5.dp else 1.dp,
                                if (selected) Coral.copy(alpha = 0.7f) else p.stroke,
                                RoundedCornerShape(15.dp)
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
                                Text(item.label, fontSize = 13.sp, fontWeight = FontWeight.Bold, color = p.ink)
                                Text(item.note, fontSize = 11.sp, lineHeight = 14.sp, color = p.muted)
                            }
                            if (item.free) {
                                Text(
                                    "Безкоштовно",
                                    fontSize = 9.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = ReadyGreen,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(50))
                                        .background(ReadyGreen.copy(alpha = 0.12f))
                                        .padding(horizontal = 7.dp, vertical = 3.dp)
                                )
                            }
                            if (selected) {
                                Spacer(Modifier.width(6.dp))
                                Text("✓", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = Coral)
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
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                                modifier = Modifier.heightIn(min = 30.dp)
                            ) {
                                Text(
                                    if (expanded) "Згорнути" else "Детальніше",
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Coral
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
                OutlinedTextField(
                    value = model,
                    onValueChange = {
                        model = it
                        SettingsStore.setOwnModel(provider, it)
                        edited()
                    },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("ID моделі", fontSize = 13.sp) },
                    placeholder = { Text(preset.model, fontSize = 13.sp) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Coral.copy(alpha = 0.65f),
                        unfocusedBorderColor = p.stroke,
                        focusedContainerColor = p.soft,
                        unfocusedContainerColor = p.soft,
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        focusedLabelColor = p.coralDeep,
                        unfocusedLabelColor = p.muted,
                        cursorColor = Coral
                    ),
                    shape = RoundedCornerShape(16.dp)
                )
            }
        } else {
            InfoCard {
                Text("Свій провайдер", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
                Text(
                    "Будь-який OpenAI-сумісний API. Адреса має починатися з https://, а ID моделі — точно збігатися з провайдером.",
                    fontSize = 12.sp,
                    lineHeight = 16.sp,
                    color = p.muted
                )
                OutlinedTextField(
                    value = model,
                    onValueChange = {
                        model = it
                        SettingsStore.setOwnModel(provider, it)
                        edited()
                    },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("ID моделі", fontSize = 13.sp) },
                    placeholder = { Text("наприклад, gpt-4o-mini або deepseek-chat", fontSize = 12.5.sp) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Coral.copy(alpha = 0.65f),
                        unfocusedBorderColor = p.stroke,
                        focusedContainerColor = p.soft,
                        unfocusedContainerColor = p.soft,
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        focusedLabelColor = p.coralDeep,
                        unfocusedLabelColor = p.muted,
                        cursorColor = Coral
                    ),
                    shape = RoundedCornerShape(16.dp)
                )
            }
        }

        InfoCard {
            Text("Ліміти й залишок", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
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
                    color = if (quotaNow.remaining > 0) ReadyGreen else PauseAmber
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
                        color = if (allPaused) p.coralDeep else PauseAmber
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
                OutlinedButton(
                    onClick = {
                        val cfg = SettingsStore.ownProviderConfig()
                        if (cfg == null) {
                            quotaMessage = "Спочатку вкажіть ключ і модель"
                            return@OutlinedButton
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
                    enabled = !quotaBusy,
                    modifier = Modifier.fillMaxWidth().height(44.dp),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Coral)
                ) {
                    Text(
                        if (quotaBusy) "Оновлюю…" else "Оновити залишок OpenRouter",
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }
                if (quotaMessage.isNotBlank()) {
                    Text(
                        quotaMessage,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (quotaMessage.startsWith("OpenRouter:")) ReadyGreen else p.coralDeep
                    )
                }
            }
        }

        InfoCard {
            Text("Ключі", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text(
                "Можна додати кілька ключів одного провайдера (наприклад, з двох акаунтів). Solver пробуватиме їх по черзі, а якщо один вичерпав ліміт — перейде до наступного ключа чи моделі.",
                fontSize = 12.sp,
                lineHeight = 16.sp,
                color = p.muted
            )
            if (keys.isEmpty()) {
                Text("Ключ ще не додано", fontSize = 12.5.sp, color = p.muted)
            } else {
                keys.forEachIndexed { idx, storedKey ->
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = 4.dp),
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
                            Text("Видалити", fontSize = 12.sp, color = Coral)
                        }
                    }
                }
            }
            OutlinedTextField(
                value = newKey,
                onValueChange = { newKey = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Додати ключ", fontSize = 13.sp) },
                placeholder = { Text("Вставте ключ; можна кілька через новий рядок або кому", fontSize = 12.5.sp) },
                singleLine = false,
                maxLines = 4,
                visualTransformation = if (showNewKey) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Coral.copy(alpha = 0.65f),
                    unfocusedBorderColor = p.stroke,
                    focusedContainerColor = p.soft,
                    unfocusedContainerColor = p.soft,
                    focusedTextColor = p.ink,
                    unfocusedTextColor = p.ink,
                    focusedLabelColor = p.coralDeep,
                    unfocusedLabelColor = p.muted,
                    cursorColor = Coral
                ),
                shape = RoundedCornerShape(16.dp)
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { showNewKey = !showNewKey }) {
                    Text(if (showNewKey) "Сховати" else "Показати", fontSize = 13.sp, color = Coral)
                }
                Spacer(Modifier.weight(1f))
                Text("Зберігається автоматично", fontSize = 10.5.sp, color = p.faint)
            }
            Button(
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
                enabled = newKey.isNotBlank() && !promoBusy,
                modifier = Modifier.fillMaxWidth().height(46.dp),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
            ) {
                Text("Додати ключ", fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
            }
            if (OwnProviders.isCustom(provider)) {
                OutlinedTextField(
                    value = base,
                    onValueChange = {
                        base = it
                        SettingsStore.setOwnBaseUrl(provider, it)
                        edited()
                    },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Адреса API (Base URL)", fontSize = 13.sp) },
                    placeholder = { Text("https://api.example.com/v1", fontSize = 13.sp) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Coral.copy(alpha = 0.65f),
                        unfocusedBorderColor = p.stroke,
                        focusedContainerColor = p.soft,
                        unfocusedContainerColor = p.soft,
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        focusedLabelColor = p.coralDeep,
                        unfocusedLabelColor = p.muted,
                        cursorColor = Coral
                    ),
                    shape = RoundedCornerShape(16.dp)
                )
            }
            Button(
                onClick = {
                    if (PromoClient.looksLikePromoCode(newKey)) {
                        redeemPromo(newKey)
                        return@Button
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
                        return@Button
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
                enabled = !checking,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                shape = RoundedCornerShape(15.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
            ) {
                Text(
                    if (checking) "Перевіряю…" else if (keys.size > 1) "Перевірити ключі (${keys.size})" else "Перевірити ключ",
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold
                )
            }
            if (checkMessage.isNotBlank()) {
                val checkOk = (checkMessage.contains("Ключ працює") &&
                    !checkMessage.contains("не підходить") &&
                    !checkMessage.contains("Немає") &&
                    !checkMessage.contains("кодом") &&
                    !checkMessage.contains("Не вдалося")) || checkMessage == "Готово"
                Text(
                    checkMessage,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (checkOk) ReadyGreen else p.coralDeep
                )
            }
        }

        var exaSaved by remember { mutableStateOf(SettingsStore.hasExaKey()) }
        InfoCard {
            Text("Пошук в інтернеті (Exa)", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
            Text(
                "Необов'язково. Основна модель відповідає як завжди, а Exa допомагає перевірити відповідь за результатами пошуку. Ключ Exa зберігається лише на цьому телефоні; у пошук іде лише текст питання, без скріншота.",
                fontSize = 12.sp,
                lineHeight = 16.sp,
                color = p.muted
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(if (exaSaved) ReadyGreen.copy(alpha = 0.14f) else p.soft),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        if (exaSaved) "✓" else "🔎",
                        fontSize = if (exaSaved) 15.sp else 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = if (exaSaved) ReadyGreen else p.muted
                    )
                }
                Spacer(Modifier.width(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        if (exaSaved) "Ключ Exa додано" else "Ключ Exa не додано",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = p.ink
                    )
                    Text(
                        if (exaSaved) {
                            "Ключ збережено — Exa вмикається перемикачем нижче"
                        } else {
                            "Додайте ключ, щоб перевіряти відповіді з пошуком"
                        },
                        fontSize = 11.5.sp,
                        color = p.muted
                    )
                }
            }
            TextButton(onClick = {
                runCatching {
                    context.startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse("https://dashboard.exa.ai/api-keys"))
                    )
                }
            }) {
                Text("Отримати ключ Exa", fontSize = 13.sp, color = Coral)
            }
            OutlinedTextField(
                value = exaInput,
                onValueChange = { exaInput = it; exaMessage = "" },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Ключ Exa", fontSize = 13.sp) },
                placeholder = { Text("Вставте ключ Exa (необов'язково)", fontSize = 12.5.sp) },
                singleLine = true,
                visualTransformation = if (showExaKey) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Coral.copy(alpha = 0.65f),
                    unfocusedBorderColor = p.stroke,
                    focusedContainerColor = p.soft,
                    unfocusedContainerColor = p.soft,
                    focusedTextColor = p.ink,
                    unfocusedTextColor = p.ink,
                    focusedLabelColor = p.coralDeep,
                    unfocusedLabelColor = p.muted,
                    cursorColor = Coral
                ),
                shape = RoundedCornerShape(16.dp)
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { showExaKey = !showExaKey }) {
                    Text(if (showExaKey) "Сховати" else "Показати", fontSize = 13.sp, color = Coral)
                }
                Spacer(Modifier.weight(1f))
                Text("Зберігається лише на телефоні", fontSize = 10.5.sp, color = p.faint)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = {
                        SettingsStore.exaKey = exaInput.trim()
                        exaSaved = SettingsStore.hasExaKey()
                        exaInput = ""
                        exaMessage = "Ключ Exa збережено"
                    },
                    enabled = exaInput.isNotBlank(),
                    modifier = Modifier.weight(1f).height(44.dp),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
                ) {
                    Text("Зберегти ключ", fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                }
                if (exaSaved) {
                    OutlinedButton(
                        onClick = {
                            SettingsStore.exaKey = ""
                            SettingsStore.exaAutoVerify = false
                            exaSaved = false
                            exaAuto = false
                            exaMessage = "Ключ Exa видалено"
                        },
                        modifier = Modifier.height(44.dp),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Coral)
                    ) {
                        Text("Видалити", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            if (exaMessage.isNotBlank()) {
                Text(
                    exaMessage,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (exaMessage.contains("збережено")) ReadyGreen else p.coralDeep
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        "Використовувати Exa",
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = p.ink
                    )
                    Text(
                        "Увімкнено: після кожного питання Solver шукає в Exa й робить другий запит до моделі (подвійний ліміт). Вимкнено: ключ залишається збереженим, але пошук не використовується.",
                        fontSize = 11.5.sp,
                        lineHeight = 15.sp,
                        color = p.muted
                    )
                }
                Switch(
                    checked = exaAuto,
                    enabled = exaSaved,
                    onCheckedChange = {
                        exaAuto = it
                        SettingsStore.exaAutoVerify = it
                    },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Color.White,
                        checkedTrackColor = Coral,
                        checkedBorderColor = Coral,
                        uncheckedThumbColor = Color.White,
                        uncheckedTrackColor = p.soft,
                        uncheckedBorderColor = p.stroke
                    )
                )
            }
            Text(
                "Exa Starter — безкоштовно \$10 на місяць (скидається 1-го числа, не накопичується); цього вистачає на сотні перевірок.",
                fontSize = 11.sp,
                lineHeight = 15.sp,
                color = p.muted
            )
        }

        InfoCard {
            Text("Як це працює", fontSize = 14.5.sp, fontWeight = FontWeight.Bold, color = p.ink)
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
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Історія", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = p.ink, modifier = Modifier.weight(1f))
            if (history.isNotEmpty()) {
                TextButton(onClick = onClear) {
                    Text("Очистити", fontSize = 13.sp, color = Coral)
                }
            }
        }

        if (history.isEmpty()) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(26.dp))
                    .background(p.card)
                    .border(1.dp, p.stroke, RoundedCornerShape(26.dp))
                    .padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                LogoBox(52)
                Text("Поки порожньо", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = p.ink)
                Text(
                    "Відповіді зʼявляться після першого запуску.",
                    fontSize = 12.5.sp,
                    color = p.muted,
                    textAlign = TextAlign.Center
                )
                Button(
                    onClick = onGoHome,
                    shape = RoundedCornerShape(50),
                    colors = ButtonDefaults.buttonColors(containerColor = Coral, contentColor = Color.White)
                ) {
                    Text("На головну", fontWeight = FontWeight.Bold, fontSize = 13.5.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 2.dp))
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                history.take(20).forEach { item ->
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .shadow(6.dp, RoundedCornerShape(22.dp), ambientColor = Color.Black.copy(alpha = 0.05f), spotColor = Color.Black.copy(alpha = 0.10f))
                            .clip(RoundedCornerShape(22.dp))
                            .background(p.card)
                            .border(1.dp, p.stroke, RoundedCornerShape(22.dp))
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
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
                        Text(item.answer, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = p.ink, lineHeight = 19.sp)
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

@Composable
private fun InfoCard(content: @Composable () -> Unit) {
    val p = LocalPalette.current
    Column(
        Modifier
            .fillMaxWidth()
            .shadow(8.dp, RoundedCornerShape(24.dp), ambientColor = Color.Black.copy(alpha = 0.05f), spotColor = Color.Black.copy(alpha = 0.10f))
            .clip(RoundedCornerShape(24.dp))
            .background(p.card)
            .border(1.dp, p.stroke, RoundedCornerShape(24.dp))
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        content()
    }
}

@Composable
private fun sliderColors() = SliderDefaults.colors(
    thumbColor = Coral,
    activeTrackColor = Coral,
    inactiveTrackColor = LocalPalette.current.soft
)

@Composable
private fun SliderRow(title: String, value: String) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
        Box(
            Modifier
                .clip(RoundedCornerShape(50))
                .background(p.coralSoft)
                .padding(horizontal = 9.dp, vertical = 4.dp)
        ) {
            Text(value, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = p.coralDeep)
        }
    }
}

@Composable
private fun StatusPill(active: Boolean) {
    val p = LocalPalette.current
    Row(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(p.card)
            .border(1.dp, p.stroke, RoundedCornerShape(50))
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(if (active) ReadyGreen else p.faint)
        )
        Spacer(Modifier.width(6.dp))
        Text(
            if (active) "Активний" else "Вимкнений",
            fontSize = 11.5.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (active) p.ink else p.muted
        )
    }
}

@Composable
private fun StepRow(number: Int, text: String) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(26.dp)
                .clip(CircleShape)
                .background(p.coralSoft),
            contentAlignment = Alignment.Center
        ) {
            Text("$number", fontWeight = FontWeight.ExtraBold, color = p.coralDeep, fontSize = 12.sp)
        }
        Spacer(Modifier.width(11.dp))
        Text(text, fontSize = 13.sp, lineHeight = 17.sp, color = p.body)
    }
}

@Composable
private fun SettingToggle(title: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink, modifier = Modifier.weight(1f))
        Switch(
            checked = checked,
            onCheckedChange = onChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = Coral,
                checkedBorderColor = Coral,
                uncheckedThumbColor = Color.White,
                uncheckedTrackColor = p.soft,
                uncheckedBorderColor = p.stroke
            )
        )
    }
}

@Composable
private fun PositionChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(
        Modifier
            .shadow(if (selected) 6.dp else 0.dp, RoundedCornerShape(50), spotColor = Coral.copy(alpha = 0.35f), ambientColor = Coral.copy(alpha = 0.15f))
            .clip(RoundedCornerShape(50))
            .background(if (selected) Coral else p.soft)
            .border(1.dp, if (selected) Coral else p.stroke, RoundedCornerShape(50))
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 9.dp)
    ) {
        Text(
            label,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (selected) Color.White else p.body
        )
    }
}
