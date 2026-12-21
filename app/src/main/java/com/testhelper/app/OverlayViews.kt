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
    private var copyFeedback: Float = 0f
    private var copyAnimator: ValueAnimator? = null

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
    private var glassStealth: Boolean = false

    internal fun applyStyle(palette: OverlayPalette, glass: Boolean = false) {
        isGlass = glass
        glassStealth = glass && palette.isStealth
        colors = if (glass) {
            bubbleGlassSchemeFor(palette)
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

    /** Quiet confirmation after a long-press copy: soft ring flash + tiny pulse. */
    fun playCopyFeedback() {
        copyAnimator?.cancel()
        val anim = ValueAnimator.ofFloat(0f, 1f)
        anim.duration = 520L
        anim.interpolator = DecelerateInterpolator()
        anim.addUpdateListener {
            copyFeedback = it.animatedValue as Float
            invalidate()
        }
        anim.addListener(object : android.animation.AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: android.animation.Animator) {
                copyFeedback = 0f
                invalidate()
            }
        })
        anim.start()
        copyAnimator = anim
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
    private val outlinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val refractionPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val feedbackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
    }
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

    /**
     * Neutral glass interior: small corner glints + a subtle refraction band
     * just inside the edge. Drawn clipped to [shapePath] by the caller.
     */
    private fun drawGlassSheen(
        canvas: Canvas,
        outer: RectF,
        corner: Float,
        rectW: Float,
        rectH: Float,
        density: Float,
        alpha: Float
    ) {
        if (alpha <= 0.01f) return
        val minDim = minOf(rectW, rectH).coerceAtLeast(1f)
        val strength = (if (glassStealth) 0.62f else 1f) * alpha
        val glintAlpha = (165f * strength).toInt().coerceIn(0, 255)
        glossPaint.shader = RadialGradient(
            outer.left + minDim * 0.06f,
            outer.top + minDim * 0.06f,
            minDim * 0.30f,
            intArrayOf(Color.argb(glintAlpha, 255, 255, 255), Color.TRANSPARENT),
            floatArrayOf(0f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawRect(outer.left, outer.top, outer.right, outer.bottom, glossPaint)

        val bottomGlint = (55f * strength).toInt().coerceIn(0, 255)
        glossPaint.shader = RadialGradient(
            outer.right - minDim * 0.08f,
            outer.bottom - minDim * 0.08f,
            minDim * 0.34f,
            intArrayOf(Color.argb(bottomGlint, 255, 255, 255), Color.TRANSPARENT),
            floatArrayOf(0f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawRect(outer.left, outer.top, outer.right, outer.bottom, glossPaint)

        val bandWidth = (minDim * 0.050f).coerceIn(1.4f * density, 2.4f * density)
        val bandInset = 1.2f * density + bandWidth / 2f
        if (rectW > bandInset * 2f && rectH > bandInset * 2f) {
            val r = (corner - bandInset).coerceAtLeast(0f)
            refractionPaint.strokeWidth = bandWidth
            refractionPaint.shader = LinearGradient(
                outer.left, outer.top, outer.right, outer.bottom,
                intArrayOf(
                    Color.argb((150f * strength).toInt().coerceIn(0, 255), 255, 255, 255),
                    Color.TRANSPARENT,
                    Color.argb((75f * strength).toInt().coerceIn(0, 255), 255, 255, 255)
                ),
                floatArrayOf(0f, 0.5f, 1f),
                Shader.TileMode.CLAMP
            )
            canvas.drawRoundRect(
                outer.left + bandInset,
                outer.top + bandInset,
                outer.right - bandInset,
                outer.bottom - bandInset,
                r, r, refractionPaint
            )
        }
    }

    /** Clean neutral glass edge: dark hairline + bright rim + corner arcs. */
    private fun drawGlassEdge(
        canvas: Canvas,
        outer: RectF,
        corner: Float,
        density: Float,
        alpha: Float
    ) {
        if (alpha <= 0.01f) return
        val strength = (if (glassStealth) 0.62f else 1f) * alpha
        val outlineWidth = 0.8f * density
        outlinePaint.color = Color.argb((110f * strength).toInt().coerceIn(0, 255), 0, 0, 0)
        outlinePaint.strokeWidth = outlineWidth
        canvas.drawRoundRect(outer, corner, corner, outlinePaint)

        val rimStroke = 1.15f * density
        val rimInset = rimStroke / 2f + 0.25f * density
        val rimCorner = (corner - rimInset).coerceAtLeast(2f)
        val rl = outer.left + rimInset
        val rt = outer.top + rimInset
        val rr = outer.right - rimInset
        val rb = outer.bottom - rimInset
        borderPaint.strokeWidth = rimStroke
        borderPaint.alpha = 255
        borderPaint.shader = LinearGradient(
            rl, rt, rr, rb,
            intArrayOf(
                Color.argb((225f * strength).toInt().coerceIn(0, 255), 255, 255, 255),
                Color.argb((70f * strength).toInt().coerceIn(0, 255), 255, 255, 255),
                Color.argb((170f * strength).toInt().coerceIn(0, 255), 255, 255, 255)
            ),
            floatArrayOf(0f, 0.55f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawRoundRect(rl, rt, rr, rb, rimCorner, rimCorner, borderPaint)

        val arcInset = rimInset + rimStroke * 0.15f
        val arcRadius = corner - arcInset
        val rw = outer.width()
        val rh = outer.height()
        if (arcRadius > 1f && rw > arcInset * 2f + arcRadius * 2f &&
            rh > arcInset * 2f + arcRadius * 2f
        ) {
            arcPaint.strokeWidth = (rimStroke * 0.95f).coerceAtLeast(1f)
            arcPaint.color = Color.argb((235f * strength).toInt().coerceIn(0, 255), 255, 255, 255)
            canvas.drawArc(
                outer.left + arcInset,
                outer.top + arcInset,
                outer.left + arcInset + arcRadius * 2f,
                outer.top + arcInset + arcRadius * 2f,
                180f, 90f, false, arcPaint
            )
            arcPaint.color = Color.argb((110f * strength).toInt().coerceIn(0, 255), 255, 255, 255)
            canvas.drawArc(
                outer.right - arcInset - arcRadius * 2f,
                outer.bottom - arcInset - arcRadius * 2f,
                outer.right - arcInset,
                outer.bottom - arcInset,
                0f, 90f, false, arcPaint
            )
        }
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
        copyAnimator?.cancel()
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

        // Subtle press, busy breathing and copy-confirmation pulse.
        val breathing = if (busy) 1f + 0.018f * sin(uptime / 220.0).toFloat() else 1f
        val copyPulse = if (copyFeedback > 0.001f) {
            sin(copyFeedback * Math.PI).toFloat().coerceIn(0f, 1f)
        } else {
            0f
        }
        val scale = pressScale * breathing * (1f + 0.045f * copyPulse)
        canvas.save()
        canvas.scale(scale, scale, cx, cy)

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

        // Highlight / neutral liquid-glass interior, clipped to the shape.
        canvas.save()
        canvas.clipPath(shapePath)
        if (isGlass) {
            drawGlassSheen(canvas, outer, corner, rectW, rectH, density, discFill)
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

        // Rim: simple hairline for logo mode, neutral glass edge for glass mode.
        val rimInset = (if (isGlass) 1.0f else 0.8f) * density
        val rim = RectF(
            outer.left + rimInset, outer.top + rimInset,
            outer.right - rimInset, outer.bottom - rimInset
        )
        val rimCorner = (corner - rimInset).coerceAtLeast(2f)
        if (isGlass) {
            val discEdgeAlpha = if (hasPillContent) {
                (1f - pillProgress).coerceIn(0f, 1f)
            } else {
                1f
            }
            drawGlassEdge(canvas, outer, corner, density, discEdgeAlpha)
        } else {
            borderPaint.shader = null
            borderPaint.color = colors.rim
            borderPaint.alpha = 255
            borderPaint.strokeWidth = 1f * density
            canvas.drawRoundRect(rim, rimCorner, rimCorner, borderPaint)
        }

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
                drawGlassSheen(canvas, outer, corner, rectW, rectH, density, p)
                canvas.restore()
                drawGlassEdge(canvas, outer, corner, density, p)
            } else {
                // Faint rim on the pill for crispness.
                borderPaint.shader = null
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

        // Soft neutral ring flash for the long-press copy confirmation.
        if (copyPulse > 0.01f) {
            feedbackPaint.strokeWidth = 1.6f * density
            feedbackPaint.color = Color.argb((180f * copyPulse).toInt().coerceIn(0, 255), 255, 255, 255)
            canvas.drawRoundRect(outer, corner, corner, feedbackPaint)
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
