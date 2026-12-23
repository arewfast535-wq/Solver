package com.testhelper.app

import android.animation.ValueAnimator
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.PorterDuff
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.AccelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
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
    private var bubbleResizeAnimator: ValueAnimator? = null

    private var answerView: View? = null
    private val exitingAnswerViews = mutableListOf<View>()
    private var answerJob: Job? = null
    private var answerBubbleJob: Job? = null
    @Volatile
    private var lastAnswerText: String = ""

    // Answer-card drag state
    private var dragDownX = 0f
    private var dragDownY = 0f
    private var dragStartX = 0
    private var dragStartY = 0
    private var dragMoved = false

    @Volatile
    private var busy = false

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
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val earlyResultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val earlyResultData: Intent? = if (Build.VERSION.SDK_INT >= 33) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA) as? Intent
        }
        val hasProjectionRequest = earlyResultData != null && earlyResultCode != 0
        if (!BuildConfig.VIDEO_SECTION && capturer == null && !hasProjectionRequest) {
            // Public builds have no filming mode, so a session without a live
            // MediaProjection consent (for example a sticky restart) has
            // nothing to capture. Stop instead of starting a specialUse FGS.
            stopSelf()
            return START_NOT_STICKY
        }
        startForegroundWithType(hasProjectionRequest)

        if (intent?.action == ACTION_UPDATE_BUBBLE) {
            ensureBubble()
            applyBubbleSize(effectiveBubbleSizeDp())
            bubbleView?.applyBaseAlpha(effectiveBubbleAlpha())
            applyBubbleStyle()
            return if (BuildConfig.VIDEO_SECTION) START_STICKY else START_NOT_STICKY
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
        return if (BuildConfig.VIDEO_SECTION) START_STICKY else START_NOT_STICKY
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // "Системна" theme can flip while the overlay is running.
        applyBubbleStyle()
        bubbleView?.applyBaseAlpha(effectiveBubbleAlpha())
    }

    override fun onDestroy() {
        fgType = 0
        isRunning = false
        SettingsStore.serviceRunning = false
        // Stop pending UI/analysis coroutines and delayed touch callbacks so a
        // destroyed service cannot touch removed overlay views.
        scope.cancel()
        mainHandler.removeCallbacksAndMessages(null)
        removeAnswerCard(animated = false)
        removeExitingAnswerViews()
        removeBubble()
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
            // (filming mode in video builds starts with no capture intent at
            // all). Filming therefore uses the specialUse type; a session that
            // already holds a projection keeps mediaProjection for its lifetime.
            val desiredType = when {
                fgType != 0 -> fgType
                BuildConfig.VIDEO_SECTION && !hasProjection && capturer == null &&
                    Build.VERSION.SDK_INT >= 34 ->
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

    private fun applyBubbleStyle() {
        val bv = bubbleView ?: return
        if (!SettingsStore.doubleTapHide && bv.isDimmed) bv.setDimmed(false)
        bv.applyStyle(resolveOverlayPalette(this), SettingsStore.glassEffect)
    }

    private fun ensureBubble() {
        if (bubbleView != null) return
        val metrics = capturer?.realMetrics() ?: screenMetrics()
        val size = dp(effectiveBubbleSizeDp().toFloat())

        val view = BubbleView(this)
        view.applyStyle(resolveOverlayPalette(this), SettingsStore.glassEffect)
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
        var lastTapUpTime = 0L
        var lastTapX = 0f
        var lastTapY = 0f
        var singleTapRunnable: Runnable? = null
        val doubleTapTimeout = ViewConfiguration.getDoubleTapTimeout().toLong()
        val doubleTapSlop = ViewConfiguration.get(this).scaledDoubleTapSlop
            .toFloat()
            .coerceAtLeast(dp(20f).toFloat())

        fun cancelPendingSingleTap() {
            singleTapRunnable?.let { mainHandler.removeCallbacks(it) }
            singleTapRunnable = null
        }

        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    startX = params.x
                    startY = params.y
                    moved = false
                    longPressFired = false
                    val now = SystemClock.uptimeMillis()
                    if (SettingsStore.doubleTapHide && singleTapRunnable != null &&
                        lastTapUpTime > 0L && now - lastTapUpTime <= doubleTapTimeout
                    ) {
                        // Possible second tap of a double tap; wait for UP.
                        cancelPendingSingleTap()
                    }
                    view.setPressedFeedback(true)
                    val r = Runnable {
                        if (!moved) {
                            longPressFired = true
                            cancelPendingSingleTap()
                            lastTapUpTime = 0L
                            view.setPressedFeedback(false)
                            if (SettingsStore.copyAnswerOnLongPress && lastAnswerText.isNotBlank()) {
                                copyLastAnswer(view)
                            } else {
                                openApp()
                            }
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
                        view.setPressedFeedback(false)
                        longPressRunnable?.let { mainHandler.removeCallbacks(it) }
                        cancelPendingSingleTap()
                        lastTapUpTime = 0L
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
                MotionEvent.ACTION_UP -> {
                    longPressRunnable?.let { mainHandler.removeCallbacks(it) }
                    view.setPressedFeedback(false)
                    if (!moved && !longPressFired) {
                        if (SettingsStore.doubleTapHide) {
                            val now = SystemClock.uptimeMillis()
                            val withinTime = lastTapUpTime > 0L && now - lastTapUpTime <= doubleTapTimeout
                            val withinSlop =
                                kotlin.math.abs(event.rawX - lastTapX) <= doubleTapSlop &&
                                    kotlin.math.abs(event.rawY - lastTapY) <= doubleTapSlop
                            if (withinTime && withinSlop) {
                                // Double tap: fade almost invisible / restore previous style.
                                lastTapUpTime = 0L
                                cancelPendingSingleTap()
                                view.setDimmed(!view.isDimmed)
                            } else {
                                lastTapUpTime = now
                                lastTapX = event.rawX
                                lastTapY = event.rawY
                                cancelPendingSingleTap()
                                val r = Runnable {
                                    singleTapRunnable = null
                                    lastTapUpTime = 0L
                                    if (bubbleView === view) {
                                        // Single tap (confirmed): re-run analysis.
                                        revertBubbleAnswer()
                                        analyzeCurrentScreen()
                                    }
                                }
                                singleTapRunnable = r
                                mainHandler.postDelayed(r, doubleTapTimeout)
                            }
                        } else {
                            lastTapUpTime = 0L
                            cancelPendingSingleTap()
                            revertBubbleAnswer()
                            analyzeCurrentScreen()
                        }
                    }
                    true
                }
                MotionEvent.ACTION_CANCEL -> {
                    longPressRunnable?.let { mainHandler.removeCallbacks(it) }
                    view.setPressedFeedback(false)
                    cancelPendingSingleTap()
                    lastTapUpTime = 0L
                    true
                }
                else -> false
            }
        }

        bubbleView = view
        bubbleParams = params
        try {
            windowManager.addView(view, params)
            view.playAppear()
        } catch (e: Exception) {
            bubbleView = null
            bubbleParams = null
        }
    }

    private fun applyBubbleSize(sizeDp: Int) {
        val bv = bubbleView ?: return
        val prm = bubbleParams ?: return
        if (bv.answerText != null) return // pill width is managed separately
        bubbleResizeAnimator?.cancel()
        bubbleResizeAnimator = null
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

    /** Smoothly morphs the bubble window between the round button and the answer pill. */
    private fun animateBubbleResize(targetW: Int, targetH: Int) {
        val bv = bubbleView ?: return
        val prm = bubbleParams ?: return
        bubbleResizeAnimator?.cancel()
        val startW = if (prm.width > 0) prm.width else targetW
        val startH = if (prm.height > 0) prm.height else targetH
        if (startW == targetW && startH == targetH) return
        val anim = ValueAnimator.ofFloat(0f, 1f)
        anim.duration = 210L
        anim.interpolator = DecelerateInterpolator()
        anim.addUpdateListener { va ->
            val f = va.animatedValue as Float
            val w = (startW + (targetW - startW) * f).toInt()
            val h = (startH + (targetH - startH) * f).toInt()
            prm.width = w
            prm.height = h
            prm.x = prm.x.coerceIn(0, (metricsWidth() - w).coerceAtLeast(0))
            prm.y = prm.y.coerceIn(0, (metricsHeight() - h).coerceAtLeast(0))
            try {
                windowManager.updateViewLayout(bv, prm)
            } catch (_: Exception) {
            }
        }
        anim.start()
        bubbleResizeAnimator = anim
    }

    private fun answerHoldMs(): Long {
        val sec = SettingsStore.answerHoldSec
        return if (sec <= 0) 0L else sec * 1000L
    }

    private fun showAnswerInBubble(text: String) {
        val bv = bubbleView ?: return
        removeAnswerCard(animated = true)
        bv.answerText = text
        val paint = android.graphics.Paint().apply {
            textSize = 13.5f * resources.displayMetrics.scaledDensity
            typeface = ResourcesCompat.getFont(this@AssistantService, R.font.inter_semibold)
                ?: android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.BOLD)
        }
        val targetW = (paint.measureText(text) + dp(56f))
            .toInt()
            .coerceIn(dp(112f), dp(260f))
        val targetH = dp(effectiveBubbleSizeDp().coerceAtLeast(44).toFloat())
        animateBubbleResize(targetW, targetH)
        answerBubbleJob?.cancel()
        answerBubbleJob = null
        val holdMs = answerHoldMs()
        if (holdMs > 0) {
            answerBubbleJob = scope.launch {
                delay(holdMs)
                revertBubbleAnswer()
            }
        }
    }

    private fun revertBubbleAnswer() {
        answerBubbleJob?.cancel()
        answerBubbleJob = null
        val bv = bubbleView ?: return
        if (bv.answerText != null) bv.answerText = null
        val sz = dp(effectiveBubbleSizeDp().toFloat())
        animateBubbleResize(sz, sz)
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
        bubbleResizeAnimator?.cancel()
        bubbleResizeAnimator = null
        bubbleView?.let {
            it.animate().cancel()
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {
            }
        }
        bubbleView = null
        bubbleParams = null
    }

    private fun copyLastAnswer(view: BubbleView) {
        val text = lastAnswerText.trim()
        if (text.isBlank()) return
        try {
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            clipboard?.setPrimaryClip(ClipData.newPlainText("Solver", text))
            if (SettingsStore.vibration && !SettingsStore.stealthMode) vibrate(22)
            view.playCopyFeedback()
            // Android 13+ already shows its own quiet clipboard confirmation.
            if (Build.VERSION.SDK_INT < 33) {
                Toast.makeText(this, "Скопійовано", Toast.LENGTH_SHORT).show()
            }
        } catch (_: Exception) {
        }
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
                        tokens = AiClient.lastTotalTokens,
                        promptTokens = AiClient.lastPromptTokens,
                        completionTokens = AiClient.lastCompletionTokens,
                        optionsCount = if (fb.options.isNotEmpty()) fb.options.size else fb.answers.size,
                        answerLetter = fb.answers.joinToString(", ") { it.letter }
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
                            answerLetter = letter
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
                removeAnswerCard(animated = false)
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

                // Fast first pass. Unsure answers, deterministic contradictions
                // and low-confidence replies get ONE independent second pass.
                // It re-solves from the image without seeing the first answer
                // (anchoring would make the model defend its earlier choice).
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
                // The model's own letter/text disagree, the answer contradicts
                // the question wording or its own solution: re-check even at
                // confidence 1.0.
                val inconsistent = result.answerIssue.isNotBlank()
                val alwaysSecondPass = mode == AssistMode.MAX && result.answers.isNotEmpty()
                val needsDeepCheck = !fromCache &&
                    (mode != AssistMode.FAST || inconsistent) &&
                    (alwaysSecondPass ||
                        result.confidence < escalateThreshold ||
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
                                searchContext = verificationContext(result),
                                previousJson = null,
                                includeImage = true
                            )
                        }
                        if (r2.answers.isNotEmpty()) {
                            // Prefer a clean independent result; if it still
                            // contradicts itself, keep the other consistent one.
                            val preferSecond = r2.answerIssue.isBlank() ||
                                result.answerIssue.isNotBlank() ||
                                result.answers.isEmpty()
                            if (preferSecond) result = mergeInputFlags(r2, result)
                        }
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
                                // Keep the previous answer when the search pass
                                // returns a self-contradictory result and the
                                // previous one was consistent.
                                val preferExa = r2.answerIssue.isBlank() ||
                                    result.answerIssue.isNotBlank()
                                if (preferExa) {
                                    result = mergeInputFlags(r2, result)
                                    exaVerified = true
                                }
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
                        tokens = AiClient.lastTotalTokens,
                        promptTokens = AiClient.lastPromptTokens,
                        completionTokens = AiClient.lastCompletionTokens,
                        optionsCount = if (result.options.isNotEmpty()) result.options.size else result.answers.size,
                        answerLetter = result.answers.joinToString(", ") { it.letter }
                    )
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

    /** Anti-anchoring instructions for the independent second pass. */
    private fun verificationContext(result: AnalysisResult): String {
        val issues = result.answerIssue.split(',')
            .map { it.trim() }
            .filter { it.isNotBlank() }
            .toSet()
        val parts = mutableListOf(
            "Independent verification pass: solve the question again from scratch from this screenshot. " +
                "Do not assume any earlier answer was correct — re-read the question and EVERY option exactly, " +
                "show your own calculation/rule check, and compare every option with the computed result.",
            "Check that the chosen visible label and the chosen option text refer to the same option, " +
                "and that the answer matches the question wording (one correct answer vs several correct answers)."
        )
        if ("letter_text_mismatch" in issues) {
            parts.add(
                "In an earlier attempt the letter and the answer text pointed at DIFFERENT options: " +
                    "verify the visible label of the chosen option and return its correct label and exact text."
            )
        }
        if ("text_no_option" in issues) {
            parts.add(
                "In an earlier attempt the answer text did not match any listed option exactly: " +
                    "copy the chosen option text exactly as shown."
            )
        }
        if ("single_answer_multiple" in issues) {
            parts.add("The question asks for exactly ONE correct answer: return only the single best option.")
        }
        if ("answers_count_mismatch" in issues || "multi_answer_missing" in issues) {
            parts.add(
                "Check the question wording for the required number of correct options. " +
                    "If the question uses plural wording (\"Які з ...\", \"Які твердження ...\", \"which of ... are ...\") " +
                    "and asks which options satisfy a condition, re-check EVERY option and return ALL correct options " +
                    "as separate answers entries, even if that is 2 or 3 options — do not choose only one 'main' or " +
                    "'most typical' option; otherwise return the exact requested number."
            )
        }
        if ("solution_letter_mismatch" in issues) {
            parts.add(
                "In an earlier attempt the solution concluded with a different option letter than the selected answer: " +
                    "make sure the final answer follows from the solution and carries the correct visible label."
            )
        }
        if ("solution_sign_mismatch" in issues) {
            parts.add(
                "In an earlier attempt the sign of the numeric answer disagreed with the calculation: " +
                    "recompute the signs carefully and verify that the chosen option matches the computed value."
            )
        }
        if (issues.isEmpty()) {
            parts.add("If two options look plausible, re-check the exact wording (NOT/EXCEPT/only/at least) and every calculation step.")
        }
        return parts.joinToString(" ")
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
            question = current.question.ifBlank { previous.question },
            questionBox = current.questionBox ?: previous.questionBox,
            answers = merged,
            options = current.options.ifEmpty { previous.options },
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

    // ---------- answer card overlay ----------

    private fun looksLikePairOrRow(text: String): Boolean {
        val t = text.trim()
        if (t.isEmpty()) return false
        if (Regex("\\s(?:—|–|→|->)\\s").containsMatchIn(t)) return true
        if (Regex("^\\s*\\d+\\s*[.)]\\s+\\S").containsMatchIn(t)) return true
        if (Regex("(?iu)(?:^|\\s)(?:правда|неправда|true|false)\\s*$").containsMatchIn(t)) return true
        return false
    }

    private fun showResultCard(
        result: AnalysisResult,
        verified: Boolean = false
    ) {
        val looksLikeRows = result.answers.size > 1 && result.answers.any {
            looksLikePairOrRow(it.text)
        }
        val answerText = if (result.answers.isEmpty()) {
            "Питання на екрані не знайдено"
        } else {
            result.answers.joinToString(if (looksLikeRows) "\n" else " • ") { it.text }
        }
        if (result.answers.isNotEmpty() && answerText.isNotBlank()) {
            lastAnswerText = answerText
        }
        val looksLikeTf = result.answers.isNotEmpty() && result.answers.all { a ->
            val t = a.text.trim().trim('✓', '✕', '✔', '✖', '•', '-', '—', '–', ' ').lowercase()
            t == "правда" || t == "неправда" || t == "так" || t == "ні" || t == "true" || t == "false"
        }
        // Short answers (including several correct options / matching pairs /
        // several typed blanks) can be shown right inside the bubble.
        if (SettingsStore.answerOutput == "button" &&
            result.answers.isNotEmpty() &&
            !looksLikeRows &&
            !looksLikeTf
        ) {
            val allHaveLetters = result.answers.all { it.letter.isNotBlank() }
            // Without visible labels (vseosvita-style radio rows) the letter is
            // only an option position, so keep the option text next to it.
            val orderOnly = allHaveLetters && !result.labelsVisible
            // Auto format: letter(s) when the test has visible labels, otherwise
            // letter + option text (radio rows), or plain text for typed answers.
            val pillText = if (allHaveLetters) {
                if (orderOnly) {
                    result.answers.joinToString(" • ") { "${it.letter} · ${it.text}" }
                } else {
                    result.answers.joinToString(", ") { it.letter }
                }
            } else {
                result.answers.joinToString(" • ") { it.text }
            }
            if (pillText.length <= 26 && !pillText.contains("\n")) {
                showAnswerInBubble(pillText)
                return
            }
        }
        removeAnswerCard(animated = false)
        val explanation = if (SettingsStore.showExplanation) result.explanation else ""
        // Pair/statement rows on an unlabeled page must be shown as full text
        // lines, not as big invented letters.
        val hasLetters = result.answers.isNotEmpty() &&
            result.answers.all { it.letter.isNotBlank() } &&
            !(looksLikeRows && !result.labelsVisible)
        // Auto format: the letter is primary; when the page has no visible
        // labels the letter is only a position, so option text is shown below.
        // Typed / open answers quietly fall back to the text answer.
        val letterText = if (hasLetters) {
            result.answers.joinToString(", ") { it.letter }
        } else {
            ""
        }
        val secondaryText = if (hasLetters && !result.labelsVisible) answerText else ""
        showCard(
            title = if (result.answers.isEmpty()) "Підказка" else "Правильна відповідь",
            answer = answerText,
            body = secondaryText,
            detail = explanation,
            autoDismissMs = answerHoldMs(),
            boxes = result.answers.mapNotNull { it.box },
            questionBox = result.questionBox,
            letterText = letterText,
            verifyLabel = if (verified) "✓ Перевірено з пошуком (Exa)" else ""
        )
    }

    private fun showErrorCard(message: String) {
        showCard(
            title = "Помічник",
            answer = message,
            body = "",
            autoDismissMs = answerHoldMs(),
            isError = true
        )
    }

    private fun showCard(
        title: String,
        answer: String,
        body: String,
        detail: String = "",
        autoDismissMs: Long,
        isError: Boolean = false,
        boxes: List<BoxNorm> = emptyList(),
        questionBox: BoxNorm? = null,
        letterText: String = "",
        verifyLabel: String = ""
    ) {
        removeAnswerCard(animated = false)

        val density = resources.displayMetrics.density
        fun pd(v: Float) = (v * density).toInt()
        val op = resolveOverlayPalette(this)
        val glass = SettingsStore.glassEffect
        val glassColors = if (glass) glassTextColorsFor(op) else null
        val inkColor = glassColors?.ink ?: op.ink
        val bodyColor = glassColors?.body ?: op.body
        val mutedColor = glassColors?.muted ?: op.muted
        val letterColor = if (glassColors != null) glassColors.ink else op.accentDeep
        val starColor = when {
            isError -> op.danger
            verifyLabel.isNotBlank() -> op.success
            glassColors != null -> glassColors.star
            else -> op.accent
        }

        val fontBold = ResourcesCompat.getFont(this, R.font.inter_bold)
        val fontSemi = ResourcesCompat.getFont(this, R.font.inter_semibold)
        val fontRegular = ResourcesCompat.getFont(this, R.font.inter_regular)
        val fontExtra = ResourcesCompat.getFont(this, R.font.inter_extrabold) ?: fontBold
        val m = AnswerCardMetrics.forSize(SettingsStore.answerCardSize)

        val hasLetter = letterText.isNotBlank()

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            // Taps on the card body do nothing (no copy and no click-through
            // to the test underneath); the close button and header still
            // receive their own touches.
            isClickable = true
            contentDescription = title
            setPadding(
                pd(m.horizontalPaddingDp),
                pd(m.topPaddingDp),
                pd(m.horizontalPaddingDp),
                pd(m.bottomPaddingDp)
            )
            val rimColor = when {
                isError -> op.danger
                verifyLabel.isNotBlank() -> op.success
                else -> withAlphaArgb(op.accent, 0.34f)
            }
            val rimWidthPx = pd(if (isError || verifyLabel.isNotBlank()) 1.25f else 1f)
            background = if (glass) {
                GlassCardDrawable(
                    cornerRadius = pd(m.cornerRadiusDp).toFloat(),
                    rimWidth = rimWidthPx.toFloat(),
                    style = glassCardStyleFor(op, isError, verifyLabel.isNotBlank())
                )
            } else {
                GradientDrawable().apply {
                    shape = GradientDrawable.RECTANGLE
                    cornerRadius = pd(m.cornerRadiusDp).toFloat()
                    gradientType = GradientDrawable.LINEAR_GRADIENT
                    orientation = GradientDrawable.Orientation.TOP_BOTTOM
                    colors = intArrayOf(op.cardTop, op.cardBottom)
                    setStroke(rimWidthPx, rimColor)
                }
            }
            elevation = pd(if (op.isDark) 4f else m.elevationDp).toFloat()
        }

        // Minimal top row: a tiny brand star at the edge and the close button.
        // No "Відповідь" caption and no nested frame — one clean rounded card.
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val brand = ImageView(this).apply {
            setImageResource(R.drawable.ic_star_white)
            setColorFilter(starColor, PorterDuff.Mode.SRC_IN)
            layoutParams = LinearLayout.LayoutParams(pd(m.brandSizeDp), pd(m.brandSizeDp))
        }
        val headerSpacer = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(0, 1, 1f)
        }
        val closeView = TextView(this).apply {
            text = "✕"
            textSize = m.closeSizeDp * 0.46f
            typeface = fontBold
            setTextColor(mutedColor)
            gravity = Gravity.CENTER
            includeFontPadding = false
            contentDescription = "Закрити"
            layoutParams = LinearLayout.LayoutParams(pd(m.closeSizeDp), pd(m.closeSizeDp))
            val closeShape = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(glassColors?.closeFill ?: op.soft)
                setStroke(pd(1f), glassColors?.closeStroke ?: op.stroke)
            }
            background = RippleDrawable(
                ColorStateList.valueOf(withAlphaArgb(op.accent, 0.22f)),
                closeShape,
                null
            )
            setOnClickListener { removeAnswerCard(animated = true) }
        }
        header.addView(brand)
        header.addView(headerSpacer)
        header.addView(closeView)
        card.addView(header)

        val answerTextView = TextView(this).apply {
            text = if (hasLetter) letterText else answer
            textSize = if (hasLetter) m.letterTextSp else m.answerTextSp
            typeface = if (hasLetter) fontExtra else fontBold
            setTextColor(if (hasLetter) letterColor else inkColor)
            setLineSpacing(0f, 1.12f)
            gravity = if (hasLetter) Gravity.CENTER else Gravity.START
            setPadding(0, pd(m.headerGapDp + 1f), 0, 0)
            maxLines = if (hasLetter) 3 else 10
            ellipsize = android.text.TextUtils.TruncateAt.END
            includeFontPadding = false
        }
        card.addView(answerTextView)

        if (body.isNotBlank()) {
            val bodyView = TextView(this).apply {
                text = body
                textSize = m.secondaryTextSp
                typeface = fontSemi
                setTextColor(bodyColor)
                setLineSpacing(0f, 1.2f)
                gravity = if (hasLetter) Gravity.CENTER_HORIZONTAL else Gravity.START
                setPadding(0, pd(m.headerGapDp + 2f), 0, 0)
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
                includeFontPadding = false
            }
            card.addView(bodyView)
        }

        if (detail.isNotBlank()) {
            val detailView = TextView(this).apply {
                text = detail
                textSize = m.detailTextSp
                typeface = fontRegular
                setTextColor(mutedColor)
                setLineSpacing(0f, 1.22f)
                setPadding(0, pd(m.headerGapDp + 2f), 0, 0)
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
                includeFontPadding = false
            }
            card.addView(detailView)
        }

        if (verifyLabel.isNotBlank()) {
            val verifyView = TextView(this).apply {
                text = verifyLabel
                textSize = m.verifyTextSp
                typeface = fontSemi
                gravity = Gravity.CENTER
                setTextColor(op.success)
                setPadding(
                    pd(m.horizontalPaddingDp * 0.6f),
                    pd(m.headerGapDp * 1.5f),
                    pd(m.horizontalPaddingDp * 0.6f),
                    pd(m.headerGapDp * 1.5f)
                )
                background = GradientDrawable().apply {
                    shape = GradientDrawable.RECTANGLE
                    cornerRadius = pd(m.cornerRadiusDp * 0.5f).toFloat()
                    setColor(if (glass) withAlphaArgb(op.successSoft, 0.78f) else op.successSoft)
                    setStroke(pd(1f), withAlphaArgb(op.success, if (glass) 0.48f else 0.34f))
                }
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = pd(m.headerGapDp * 1.6f) }
                includeFontPadding = false
            }
            card.addView(verifyView)
        }

        val screenW = metricsWidth()
        val screenH = metricsHeight()
        // The card hugs its content: short answers get a narrow card.
        val maxW = minOf(dp(m.maxWidthDp), (screenW - dp(28f)).coerceAtLeast(dp(200f)))
        val minW = minOf(
            dp(if (hasLetter) m.minLetterWidthDp else m.minTextWidthDp),
            maxW
        )
        val desiredW = (
            answerTextView.paint.measureText(if (hasLetter) letterText else answer) +
                pd(m.horizontalPaddingDp * 2f + 2f)
            ).toInt()
        val headerW = (
            pd(m.horizontalPaddingDp * 2f) +
                pd(m.brandSizeDp) + pd(12f) +
                pd(m.closeSizeDp)
            ).toInt()
        val verifyW = if (verifyLabel.isNotBlank()) {
            val paint = android.graphics.Paint().apply {
                textSize = android.util.TypedValue.applyDimension(
                    android.util.TypedValue.COMPLEX_UNIT_SP, m.verifyTextSp, resources.displayMetrics
                )
                typeface = fontSemi
            }
            (paint.measureText(verifyLabel) + pd(m.horizontalPaddingDp * 2f + 20f)).toInt()
        } else {
            0
        }
        val widthPx = maxOf(desiredW, verifyW, headerW).coerceIn(minW, maxW)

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

        // Dragging anywhere on the card (except the close button); the
        // chosen spot is remembered for this showing.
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
        card.setOnTouchListener(dragListener)

        answerView = card
        card.alpha = 0f
        card.scaleX = 0.94f
        card.scaleY = 0.94f
        card.translationY = pd(6f).toFloat()
        try {
            windowManager.addView(card, params)
        } catch (_: Exception) {
            answerView = null
            return
        }
        // Soft pop-in so the card does not just flash onto the test.
        card.animate()
            .alpha(1f)
            .scaleX(1f)
            .scaleY(1f)
            .translationY(0f)
            .setDuration(230L)
            .setInterpolator(DecelerateInterpolator())
            .start()

        answerJob?.cancel()
        answerJob = null
        if (autoDismissMs > 0) {
            answerJob = scope.launch {
                delay(autoDismissMs)
                removeAnswerCard(animated = true)
            }
        }
    }

    private fun removeAnswerCard(animated: Boolean = true) {
        answerJob?.cancel()
        answerJob = null
        val view = answerView ?: return
        answerView = null
        if (!animated) {
            view.animate().cancel()
            try {
                windowManager.removeView(view)
            } catch (_: Exception) {
            }
            return
        }
        exitingAnswerViews.add(view)
        view.animate().cancel()
        view.animate()
            .alpha(0f)
            .scaleX(0.97f)
            .scaleY(0.97f)
            .setDuration(140L)
            .setInterpolator(AccelerateInterpolator())
            .withEndAction {
                exitingAnswerViews.remove(view)
                try {
                    windowManager.removeView(view)
                } catch (_: Exception) {
                }
            }
            .start()
    }

    private fun removeExitingAnswerViews() {
        val views = exitingAnswerViews.toList()
        exitingAnswerViews.clear()
        views.forEach {
            it.animate().cancel()
            try {
                windowManager.removeView(it)
            } catch (_: Exception) {
            }
        }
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
