package com.testhelper.app

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.SystemClock
import android.view.View
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import androidx.core.content.res.ResourcesCompat
import kotlin.math.sin

/**
 * Floating assistant button rendered in the same restrained visual language
 * as the app: soft shadow, tonal disc/pill, crisp star mark, animated answer
 * pill, tactile press feedback and a quiet loading arc while busy.
 */
class BubbleView(context: Context) : View(context) {

    var busy: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            if (value) startSpin() else stopSpin()
            invalidate()
        }

    /** When set, the bubble becomes a pill showing this answer text. */
    var answerText: String? = null
        set(value) {
            field = value
            if (value != null) {
                pillText = value
                animatePill(1f)
            } else {
                animatePill(0f)
            }
            invalidate()
        }

    private var pillText: String? = null
    private var pillProgress: Float = 0f
    private var pillAnimator: ValueAnimator? = null

    private var baseAlpha: Float = 1f
    private var compact: Boolean = false
    private var appearing: Boolean = false
    private var dimmed: Boolean = false
    private var pressScale: Float = 1f
    private var pressAnimator: ValueAnimator? = null

    val isDimmed: Boolean
        get() = dimmed

    private var colors: BubbleScheme = BubbleScheme(
        top = Color.parseColor("#343B44"),
        bottom = Color.parseColor("#20252B"),
        mark = Color.parseColor("#F3F4F5"),
        rim = Color.parseColor("#33FFFFFF"),
        progress = Color.parseColor("#F3F4F5"),
        answerTop = Color.parseColor("#343B44"),
        answerBottom = Color.parseColor("#20252B"),
        answerText = Color.parseColor("#F3F4F5"),
        answerMark = Color.parseColor("#F3F4F5")
    )

    private var isGlass: Boolean = false
    private var glassLightScheme: Boolean = false
    private var glassStealth: Boolean = false

    internal fun applyStyle(palette: OverlayPalette, glass: Boolean = false) {
        isGlass = glass
        glassLightScheme = false
        glassStealth = glass && palette.isStealth
        colors = if (glass) {
            bubbleGlassSchemeFor(palette, 0)
        } else {
            bubbleLogoSchemeFor(palette)
        }
        invalidate()
    }

    /** Quick-dim target: barely visible, but still discoverable on screen. */
    private fun dimmedAlpha(): Float = (baseAlpha * 0.16f).coerceIn(0.08f, 0.16f)

    private fun restingAlpha(): Float = when {
        dimmed -> dimmedAlpha()
        compact -> baseAlpha * 0.60f
        else -> baseAlpha
    }

    /** Double-tap mode: fade almost invisible, keeping the current style. */
    fun setDimmed(value: Boolean) {
        if (dimmed == value) return
        dimmed = value
        appearing = false
        animate()
            .alpha(restingAlpha())
            .setDuration(260L)
            .setInterpolator(DecelerateInterpolator())
            .start()
    }

    fun applyBaseAlpha(value: Float) {
        baseAlpha = value.coerceIn(0.25f, 1f)
        if (!appearing) {
            alpha = restingAlpha()
        }
    }

    /**
     * Compact "working" look: the button scales down and fades a little.
     * Kept for compatibility; the busy state itself now uses the loading arc.
     */
    fun setCompactMode(value: Boolean) {
        if (compact == value) return
        compact = value
        animate().cancel()
        if (value) {
            animate()
                .scaleX(0.78f).scaleY(0.78f).alpha(restingAlpha())
                .setDuration(160).start()
        } else {
            animate()
                .scaleX(1f).scaleY(1f).alpha(restingAlpha())
                .setDuration(220).start()
        }
    }

    fun playAppear() {
        appearing = true
        alpha = 0f
        scaleX = 0.72f
        scaleY = 0.72f
        post {
            animate()
                .alpha(restingAlpha())
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(260L)
                .setInterpolator(DecelerateInterpolator())
                .withEndAction { appearing = false }
                .start()
        }
    }

    fun setPressedFeedback(pressed: Boolean) {
        val target = if (pressed) 0.92f else 1f
        if (pressAnimator?.isRunning != true && pressScale == target) return
        pressAnimator?.cancel()
        val anim = ValueAnimator.ofFloat(pressScale, target)
        anim.duration = if (pressed) 90L else 190L
        anim.interpolator = if (pressed) DecelerateInterpolator() else OvershootInterpolator(1.3f)
        anim.addUpdateListener {
            pressScale = it.animatedValue as Float
            invalidate()
        }
        anim.start()
        pressAnimator = anim
    }

    private fun animatePill(target: Float) {
        pillAnimator?.cancel()
        val start = pillProgress
        if (start == target) return
        val anim = ValueAnimator.ofFloat(start, target)
        anim.duration = if (target > start) 190L else 140L
        anim.interpolator = if (target > start) DecelerateInterpolator() else DecelerateInterpolator(1.4f)
        anim.addUpdateListener {
            pillProgress = it.animatedValue as Float
            invalidate()
        }
        anim.addListener(object : android.animation.AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: android.animation.Animator) {
                if (target <= 0f && answerText == null) {
                    pillText = null
                    pillProgress = 0f
                    invalidate()
                }
            }
        })
        anim.start()
        pillAnimator = anim
    }

    private val discPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = Color.BLACK
    }
    private val glossPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val progressPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val markPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val pillBadgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.LEFT
        typeface = ResourcesCompat.getFont(context, R.font.inter_semibold)
            ?: Typeface.create("sans-serif-medium", Typeface.BOLD)
    }

    private val starPath = Path().apply {
        moveTo(12f, 1f)
        cubicTo(13.4f, 6.8f, 17.2f, 10.6f, 23f, 12f)
        cubicTo(17.2f, 13.4f, 13.4f, 17.2f, 12f, 23f)
        cubicTo(10.6f, 17.2f, 6.8f, 13.4f, 1f, 12f)
        cubicTo(6.8f, 10.6f, 10.6f, 6.8f, 12f, 1f)
        close()
    }

    private fun drawStar(canvas: Canvas, cx: Float, cy: Float, size: Float, color: Int, alpha: Float) {
        if (alpha <= 0.002f || size <= 0f) return
        markPaint.color = color
        markPaint.alpha = (alpha.coerceIn(0f, 1f) * 255f).toInt()
        canvas.save()
        canvas.translate(cx - size / 2f, cy - size / 2f)
        canvas.scale(size / 24f, size / 24f)
        canvas.drawPath(starPath, markPaint)
        canvas.restore()
    }

    private val animTick = object : Runnable {
        override fun run() {
            invalidate()
            if (busy) postOnAnimation(this)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (busy) postOnAnimation(animTick)
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(animTick)
        pillAnimator?.cancel()
        pressAnimator?.cancel()
        animate().cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return
        val cx = w / 2f
        val cy = h / 2f
        val density = resources.displayMetrics.density
        val uptime = SystemClock.uptimeMillis()

        // Subtle press + busy breathing, kept inside the window bounds.
        val breathing = if (busy) 1f + 0.018f * sin(uptime / 220.0).toFloat() else 1f
        canvas.save()
        canvas.scale(pressScale * breathing, pressScale * breathing, cx, cy)

        val inset = 4f * density
        val rectW = w - inset * 2f
        val rectH = h - inset * 2f
        val showPill = pillText != null && pillProgress > 0.001f
        val answerOrAnimating = answerText != null || (pillText != null && pillProgress > 0.01f)
        val corner = if (answerOrAnimating) rectH / 2f else minOf(rectW, rectH) * 0.31f
        val outer = RectF(cx - rectW / 2f, cy - rectH / 2f, cx + rectW / 2f, cy + rectH / 2f)
        val shapePath = Path().apply { addRoundRect(outer, corner, corner, Path.Direction.CW) }

        // Soft layered shadow below the shape (slightly deeper while it morphs into a pill).
        val shadowBoost = 1f + 0.22f * pillProgress.coerceIn(0f, 1f)
        listOf(3.2f * density to 34, 5.5f * density to 22, 1.5f * density to 46).forEach { (off, a) ->
            shadowPaint.alpha = (a * shadowBoost).toInt().coerceAtMost(255)
            val sr = RectF(outer.left + density * 0.5f, outer.top + off, outer.right - density * 0.5f, outer.bottom + off)
            canvas.drawRoundRect(sr, corner, corner, shadowPaint)
        }

        // Tonal disc (or answer pill base when the pill is visible). In glass
        // mode the disc fades out while the translucent answer pill fades in,
        // so the pill never becomes an opaque colored block.
        val hasPillContent = answerText != null || pillText != null
        val discFill = if (isGlass && hasPillContent) {
            (1f - pillProgress).coerceIn(0f, 1f)
        } else {
            1f
        }
        if (discFill > 0.01f) {
            val discShader = LinearGradient(
                outer.left, outer.top, outer.right, outer.bottom,
                colors.top, colors.bottom, Shader.TileMode.CLAMP
            )
            discPaint.shader = discShader
            discPaint.alpha = (discFill * 255f).toInt()
            canvas.drawRoundRect(outer, corner, corner, discPaint)
        }

        // Highlight / liquid-glass sheen, clipped to the shape.
        canvas.save()
        canvas.clipPath(shapePath)
        if (isGlass) {
            // Keep the specular glint in the top-left corner so it never sits
            // behind the centered star or the answer text and lowers contrast.
            val minDim = minOf(rectW, rectH).coerceAtLeast(1f)
            val sheenAlpha = when {
                glassLightScheme -> 96
                glassStealth -> 105
                else -> 150
            }
            glossPaint.shader = RadialGradient(
                outer.left + minDim * 0.12f,
                outer.top + minDim * 0.12f,
                minDim * 0.48f,
                intArrayOf(Color.argb(sheenAlpha, 255, 255, 255), Color.TRANSPARENT),
                floatArrayOf(0f, 1f),
                Shader.TileMode.CLAMP
            )
            canvas.drawRect(outer.left, outer.top, outer.right, outer.bottom, glossPaint)
            if (glassLightScheme) {
                val pr = Color.red(colors.progress)
                val pg = Color.green(colors.progress)
                val pb = Color.blue(colors.progress)
                glossPaint.shader = LinearGradient(
                    outer.left + rectW * 0.35f, outer.top + rectH * 0.25f,
                    outer.right, outer.bottom,
                    intArrayOf(Color.TRANSPARENT, Color.argb(46, pr, pg, pb)),
                    floatArrayOf(0f, 1f),
                    Shader.TileMode.CLAMP
                )
                canvas.drawRect(outer.left, outer.top, outer.right, outer.bottom, glossPaint)
            }
        } else {
            glossPaint.shader = LinearGradient(
                outer.left, outer.top, outer.left, outer.top + rectH * 0.62f,
                Color.argb(26, 255, 255, 255), Color.TRANSPARENT, Shader.TileMode.CLAMP
            )
            canvas.drawRect(outer.left, outer.top, outer.right, outer.top + rectH * 0.62f, glossPaint)
        }
        val pressAmount = ((1f - pressScale) / 0.08f).coerceIn(0f, 1f)
        if (pressAmount > 0.01f) {
            glossPaint.shader = null
            glossPaint.color = Color.argb((pressAmount * 30f).toInt(), 255, 255, 255)
            canvas.drawRect(outer.left, outer.top, outer.right, outer.bottom, glossPaint)
        }
        canvas.restore()

        // Rim: a hairline for normal mode, a brighter liquid glass edge when on.
        borderPaint.color = colors.rim
        borderPaint.alpha = if (isGlass) Color.alpha(colors.rim) else 255
        borderPaint.strokeWidth = (if (isGlass) 1.25f else 1f) * density
        val rimInset = (if (isGlass) 1.05f else 0.8f) * density
        val rim = RectF(
            outer.left + rimInset, outer.top + rimInset,
            outer.right - rimInset, outer.bottom - rimInset
        )
        val rimCorner = (corner - rimInset).coerceAtLeast(2f)
        canvas.drawRoundRect(rim, rimCorner, rimCorner, borderPaint)

        // Loading state: quiet track + travelling arc around the rim while busy.
        if (busy) {
            progressPaint.color = colors.progress
            progressPaint.strokeWidth = 2.5f * density
            val contour = Path().apply { addRoundRect(rim, rimCorner, rimCorner, Path.Direction.CW) }
            progressPaint.alpha = 52
            canvas.drawPath(contour, progressPaint)
            progressPaint.alpha = 240
            val measure = PathMeasure(contour, true)
            val len = measure.length
            if (len > 0f) {
                val segLen = len * 0.27f
                val start = (uptime / 4.2f) % len
                val seg = Path()
                if (start + segLen <= len) {
                    measure.getSegment(start, start + segLen, seg, true)
                    canvas.drawPath(seg, progressPaint)
                } else {
                    measure.getSegment(start, len, seg, true)
                    canvas.drawPath(seg, progressPaint)
                    val second = Path()
                    measure.getSegment(0f, segLen - (len - start), second, true)
                    canvas.drawPath(second, progressPaint)
                }
            }
        }

        val txt = pillText
        if (showPill && txt != null) {
            val p = pillProgress.coerceIn(0f, 1f)
            // Pill surface fades in above the disc while the window expands.
            pillPaint.shader = LinearGradient(
                outer.left, outer.top, outer.right, outer.bottom,
                colors.answerTop, colors.answerBottom, Shader.TileMode.CLAMP
            )
            pillPaint.alpha = (p * 255f).toInt()
            canvas.drawRoundRect(outer, corner, corner, pillPaint)

            if (isGlass) {
                canvas.save()
                canvas.clipPath(shapePath)
                val pillMinDim = minOf(rectW, rectH).coerceAtLeast(1f)
                val pillSheen = when {
                    glassLightScheme -> 96
                    glassStealth -> 95
                    else -> 130
                }
                glossPaint.shader = RadialGradient(
                    outer.left + pillMinDim * 0.12f,
                    outer.top + pillMinDim * 0.12f,
                    pillMinDim * 0.48f,
                    intArrayOf(
                        Color.argb((pillSheen * p).toInt(), 255, 255, 255),
                        Color.TRANSPARENT
                    ),
                    floatArrayOf(0f, 1f),
                    Shader.TileMode.CLAMP
                )
                canvas.drawRect(outer.left, outer.top, outer.right, outer.bottom, glossPaint)
                if (glassLightScheme) {
                    val pr = Color.red(colors.progress)
                    val pg = Color.green(colors.progress)
                    val pb = Color.blue(colors.progress)
                    glossPaint.shader = LinearGradient(
                        outer.left + rectW * 0.35f, outer.top + rectH * 0.25f,
                        outer.right, outer.bottom,
                        intArrayOf(Color.TRANSPARENT, Color.argb((42 * p).toInt(), pr, pg, pb)),
                        floatArrayOf(0f, 1f),
                        Shader.TileMode.CLAMP
                    )
                    canvas.drawRect(outer.left, outer.top, outer.right, outer.bottom, glossPaint)
                }
                canvas.restore()

                // Bright glass rim on the pill.
                borderPaint.color = if (glassLightScheme) colors.progress else colors.answerMark
                borderPaint.alpha = (p * (if (glassLightScheme) 105 else 135)).toInt()
                borderPaint.strokeWidth = 1.2f * density
                canvas.drawRoundRect(rim, rimCorner, rimCorner, borderPaint)
            } else {
                // Faint rim on the pill for crispness.
                borderPaint.color = colors.answerMark
                borderPaint.alpha = (p * 46f).toInt()
                borderPaint.strokeWidth = 1f * density
                canvas.drawRoundRect(rim, rimCorner, rimCorner, borderPaint)
            }

            // Leading icon badge + left-aligned answer text gives the pill a clear hierarchy.
            val badgeR = minOf(rectH * 0.23f, 10.5f * density)
            val badgeCx = outer.left + 8f * density + badgeR
            pillBadgePaint.color = colors.answerText
            pillBadgePaint.alpha = (p * (if (isGlass) 0.24f else 0.18f) * 255f).toInt()
            canvas.drawCircle(badgeCx, cy, badgeR, pillBadgePaint)
            drawStar(canvas, badgeCx, cy, badgeR * 1.18f, colors.answerMark, p)

            val baseSize = 13.5f * resources.displayMetrics.scaledDensity
            textPaint.color = colors.answerText
            textPaint.alpha = (p * 255f).toInt()
            textPaint.textSize = baseSize
            val measured = textPaint.measureText(txt)
            val textLeft = badgeCx + badgeR + 7f * density
            val rightPad = 14f * density
            val avail = (outer.right - rightPad - textLeft).coerceAtLeast(1f)
            val fit = if (measured > avail && measured > 0f) (avail / measured).coerceAtLeast(0.62f) else 1f
            textPaint.textSize = baseSize * fit
            val textY = cy - (textPaint.descent() + textPaint.ascent()) / 2f
            canvas.drawText(txt, textLeft, textY, textPaint)
        }

        // Centered star mark (pulses gently while busy, fades under the pill).
        val starAlphaBase = if (answerOrAnimating) (1f - pillProgress).coerceIn(0f, 1f) else 1f
        if (starAlphaBase > 0.01f) {
            val pulse = if (busy) 1f + 0.07f * sin(uptime / 180.0).toFloat() else 1f
            val size = minOf(rectW, rectH) * 0.50f * pulse
            drawStar(canvas, cx, cy, size, colors.mark, starAlphaBase)
        }

        canvas.restore()
    }

    fun startSpin() {
        removeCallbacks(animTick)
        if (busy) postOnAnimation(animTick)
    }

    fun stopSpin() {
        removeCallbacks(animTick)
        invalidate()
    }
}
