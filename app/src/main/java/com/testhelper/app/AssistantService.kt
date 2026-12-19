package com.testhelper.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.res.ResourcesCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class AssistantService : Service() {

    companion object {
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        const val ACTION_STOP = "com.testhelper.app.STOP"
        const val ACTION_UPDATE_BUBBLE = "com.testhelper.app.UPDATE_BUBBLE"
        const val EXTRA_BUBBLE_SIZE = "bubble_size"
        const val EXTRA_BUBBLE_ALPHA = "bubble_alpha"
        const val EXTRA_BUBBLE_COLOR = "bubble_color"
        const val EXTRA_STEALTH = "stealth"

        @Volatile
        var isRunning: Boolean = false
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val mainHandler = Handler(Looper.getMainLooper())

    private lateinit var windowManager: WindowManager
    private var capturer: ScreenCapturer? = null
    private var projection: MediaProjection? = null

    private var bubbleView: BubbleView? = null
    private var bubbleParams: WindowManager.LayoutParams? = null

    private var answerView: View? = null
    private var answerJob: Job? = null
    private var answerBubbleJob: Job? = null

    // Answer-card drag state
    private var dragDownX = 0f
    private var dragDownY = 0f
    private var dragStartX = 0
    private var dragStartY = 0
    private var dragMoved = false

    @Volatile
    private var busy = false

    // Last answer + screenshot kept (only while an Exa key is set) so the
    // user can re-check this exact question from the answer card with Exa.
    private var lastVerifyResult: AnalysisResult? = null
    private var lastVerifyBitmap: android.graphics.Bitmap? = null
    @Volatile
    private var verifyBusy = false

    // Filming mode: scripted preset answers by tap order (no screen capture).
    private var videoTapIndex = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        SettingsStore.init(this)
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        createNotificationChannel()
    }

    // Foreground type chosen at first start; reused on later startForeground calls.
    private var fgType: Int = 0

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val earlyResultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val earlyResultData: Intent? = if (Build.VERSION.SDK_INT >= 33) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA) as? Intent
        }
        startForegroundWithType(earlyResultData != null && earlyResultCode != 0)

        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE_BUBBLE -> {
                ensureBubble()
                applyBubbleSize(effectiveBubbleSizeDp())
                bubbleView?.applyBaseAlpha(effectiveBubbleAlpha())
                bubbleView?.setColorScheme(SettingsStore.bubbleColor)
                return START_STICKY
            }
        }

        if (GateChecker.cachedBlocked(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        GateChecker.checkAsync(this) { decision ->
            if (decision.blocked) {
                android.os.Handler(android.os.Looper.getMainLooper()).post { stopSelf() }
            }
        }

        isRunning = true
        SettingsStore.serviceRunning = true
        Telemetry.trackServiceStarted(this)
        Telemetry.trackFunnelOnce(this, "assistant_started", "Запустил помощника")

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= 33) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA) as? Intent
        }

        if (capturer == null && resultData != null && resultCode != 0) {
            try {
                val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                val mp = manager.getMediaProjection(resultCode, resultData)
                projection = mp
                mp.registerCallback(object : MediaProjection.Callback() {
                    override fun onStop() {
                        stopSelf()
                    }
                }, mainHandler)
                capturer = ScreenCapturer(this, mp)
            } catch (e: Exception) {
                showErrorCard("Не вдалося отримати доступ до екрана. Запустіть помічника ще раз.")
                stopSelf()
                return START_NOT_STICKY
            }
        }

        ensureBubble()
        return START_STICKY
    }

    override fun onDestroy() {
        fgType = 0
        isRunning = false
        SettingsStore.serviceRunning = false
        // Stop pending UI/analysis coroutines and delayed touch callbacks so a
        // destroyed service cannot touch removed overlay views.
        scope.cancel()
        mainHandler.removeCallbacksAndMessages(null)
        removeAnswerCard()
        removeBubble()
        clearVerifyState()
        try {
            capturer?.release()
        } catch (_: Exception) {
        }
        try {
            projection?.stop()
        } catch (_: Exception) {
        }
        capturer = null
        projection = null
        super.onDestroy()
    }

    // ---------- foreground notification ----------

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                "assistant",
                getString(R.string.service_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = getString(R.string.service_channel_desc)
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }
    }

    private fun startForegroundWithType(hasProjection: Boolean) {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
            this, 0, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = Intent(this, AssistantService::class.java).setAction(ACTION_STOP)
        val stopPending = PendingIntent.getService(
            this, 1, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification: Notification = NotificationCompat.Builder(this, "assistant")
            .setSmallIcon(R.drawable.ic_star_white)
            .setContentTitle("Solver працює")
            .setContentText("Торкніться зірки на екрані, щоб проаналізувати питання")
            .setContentIntent(pending)
            .addAction(0, "Вимкнути", stopPending)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= 29) {
            // Android 14+ validates the mediaProjection FGS type: without an
            // active screen-capture consent it throws SecurityException
            // (filming mode starts with no capture intent at all). Filming
            // therefore uses the specialUse type; a session that already
            // holds a projection keeps mediaProjection for its lifetime.
            val desiredType = when {
                fgType != 0 -> fgType
                !hasProjection && capturer == null && Build.VERSION.SDK_INT >= 34 ->
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            }
            try {
                startForeground(101, notification, desiredType)
                fgType = desiredType
            } catch (_: Exception) {
                try {
                    startForeground(101, notification)
                    fgType = desiredType
                } catch (_: Exception) {
                }
            }
        } else {
            startForeground(101, notification)
        }
    }

    // ---------- floating bubble ----------

    private fun dp(value: Float): Int =
        (value * resources.displayMetrics.density).toInt().coerceAtLeast(1)

    /** Stealth shrinks/fades the bubble so it is barely noticeable in class. */
    private fun effectiveBubbleSizeDp(): Int =
        if (SettingsStore.stealthMode) 36 else SettingsStore.bubbleSizeDp

    private fun effectiveBubbleAlpha(): Float =
        if (SettingsStore.stealthMode) {
            minOf(SettingsStore.bubbleAlpha, 0.45f)
        } else {
            SettingsStore.bubbleAlpha
        }

    private fun ensureBubble() {
        if (bubbleView != null) return
        val metrics = capturer?.realMetrics() ?: screenMetrics()
        val size = dp(effectiveBubbleSizeDp().toFloat())

        val view = BubbleView(this)
        view.setColorScheme(SettingsStore.bubbleColor)
        view.applyBaseAlpha(effectiveBubbleAlpha())
        val params = WindowManager.LayoutParams(
            size, size,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.LEFT
            x = (metrics.widthPixels - size - dp(14f)).coerceAtLeast(0)
            y = (metrics.heightPixels * 0.38f).toInt()
        }

        var downX = 0f
        var downY = 0f
        var startX = 0
        var startY = 0
        var moved = false
        var longPressFired = false
        var longPressRunnable: Runnable? = null

        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    startX = params.x
                    startY = params.y
                    moved = false
                    longPressFired = false
                    val r = Runnable {
                        if (!moved) {
                            longPressFired = true
                            openApp()
                        }
                    }
                    longPressRunnable = r
                    mainHandler.postDelayed(r, 650)
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX
                    val dy = event.rawY - downY
                    if (!moved && (kotlin.math.abs(dx) > dp(8f) || kotlin.math.abs(dy) > dp(8f))) {
                        moved = true
                        longPressRunnable?.let { mainHandler.removeCallbacks(it) }
                    }
                    if (moved) {
                        val sw = metricsWidth()
                        val sh = metricsHeight()
                        params.x = (startX + dx).toInt().coerceIn(0, (sw - view.width).coerceAtLeast(0))
                        params.y = (startY + dy).toInt().coerceIn(0, (sh - view.height).coerceAtLeast(0))
                        try {
                            windowManager.updateViewLayout(view, params)
                        } catch (_: Exception) {
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    longPressRunnable?.let { mainHandler.removeCallbacks(it) }
                    if (!moved && !longPressFired) {
                        // Tapping the pill just re-runs the analysis right away.
                        revertBubbleAnswer()
                        analyzeCurrentScreen()
                    }
                    true
                }
                else -> false
            }
        }

        bubbleView = view
        bubbleParams = params
        try {
            windowManager.addView(view, params)
        } catch (e: Exception) {
            bubbleView = null
            bubbleParams = null
        }
    }

    private fun applyBubbleSize(sizeDp: Int) {
        val bv = bubbleView ?: return
        val prm = bubbleParams ?: return
        if (bv.answerText != null) return // pill width is managed separately
        val sz = dp(sizeDp.toFloat())
        prm.width = sz
        prm.height = sz
        prm.x = prm.x.coerceIn(0, (metricsWidth() - sz).coerceAtLeast(0))
        prm.y = prm.y.coerceIn(0, (metricsHeight() - sz).coerceAtLeast(0))
        try {
            windowManager.updateViewLayout(bv, prm)
        } catch (_: Exception) {
        }
    }

    private fun showAnswerInBubble(text: String) {
        val bv = bubbleView ?: return
        removeAnswerCard()
        clearVerifyState()
        bv.answerText = text
        val paint = android.graphics.Paint().apply {
            textSize = dp(13f).toFloat()
            typeface = android.graphics.Typeface.create(
                "sans-serif-medium", android.graphics.Typeface.BOLD
            )
        }
        val targetW = (paint.measureText(text) + dp(52f))
            .toInt()
            .coerceIn(dp(110f), dp(240f))
        val targetH = dp(effectiveBubbleSizeDp().coerceAtLeast(44).toFloat())
        bubbleParams?.let { prm ->
            prm.width = targetW
            prm.height = targetH
            prm.x = prm.x.coerceIn(0, (metricsWidth() - targetW).coerceAtLeast(0))
            prm.y = prm.y.coerceIn(0, (metricsHeight() - targetH).coerceAtLeast(0))
            try {
                windowManager.updateViewLayout(bv, prm)
            } catch (_: Exception) {
            }
        }
        answerBubbleJob?.cancel()
        val holdSec = SettingsStore.answerHoldSec
        answerBubbleJob = if (holdSec > 0) {
            scope.launch {
                delay(holdSec * 1000L)
                revertBubbleAnswer()
            }
        } else {
            null
        }
    }

    private fun revertBubbleAnswer() {
        answerBubbleJob?.cancel()
        answerBubbleJob = null
        val bv = bubbleView ?: return
        bv.answerText = null
        val sz = dp(effectiveBubbleSizeDp().toFloat())
        bubbleParams?.let { prm ->
            prm.width = sz
            prm.height = sz
            prm.x = prm.x.coerceIn(0, (metricsWidth() - sz).coerceAtLeast(0))
            prm.y = prm.y.coerceIn(0, (metricsHeight() - sz).coerceAtLeast(0))
            try {
                windowManager.updateViewLayout(bv, prm)
            } catch (_: Exception) {
            }
        }
    }

    private fun screenMetrics() = capturer?.realMetrics() ?: run {
        val metrics = android.util.DisplayMetrics()
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay.getMetrics(metrics)
        metrics
    }

    private fun metricsWidth(): Int = screenMetrics().widthPixels
    private fun metricsHeight(): Int = screenMetrics().heightPixels

    private fun removeBubble() {
        bubbleView?.let {
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {
            }
        }
        bubbleView = null
        bubbleParams = null
    }

    private fun openApp() {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        try {
            startActivity(intent)
        } catch (_: Exception) {
        }
    }

    // ---------- capture + analysis ----------

    /**
     * Filming mode: one streaming request on a downscaled screenshot.
     * The letter pill appears as soon as the letter streams in.
     */
    private suspend fun handleVideoAnswer(source: android.graphics.Bitmap, language: String) {
        val startedMs = System.currentTimeMillis()
        val scaled = if (source.width > 800) {
            val nh = (800f * source.height / source.width).toInt().coerceAtLeast(1)
            android.graphics.Bitmap.createScaledBitmap(source, 800, nh, true)
        } else {
            source
        }
        val shownLetter = java.util.concurrent.atomic.AtomicReference<String?>(null)
        try {
            val vRes = withContext(Dispatchers.IO) {
                AiClient.analyzeVideo(scaled, language) { letter, question ->
                    val preset = PresetAnswers.match(question)
                    if (preset != null) {
                        if (shownLetter.compareAndSet(null, preset.letter)) {
                            scope.launch {
                                delay(700)
                                showAnswerInBubble(preset.letter)
                            }
                        }
                    } else if (letter.isNotBlank() &&
                        shownLetter.compareAndSet(null, letter)
                    ) {
                        scope.launch { showAnswerInBubble(letter) }
                    }
                }
            }
            if (scaled !== source) {
                try {
                    scaled.recycle()
                } catch (_: Exception) {
                }
            }
            val preset = PresetAnswers.match(vRes.question)
            val display = preset?.letter ?: vRes.letter.ifBlank { vRes.text }
            if (display.isNotBlank()) {
                if (shownLetter.get() != display) showAnswerInBubble(display)
                SettingsStore.saveHistory(
                    HistoryItem(System.currentTimeMillis(), vRes.question, display, "")
                )
                Telemetry.trackAnswer(
                    this@AssistantService, AiClient.lastProviderCode,
                    mode = "VIDEO",
                    durationMs = System.currentTimeMillis() - startedMs,
                    confidence = vRes.confidence,
                    question = vRes.question,
                    answerText = display,
                    optionsCount = 1,
                    answerLetter = vRes.letter
                )
            }
            if (SettingsStore.vibration && !SettingsStore.stealthMode) vibrate(35)
        } catch (e: Exception) {
            if (scaled !== source) {
                try {
                    scaled.recycle()
                } catch (_: Exception) {
                }
            }
            try {
                val fb = withContext(Dispatchers.IO) {
                    AiClient.analyzeScreenshot(source, AssistMode.FAST, language)
                }
                val first = fb.answers.firstOrNull()
                val disp = first?.letter?.ifBlank { first.text } ?: ""
                if (disp.isNotBlank()) {
                    showAnswerInBubble(disp)
                    SettingsStore.saveHistory(
                        HistoryItem(System.currentTimeMillis(), "", disp, "")
                    )
                    Telemetry.trackAnswer(
                        this@AssistantService, AiClient.lastProviderCode,
                        mode = "FAST",
                        durationMs = System.currentTimeMillis() - startedMs,
                        confidence = fb.confidence,
                        question = fb.question,
                        answerText = disp,
                        tokens = AiClient.lastTotalTokens,
                        promptTokens = AiClient.lastPromptTokens,
                        completionTokens = AiClient.lastCompletionTokens,
                        optionsCount = if (fb.options.isNotEmpty()) fb.options.size else fb.answers.size,
                        answerLetter = fb.answers.joinToString(", ") { it.letter },
                        options = fb.options,
                        explanation = fb.explanation
                    )
                    if (SettingsStore.vibration && !SettingsStore.stealthMode) vibrate(35)
                } else {
                    showErrorCard("Не вдалося отримати відповідь")
                }
            } catch (e2: Exception) {
                showErrorCard(
                    (e2 as? AiException)?.message ?: "Не вдалося отримати відповідь"
                )
            }
        }
    }

    private fun analyzeCurrentScreen() {
        if (busy) return
        if (GateChecker.cachedBlocked(this)) {
            showErrorCard("Доступ заблоковано. Деталі — у застосунку Solver.")
            stopSelf()
            return
        }

        // Filming mode is fully scripted: no screen capture at all (it would
        // clash with the screen recorder's own capture session). Each tap
        // on the star advances to the next preset answer, after a short
        // natural pause.
        if (SettingsStore.videoMode && BuildConfig.VIDEO_SECTION) {
            busy = true
            bubbleView?.busy = true
            bubbleView?.startSpin()
            scope.launch {
                try {
                    val preset = PresetAnswers.filming8.getOrNull(videoTapIndex)
                    // User-edited sequence (Video tab) wins over the built-in
                    // preset for this tap position when a letter is set.
                    val customLetter = SettingsStore.filmingCustom
                        .getOrNull(videoTapIndex)?.takeIf { it.isNotBlank() }
                    val letter = customLetter ?: preset?.letter
                    videoTapIndex++
                    // Human-like pause before the answer appears (slower and
                    // less robotic on camera; TikTok edit speeds it up later).
                    delay(java.util.concurrent.ThreadLocalRandom.current().nextLong(1400, 2600))
                    if (letter != null) {
                        showAnswerInBubble(letter)
                        SettingsStore.saveHistory(
                            HistoryItem(
                                System.currentTimeMillis(), "", letter, ""
                            )
                        )
                        Telemetry.trackAnswer(
                            this@AssistantService, -1,
                            mode = "VIDEO_SCRIPT", scripted = true,
                            answerText = preset?.text ?: letter
                        )
                        if (SettingsStore.vibration && !SettingsStore.stealthMode) vibrate(35)
                    } else {
                        showErrorCard("Питання закінчились")
                    }
                } finally {
                    busy = false
                    bubbleView?.busy = false
                    bubbleView?.stopSpin()
                    bubbleView?.visibility = View.VISIBLE
                }
            }
            return
        }

        val capturerLocal = capturer
        if (capturerLocal == null) {
            showErrorCard("Спочатку запустіть помічника в головному вікні програми.")
            return
        }
        busy = true
        bubbleView?.busy = true
        bubbleView?.startSpin()

        scope.launch {
            var bitmap: android.graphics.Bitmap? = null
            val startedMs = System.currentTimeMillis()
            try {
                removeAnswerCard()
                clearVerifyState()
                revertBubbleAnswer()
                delay(160)

                // The mini button stays visible for the whole capture;
                // the model is told to ignore it (see prompt).
                bitmap = withContext(Dispatchers.IO) {
                    if (SettingsStore.videoMode && BuildConfig.VIDEO_SECTION) {
                        capturerLocal.captureFast()
                    } else {
                        capturerLocal.captureFresh()
                    }
                }

                bubbleView?.visibility = View.VISIBLE

                val mode = SettingsStore.mode
                val language = SettingsStore.answerLanguage

                if (SettingsStore.videoMode && BuildConfig.VIDEO_SECTION) {
                    handleVideoAnswer(bitmap!!, language)
                    return@launch
                }

                var result = withContext(Dispatchers.IO) {
                    AiClient.analyzeScreenshot(
                        bitmap!!,
                        if (mode == AssistMode.AUTO || mode == AssistMode.BALANCED) {
                            AssistMode.FAST
                        } else {
                            mode
                        },
                        language
                    )
                }

                // Repeat-question cache: if this exact question was answered
                // before and all its answer texts are among current options,
                // reuse the cached letters and skip the expensive passes.
                var fromCache = false
                // On pages without visible labels the letter is only an order
                // position. Generic instructions repeat across questions while
                // the options can stay identical (true/false "Так/Ні"), so a
                // cache hit there can replay the first answer on every item.
                if (result.labelsVisible) run {
                    val cachedItems = SettingsStore.cacheGet(
                        PresetAnswers.normalize(result.question)
                    )
                    if (cachedItems != null && result.answers.isNotEmpty()) {
                        val cachedTexts = (0 until cachedItems.length()).map { i ->
                            cachedItems.optJSONObject(i)?.optString("t", "") ?: ""
                        }
                        val allPresent = cachedTexts.isNotEmpty() &&
                            cachedTexts.all { it.isNotBlank() } && cachedTexts.all { ct ->
                                result.answers.any {
                                    PresetAnswers.normalize(it.text) == PresetAnswers.normalize(ct)
                                }
                            }
                        if (allPresent) {
                            result = result.copy(
                                answers = result.answers.map { a ->
                                    val idx = cachedTexts.indexOfFirst {
                                        PresetAnswers.normalize(it) ==
                                            PresetAnswers.normalize(a.text)
                                    }
                                    if (idx >= 0) {
                                        val cachedObj = cachedItems.optJSONObject(idx)
                                        a.copy(
                                            letter = cachedObj?.optString("l", "")
                                                ?.takeIf { it.isNotBlank() } ?: a.letter,
                                            isInput = cachedObj?.optBoolean("i", a.isInput)
                                                ?: a.isInput
                                        )
                                    } else {
                                        a
                                    }
                                }
                            )
                            fromCache = true
                        }
                    }
                }

                // Fast first pass. Unsure answers get ONE careful second
                // pass — merged with the web-search refinement when search
                // is needed, so slow cases cost 2 requests instead of 3.
                val escalateThreshold = when (mode) {
                    AssistMode.AUTO -> 0.75
                    AssistMode.BALANCED -> 0.88
                    AssistMode.MAX -> 0.9
                    else -> 1.0
                }
                // A letter-only reply on a page without visible labels was
                // resolved by position; re-check it with the image even when
                // the model claims high confidence.
                val inferredFromOrder = result.answers.any { it.textInferred }
                // The model's own letter and text disagree, or the answer text
                // names no visible option: re-check even at confidence 1.0.
                val inconsistent = result.answerIssue.isNotBlank()
                val needsDeepCheck = !fromCache &&
                    (mode != AssistMode.FAST || inconsistent) &&
                    (result.confidence < escalateThreshold ||
                        (result.needsSearch && result.confidence < 0.92) ||
                        inferredFromOrder ||
                        inconsistent)
                // A deep check is the only second pass: server-side web search
                // is not available anymore, everything runs on the user key.
                if (needsDeepCheck) {
                    try {
                        val r2 = withContext(Dispatchers.IO) {
                            AiClient.analyzeScreenshot(
                                bitmap = bitmap!!,
                                mode = when (mode) {
                                    AssistMode.AUTO -> AssistMode.AUTO
                                    AssistMode.MAX -> AssistMode.MAX
                                    else -> AssistMode.BALANCED
                                },
                                languageCode = language,
                                searchContext = "Your first quick answer may be wrong " +
                                    "(confidence ${result.confidence}). Re-evaluate carefully from the image." +
                                    when (result.answerIssue) {
                                        "letter_text_mismatch" ->
                                            " In your previous reply the letter and the answer text pointed at DIFFERENT options — check the visible label of the chosen option and return the correct label and its exact text."
                                        "text_no_option" ->
                                            " In your previous reply the answer text did not match any of the listed options exactly — copy the chosen option text exactly as shown."
                                        else -> ""
                                    },
                                previousJson = AiClient.resultToJson(result),
                                includeImage = true
                            )
                        }
                        if (r2.answers.isNotEmpty()) result = mergeInputFlags(r2, result)
                    } catch (_: Exception) {
                    }
                }

                // Optional Exa web verification (user's own key). Runs silently
                // when the "verify every answer" setting is on; any Exa/model
                // failure keeps the first answer as is.
                var exaVerified = false
                if (!fromCache && result.answers.isNotEmpty() && result.question.isNotBlank() &&
                    SettingsStore.hasExaKey() && SettingsStore.exaAutoVerify
                ) {
                    val query = ExaClient.buildQuery(result.question, result.options)
                    val digest = if (query.isNotBlank()) {
                        withContext(Dispatchers.IO) { ExaClient.searchDigest(query) }
                    } else {
                        null
                    }
                    if (digest != null) {
                        try {
                            val r2 = withContext(Dispatchers.IO) {
                                AiClient.analyzeScreenshot(
                                    bitmap = bitmap!!,
                                    mode = verifyMode(mode),
                                    languageCode = language,
                                    searchContext = ExaClient.verificationPrompt(digest),
                                    previousJson = AiClient.resultToJson(result),
                                    includeImage = true
                                )
                            }
                            if (r2.answers.isNotEmpty()) {
                                result = mergeInputFlags(r2, result)
                                exaVerified = true
                            }
                        } catch (_: Exception) {
                        }
                    }
                }

                if (!fromCache && result.labelsVisible && result.question.isNotBlank() &&
                    result.confidence >= 0.7 && result.answers.isNotEmpty() &&
                    result.answerIssue.isBlank()
                ) {
                    SettingsStore.cachePut(
                        PresetAnswers.normalize(result.question),
                        result.answers
                    )
                }

                if (result.answers.isNotEmpty()) {
                    SettingsStore.saveHistory(
                        HistoryItem(
                            timeMs = System.currentTimeMillis(),
                            question = result.question,
                            answer = if (result.answers.isNotEmpty() &&
                                result.answers.all { it.letter.isNotBlank() }
                            ) {
                                result.answers.joinToString(", ") { it.letter }
                            } else {
                                result.answers.joinToString(" • ") { it.text }
                            },
                            explanation = result.explanation
                        )
                    )
                }

                if (result.answers.isNotEmpty()) {
                    Telemetry.trackAnswer(
                        this@AssistantService, AiClient.lastProviderCode,
                        mode = mode.name,
                        durationMs = System.currentTimeMillis() - startedMs,
                        confidence = result.confidence,
                        searchUsed = exaVerified,
                        question = result.question,
                        answerText = result.answers.joinToString(" • ") { it.text },
                        tokens = AiClient.lastTotalTokens,
                        promptTokens = AiClient.lastPromptTokens,
                        completionTokens = AiClient.lastCompletionTokens,
                        optionsCount = if (result.options.isNotEmpty()) result.options.size else result.answers.size,
                        answerLetter = result.answers.joinToString(", ") { it.letter },
                        options = result.options,
                        explanation = result.explanation
                    )
                }
                // Keep the screenshot + answer while an Exa key is set so the
                // card's "Перевірити з пошуком" button can re-check this exact
                // question (the capture bitmap is recycled in finally below).
                clearVerifyState()
                if (result.answers.isNotEmpty() && SettingsStore.hasExaKey()) {
                    val keep = withContext(Dispatchers.IO) { copyForVerify(bitmap!!) }
                    storeVerifyState(result, keep)
                }
                showResultCard(result, verified = exaVerified)
                if (SettingsStore.vibration && !SettingsStore.stealthMode) vibrate(45)
            } catch (e: Exception) {
                bubbleView?.visibility = View.VISIBLE
                val message = when (e) {
                    is AiException -> e.message ?: "Щось пішло не так. Спробуйте ще раз."
                    else -> "Щось пішло не так. Спробуйте ще раз трохи згодом."
                }
                val category = when {
                    message.contains("ліміт") || message.contains("Забагато") -> "rate_limit"
                    message.contains("ключ", ignoreCase = true) -> "auth"
                    message.contains("з'єднання") || message.contains("інтернет") -> "network"
                    else -> message.take(100)
                }
                Telemetry.trackError(this@AssistantService, category)
                showErrorCard(message)
            } finally {
                try {
                    bitmap?.recycle()
                } catch (_: Exception) {
                }
                busy = false
                bubbleView?.busy = false
                bubbleView?.stopSpin()
                bubbleView?.visibility = View.VISIBLE
            }
        }
    }

    /** Refinement passes may drop `input`/`letter` flags; restore them by matching answer text. */
    private fun mergeInputFlags(current: AnalysisResult, previous: AnalysisResult): AnalysisResult {
        val merged = current.answers.map { a ->
            val prev = previous.answers.firstOrNull { it.text == a.text }
            a.copy(
                isInput = a.isInput || prev?.isInput == true,
                letter = a.letter.ifBlank { prev?.letter ?: "" }
            )
        }
        return current.copy(
            questionBox = current.questionBox ?: previous.questionBox,
            answers = merged,
            // A refinement pass without an options list must not make the UI
            // think the page suddenly has visible option labels.
            labelsVisible = if (current.options.isNotEmpty()) {
                current.labelsVisible
            } else {
                previous.labelsVisible
            }
        )
    }

    // ---------- optional Exa web verification ----------

    private fun verifyMode(mode: AssistMode): AssistMode = when (mode) {
        AssistMode.AUTO -> AssistMode.AUTO
        AssistMode.MAX -> AssistMode.MAX
        else -> AssistMode.BALANCED
    }

    /** Downscaled copy (same 900px limit as AiClient) kept for a later Exa re-check. */
    private fun copyForVerify(src: android.graphics.Bitmap): android.graphics.Bitmap? {
        return try {
            if (src.width > 900) {
                val nh = (900f * src.height / src.width).toInt().coerceAtLeast(1)
                android.graphics.Bitmap.createScaledBitmap(src, 900, nh, true)
            } else {
                src.copy(android.graphics.Bitmap.Config.ARGB_8888, false)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun clearVerifyState() {
        lastVerifyResult = null
        val old = lastVerifyBitmap
        lastVerifyBitmap = null
        if (old != null && !verifyBusy) {
            try {
                old.recycle()
            } catch (_: Exception) {
            }
        }
    }

    private fun storeVerifyState(result: AnalysisResult, bmp: android.graphics.Bitmap?) {
        lastVerifyResult = result
        if (bmp != null) {
            val old = lastVerifyBitmap
            lastVerifyBitmap = bmp
            if (old != null && old !== bmp && !verifyBusy) {
                try {
                    old.recycle()
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun historyAnswer(result: AnalysisResult): String =
        if (result.answers.isNotEmpty() && result.answers.all { it.letter.isNotBlank() }) {
            result.answers.joinToString(", ") { it.letter }
        } else {
            result.answers.joinToString(" • ") { it.text }
        }

    /** Card button "🔎 Перевірити з пошуком": Exa search + one careful model pass. */
    private fun startExaVerify() {
        if (verifyBusy || busy) return
        val base = lastVerifyResult ?: return
        val bmp = lastVerifyBitmap ?: return
        if (base.answers.isEmpty() || !SettingsStore.hasExaKey()) return
        val query = ExaClient.buildQuery(base.question, base.options)
        if (query.isBlank()) {
            Toast.makeText(
                this, "Не вдалося розпізнати текст питання для пошуку", Toast.LENGTH_SHORT
            ).show()
            return
        }
        verifyBusy = true
        val mode = SettingsStore.mode
        val language = SettingsStore.answerLanguage
        showResultCard(base, verified = false, verifying = true, allowPill = false)
        scope.launch {
            var updated: AnalysisResult? = null
            try {
                val digest = withContext(Dispatchers.IO) { ExaClient.searchDigest(query) }
                if (digest != null) {
                    val r2 = withContext(Dispatchers.IO) {
                        AiClient.analyzeScreenshot(
                            bitmap = bmp,
                            mode = verifyMode(mode),
                            languageCode = language,
                            searchContext = ExaClient.verificationPrompt(digest),
                            previousJson = AiClient.resultToJson(base),
                            includeImage = true
                        )
                    }
                    if (r2.answers.isNotEmpty()) updated = mergeInputFlags(r2, base)
                }
            } catch (_: Exception) {
                updated = null
            } finally {
                verifyBusy = false
            }
            // A newer analysis replaced this question while Exa was searching.
            if (lastVerifyResult !== base) {
                if (lastVerifyBitmap !== bmp && !bmp.isRecycled) {
                    try {
                        bmp.recycle()
                    } catch (_: Exception) {
                    }
                }
                return@launch
            }
            val res = updated
            if (res != null) {
                lastVerifyResult = res
                SettingsStore.updateLatestHistory(
                    res.question, historyAnswer(res), res.explanation
                )
                showResultCard(res, verified = true, allowPill = false)
            } else {
                showResultCard(base, verified = false, allowPill = false)
                Toast.makeText(
                    this@AssistantService,
                    "Не вдалося перевірити з пошуком — відповідь без змін",
                    Toast.LENGTH_SHORT
                ).show()
            }
        }
    }

    // ---------- answer card overlay ----------

    private fun showResultCard(
        result: AnalysisResult,
        verified: Boolean = false,
        verifying: Boolean = false,
        allowPill: Boolean = true
    ) {
        val canVerify = SettingsStore.hasExaKey() && result.answers.isNotEmpty() &&
            ExaClient.buildQuery(result.question, result.options).isNotBlank()
        val manualVerify = canVerify && !verified && !verifying
        // Short answers (including several correct options / matching pairs /
        // several typed blanks) can be shown right inside the bubble. When a
        // manual Exa check is available keep the card so the button is reachable.
        if (allowPill && !manualVerify && SettingsStore.answerOutput == "button" &&
            result.answers.isNotEmpty()
        ) {
            val allHaveLetters = result.answers.all { it.letter.isNotBlank() }
            // Without visible labels (vseosvita-style radio rows) the letter is
            // only an option position, so keep the option text next to it.
            val orderOnly = allHaveLetters && !result.labelsVisible
            val pillText = when (SettingsStore.answerDisplay) {
                "text" -> result.answers.joinToString(" • ") { it.text }
                "both" -> if (allHaveLetters) {
                    result.answers.joinToString(" • ") { "${it.letter} · ${it.text}" }
                } else {
                    result.answers.joinToString(" • ") { it.text }
                }
                else -> if (allHaveLetters) {
                    if (orderOnly) {
                        result.answers.joinToString(" • ") { "${it.letter} · ${it.text}" }
                    } else {
                        result.answers.joinToString(", ") { it.letter }
                    }
                } else {
                    result.answers.joinToString(" • ") { it.text }
                }
            }
            if (pillText.length <= 26 && !pillText.contains("\n")) {
                showAnswerInBubble(pillText)
                return
            }
        }
        removeAnswerCard()
        val answerText = if (result.answers.isEmpty()) {
            "Питання на екрані не знайдено"
        } else {
            val isPairs = result.answers.size > 1 && result.answers.any {
                it.text.contains("—") || it.text.contains("–")
            }
            result.answers.joinToString(if (isPairs) "\n" else " • ") { it.text }
        }
        val explanation = if (SettingsStore.showExplanation) result.explanation else ""
        val hasLetters = result.answers.isNotEmpty() &&
            result.answers.all { it.letter.isNotBlank() }
        val letterText = if (hasLetters && SettingsStore.answerDisplay != "text") {
            result.answers.joinToString(", ") { it.letter }
        } else {
            ""
        }
        // Letter mode: only the letter (+explanation). Both mode: letter on
        // top, answer text below it. Text mode: no letter at all. When the
        // page has no visible labels the letter is only a position, so the
        // option text is shown below it even in letter mode.
        val bodyText = when {
            hasLetters && SettingsStore.answerDisplay == "both" ->
                answerText + if (explanation.isNotBlank()) "\n$explanation" else ""
            hasLetters && SettingsStore.answerDisplay == "letter" && !result.labelsVisible ->
                answerText + if (explanation.isNotBlank()) "\n$explanation" else ""
            else -> explanation
        }
        val keepOpen = manualVerify || verifying
        showCard(
            title = if (result.answers.isEmpty()) "Підказка" else "Правильна відповідь",
            answer = answerText,
            body = bodyText,
            autoDismissMs = if (keepOpen || SettingsStore.answerHoldSec <= 0) {
                Long.MAX_VALUE
            } else {
                SettingsStore.answerHoldSec * 1000L
            },
            boxes = result.answers.mapNotNull { it.box },
            questionBox = result.questionBox,
            letterText = letterText,
            verifyLabel = when {
                verifying -> "🔎 Перевіряю з пошуком…"
                verified -> "✓ Перевірено з пошуком (Exa)"
                manualVerify -> "🔎 Перевірити з пошуком"
                else -> ""
            },
            verifyClickable = manualVerify,
            onVerify = { startExaVerify() }
        )
    }

    private fun showErrorCard(message: String) {
        showCard(
            title = "Помічник",
            answer = message,
            body = "",
            autoDismissMs = 9_000L,
            isError = true
        )
    }

    private fun showCard(
        title: String,
        answer: String,
        body: String,
        autoDismissMs: Long,
        isError: Boolean = false,
        boxes: List<BoxNorm> = emptyList(),
        questionBox: BoxNorm? = null,
        letterText: String = "",
        verifyLabel: String = "",
        verifyClickable: Boolean = false,
        onVerify: (() -> Unit)? = null
    ) {
        removeAnswerCard()

        val density = resources.displayMetrics.density
        fun pd(v: Float) = (v * density).toInt()

        val fontBold = ResourcesCompat.getFont(this, R.font.inter_bold)
        val fontSemi = ResourcesCompat.getFont(this, R.font.inter_semibold)
        val fontRegular = ResourcesCompat.getFont(this, R.font.inter_regular)
        val fontMedium = ResourcesCompat.getFont(this, R.font.inter_medium)

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            // Taps on the card body do nothing (no copy and no click-through
            // to the test underneath); the close button and drag header still
            // receive their own touches.
            isClickable = true
            setPadding(pd(17f), pd(13f), pd(17f), pd(15f))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = pd(22f).toFloat()
                // Stealth: dim translucent card with no colored rim.
                if (SettingsStore.stealthMode && !isError) {
                    setColor(0xD91A1A1E.toInt())
                    setStroke(pd(1f), Color.parseColor("#3A3A42"))
                } else {
                    gradientType = GradientDrawable.LINEAR_GRADIENT
                    orientation = GradientDrawable.Orientation.TOP_BOTTOM
                    colors = intArrayOf(
                        Color.parseColor("#23232F"),
                        Color.parseColor("#14141A")
                    )
                    setStroke(
                        pd(1f),
                        if (isError) Color.parseColor("#F59E0B") else Color.parseColor("#FF4D2E")
                    )
                }
            }
            elevation = pd(10f).toFloat()
        }

        // Drag handle pill
        val handleBox = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val handle = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(pd(40f), pd(5f)).apply {
                bottomMargin = pd(9f)
            }
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = pd(2.5f).toFloat()
                setColor(Color.parseColor("#555560"))
            }
        }
        handleBox.addView(handle)
        card.addView(handleBox)

        // Header: title + prominent circular close button (also the drag area)
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val spacer = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }
        val closeView = TextView(this).apply {
            text = "✕"
            textSize = 12f
            typeface = fontBold
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(pd(30f), pd(30f))
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#2E2E36"))
            }
            setOnClickListener { removeAnswerCard() }
        }
        header.addView(spacer)
        header.addView(closeView)
        card.addView(header)

        val answerTextView = TextView(this).apply {
            text = letterText.ifBlank { answer }
            textSize = 17f
            typeface = ResourcesCompat.getFont(this@AssistantService, R.font.inter_extrabold)
            setTextColor(Color.WHITE)
            setLineSpacing(0f, 1.12f)
            setPadding(0, pd(5f), 0, 0)
            maxLines = if (letterText.isNotBlank()) 3 else 6
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        card.addView(answerTextView)

        if (body.isNotBlank()) {
            val bodyView = TextView(this).apply {
                text = body
                textSize = 12f
                typeface = fontRegular
                setTextColor(Color.parseColor("#C9C9D1"))
                setLineSpacing(0f, 1.25f)
                setPadding(0, pd(4f), 0, 0)
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
            }
            card.addView(bodyView)
        }

        if (verifyLabel.isNotBlank()) {
            val verifyView = TextView(this).apply {
                text = verifyLabel
                textSize = 13f
                typeface = fontSemi
                gravity = Gravity.CENTER
                setTextColor(
                    when {
                        verifyLabel.startsWith("✓") -> Color.parseColor("#4ADE80")
                        verifyClickable -> Color.parseColor("#FF8A66")
                        else -> Color.parseColor("#A9A9B4")
                    }
                )
                setPadding(pd(11f), pd(8f), pd(11f), pd(8f))
                background = GradientDrawable().apply {
                    shape = GradientDrawable.RECTANGLE
                    cornerRadius = pd(12f).toFloat()
                    setColor(Color.parseColor(if (verifyClickable) "#2E2A2C" else "#24242B"))
                    if (verifyClickable) setStroke(pd(1f), Color.parseColor("#FF4D2E"))
                }
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = pd(9f) }
                if (verifyClickable) {
                    isClickable = true
                    setOnClickListener { onVerify?.invoke() }
                }
            }
            card.addView(verifyView)
        }

        val screenW = metricsWidth()
        val screenH = metricsHeight()
        // The card hugs its content: short answers get a narrow card.
        val maxW = minOf(dp(300f), (screenW - dp(28f)).coerceAtLeast(dp(200f)))
        val minW = minOf(dp(if (letterText.isNotBlank()) 150f else 176f), maxW)
        val desiredW = (answerTextView.paint.measureText(letterText.ifBlank { answer }) + pd(38f)).toInt()
        val verifyW = if (verifyLabel.isNotBlank()) {
            val paint = android.graphics.Paint().apply {
                textSize = android.util.TypedValue.applyDimension(
                    android.util.TypedValue.COMPLEX_UNIT_SP, 13f, resources.displayMetrics
                )
                typeface = fontSemi
            }
            (paint.measureText(verifyLabel) + pd(62f)).toInt()
        } else {
            0
        }
        val widthPx = maxOf(desiredW, verifyW).coerceIn(minW, maxW)

        val params = WindowManager.LayoutParams(
            widthPx,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            // Automatic placement (no saved/manual spot): prefer the top of
            // the screen so the card stays off the bottom navigation/action
            // buttons, and avoid covering the question text and the
            // highlighted answers.
            run {
                val measuredH = try {
                    card.measure(
                        android.view.View.MeasureSpec.makeMeasureSpec(
                            widthPx, android.view.View.MeasureSpec.EXACTLY
                        ),
                        android.view.View.MeasureSpec.makeMeasureSpec(
                            0, android.view.View.MeasureSpec.UNSPECIFIED
                        )
                    )
                    card.measuredHeight
                } catch (_: Exception) {
                    dp(160f)
                }
                val statusBarId = resources.getIdentifier("status_bar_height", "dimen", "android")
                val statusBarH = if (statusBarId > 0) {
                    resources.getDimensionPixelSize(statusBarId)
                } else {
                    dp(24f)
                }
                val topInset = (statusBarH + dp(4f)).coerceAtLeast(0)
                val pad = pd(6f)
                val boxRects = buildList {
                    questionBox?.let { b ->
                        add(
                            android.graphics.RectF(
                                b.x * screenW / 1000f - pad,
                                b.y * screenH / 1000f - pad,
                                (b.x + b.w) * screenW / 1000f + pad,
                                (b.y + b.h) * screenH / 1000f + pad
                            )
                        )
                    }
                    boxes.forEach { b ->
                        add(
                            android.graphics.RectF(
                                b.x * screenW / 1000f - pad,
                                b.y * screenH / 1000f - pad,
                                (b.x + b.w) * screenW / 1000f + pad,
                                (b.y + b.h) * screenH / 1000f + pad
                            )
                        )
                    }
                }
                fun overlapAt(px: Int, py: Int): Float {
                    var total = 0f
                    for (br in boxRects) {
                        val ix = maxOf(
                            0f,
                            minOf(px + widthPx.toFloat(), br.right) - maxOf(px.toFloat(), br.left)
                        )
                        val iy = maxOf(
                            0f,
                            minOf(py + measuredH.toFloat(), br.bottom) - maxOf(py.toFloat(), br.top)
                        )
                        total += ix * iy
                    }
                    return total
                }
                val centerX = ((screenW - widthPx) / 2).coerceAtLeast(0)
                val xCandidates = listOf(
                    centerX,
                    dp(10f),
                    (screenW - widthPx - dp(10f)).coerceAtLeast(0)
                )
                // Search only the upper part of the screen; never drop back
                // to the bottom where test navigation buttons usually sit.
                val maxBottom = (screenH - measuredH - dp(96f)).coerceAtLeast(topInset)
                val searchMaxY = minOf(
                    maxBottom,
                    maxOf(topInset, (screenH * 0.5f).toInt())
                )
                val yCandidates = sortedSetOf(topInset, searchMaxY)
                val step = dp(8f).coerceAtLeast(1)
                var yy = topInset
                while (yy <= searchMaxY) {
                    yCandidates.add(yy)
                    yy += step
                }
                for (br in boxRects) {
                    listOf(
                        br.bottom + pd(6f),
                        br.top - measuredH - pd(6f)
                    ).forEach { raw ->
                        yCandidates.add(raw.toInt().coerceIn(topInset, searchMaxY))
                    }
                }
                var bestX = xCandidates[0]
                var bestY = topInset
                var bestOverlap = Float.MAX_VALUE
                for (yPos in yCandidates) {
                    for (xPos in xCandidates) {
                        val ov = overlapAt(xPos, yPos)
                        if (ov < bestOverlap - 0.5f) {
                            bestOverlap = ov
                            bestX = xPos
                            bestY = yPos
                        }
                    }
                    if (bestOverlap <= 0.5f) break
                }
                gravity = Gravity.TOP or Gravity.LEFT
                x = bestX
                y = bestY
            }
        }

        // Dragging by the handle/header; the chosen spot is remembered.
        val dragListener = View.OnTouchListener { _, event ->
            val isDown = event.actionMasked == MotionEvent.ACTION_DOWN
            val isMove = event.actionMasked == MotionEvent.ACTION_MOVE
            val isUp = event.actionMasked == MotionEvent.ACTION_UP ||
                event.actionMasked == MotionEvent.ACTION_CANCEL
            if (!isDown && !isMove && !isUp) {
                false
            } else {
                if (isDown) {
                    dragDownX = event.rawX
                    dragDownY = event.rawY
                    val loc = IntArray(2)
                    card.getLocationOnScreen(loc)
                    dragStartX = loc[0]
                    dragStartY = loc[1]
                    dragMoved = false
                }
                if (isMove) {
                    val dx = event.rawX - dragDownX
                    val dy = event.rawY - dragDownY
                    if (!dragMoved && (kotlin.math.abs(dx) > dp(7f) || kotlin.math.abs(dy) > dp(7f))) {
                        dragMoved = true
                        params.gravity = Gravity.TOP or Gravity.LEFT
                    }
                    if (dragMoved) {
                        val cardH = if (card.height > 0) card.height else dp(160f)
                        params.x = (dragStartX + dx).toInt()
                            .coerceIn(0, (screenW - card.width).coerceAtLeast(0))
                        params.y = (dragStartY + dy).toInt()
                            .coerceIn(0, (screenH - cardH).coerceAtLeast(0))
                        try {
                            windowManager.updateViewLayout(card, params)
                        } catch (_: Exception) {
                        }
                    }
                }
                // Dragging moves the card only for this showing;
                // the next answer is placed automatically again.
                true
            }
        }
        handleBox.setOnTouchListener(dragListener)
        header.setOnTouchListener(dragListener)

        answerView = card
        try {
            windowManager.addView(card, params)
        } catch (_: Exception) {
            answerView = null
            return
        }

        answerJob?.cancel()
        answerJob = scope.launch {
            delay(autoDismissMs)
            removeAnswerCard()
        }
    }

    private fun removeAnswerCard() {
        answerJob?.cancel()
        answerJob = null
        answerView?.let {
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {
            }
        }
        answerView = null
    }

    // ---------- misc ----------

    private fun vibrate(ms: Long) {
        try {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val manager = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                manager.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            vibrator?.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
        } catch (_: Exception) {
        }
    }
}
