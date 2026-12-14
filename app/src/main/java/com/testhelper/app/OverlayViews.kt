package com.testhelper.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.os.SystemClock
import android.view.View
import androidx.core.content.ContextCompat
import kotlin.math.abs
import kotlin.math.sin

/**
 * The floating circular button. Draws a gradient-like disc, a bolt glyph,
 * and (while busy) a rotating progress arc around it.
 */
class BubbleView(context: Context) : View(context) {

    var busy: Boolean = false
        set(value) {
            field = value
            invalidate()
        }

    /** When set, the bubble becomes a pill showing this answer text. */
    var answerText: String? = null
        set(value) {
            field = value
            invalidate()
        }

    private var baseAlpha: Float = 1f
    private var compact: Boolean = false

    fun applyBaseAlpha(value: Float) {
        baseAlpha = value.coerceIn(0.25f, 1f)
        alpha = if (compact) baseAlpha * 0.55f else baseAlpha
    }

    /**
     * Compact "working" look used while a screenshot is being taken:
     * the button shrinks and fades a little instead of disappearing.
     */
    fun setCompactMode(value: Boolean) {
        if (compact == value) return
        compact = value
        animate().cancel()
        if (value) {
            animate()
                .scaleX(0.48f).scaleY(0.48f).alpha(baseAlpha * 0.55f)
                .setDuration(160).start()
        } else {
            animate()
                .scaleX(1f).scaleY(1f).alpha(baseAlpha)
                .setDuration(220).start()
        }
    }

    private val starIcon: Drawable? = ContextCompat.getDrawable(context, R.drawable.ic_star_white)
    private val starDarkIcon: Drawable? = ContextCompat.getDrawable(context, R.drawable.ic_star)

    private var scheme: Int = 0
    private var rimColorInt: Int = Color.parseColor("#FF4D2E")

    fun setColorScheme(index: Int) {
        val s = index.coerceIn(0, 4)
        scheme = s
        rimColorInt = Color.parseColor(
            listOf("#FF4D2E", "#93C5FD", "#6EE7B7", "#C4B5FD", "#17171B")[s]
        )
        refreshShader()
        invalidate()
    }

    private fun refreshShader() {
        if (width == 0 || height == 0) return
        val pairs = listOf(
            Color.parseColor("#34343F") to Color.parseColor("#131318"),
            Color.parseColor("#3B82F6") to Color.parseColor("#1D4ED8"),
            Color.parseColor("#10B981") to Color.parseColor("#065F46"),
            Color.parseColor("#8B5CF6") to Color.parseColor("#5B21B6"),
            Color.parseColor("#FFFFFF") to Color.parseColor("#D8D8DC")
        )
        val (c1, c2) = pairs[scheme]
        val radius = minOf(width, height) / 2f
        val cx = width / 2f
        val cy = height / 2f
        discPaint.shader = android.graphics.RadialGradient(
            cx - radius * 0.35f, cy - radius * 0.45f, radius * 1.9f,
            c1, c2,
            android.graphics.Shader.TileMode.CLAMP
        )
    }
    private val discPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        color = Color.parseColor("#FF4D2E")
    }
    private val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = 0x33000000
    }
    private val glossPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        color = 0x30FFFFFF
    }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textAlign = Paint.Align.CENTER
        typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.BOLD)
    }

    private val animTick = object : Runnable {
        override fun run() {
            invalidate()
            if (busy) postDelayed(this, 16)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (busy) post(animTick)
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(animTick)
        super.onDetachedFromWindow()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        refreshShader()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        val cx = w / 2f
        val cy = h / 2f
        val density = resources.displayMetrics.density
        val inset = if (busy) 8f else 4f
        val rectW = w - inset * 2f
        val rectH = h - inset * 2f
        val corner = if (answerText != null) {
            rectH / 2f
        } else {
            minOf(rectW, rectH) * 0.32f
        }
        val outer = RectF(cx - rectW / 2f, cy - rectH / 2f, cx + rectW / 2f, cy + rectH / 2f)

        // soft layered shadow below the shape
        val shadowA = shadowPaint.alpha
        listOf(9f to 26, 5f to 42, 2.5f to 64).forEach { (off, a) ->
            shadowPaint.alpha = a
            val shadowRect = RectF(outer.left, outer.top + off, outer.right, outer.bottom + off)
            canvas.drawRoundRect(shadowRect, corner, corner, shadowPaint)
        }
        shadowPaint.alpha = shadowA

        if (answerText != null && scheme != 4) {
            // Answer pill: signature coral gradient instead of the scheme disc.
            pillPaint.shader = android.graphics.LinearGradient(
                outer.left, outer.top, outer.right, outer.bottom,
                Color.parseColor("#FF5A2E"), Color.parseColor("#FF8A3D"),
                android.graphics.Shader.TileMode.CLAMP
            )
            canvas.drawRoundRect(outer, corner, corner, pillPaint)
        } else {
            canvas.drawRoundRect(outer, corner, corner, discPaint)
        }

        // gloss highlight clipped to the shape
        val clipPath = Path().apply { addRoundRect(outer, corner, corner, Path.Direction.CW) }
        canvas.save()
        canvas.clipPath(clipPath)
        val gloss = RectF(
            outer.left + rectW * 0.06f, outer.top + rectH * 0.02f,
            outer.left + rectW * 0.62f, outer.top + rectH * 0.45f
        )
        canvas.drawOval(gloss, glossPaint)
        canvas.restore()

        // coral rim inside the edge
        val rimInset = 1.6f * density
        val rim = RectF(
            outer.left + rimInset, outer.top + rimInset,
            outer.right - rimInset, outer.bottom - rimInset
        )
        val rimCorner = (corner - rimInset).coerceAtLeast(2f)
        ringPaint.alpha = 150
        ringPaint.color = rimColorInt
        ringPaint.strokeWidth = 1.5f * density
        canvas.drawRoundRect(rim, rimCorner, rimCorner, ringPaint)

        // Loading progress travels along the rounded-rect contour (the rim).
        if (busy) {
            ringPaint.alpha = 255
            ringPaint.strokeWidth = 3.2f * density
            val contour = Path().apply { addRoundRect(rim, rimCorner, rimCorner, Path.Direction.CW) }
            val measure = PathMeasure(contour, true)
            val len = measure.length
            if (len > 0f) {
                val segLen = len * 0.24f
                val start = (SystemClock.uptimeMillis() / 5f) % len
                val seg = Path()
                if (start + segLen <= len) {
                    measure.getSegment(start, start + segLen, seg, true)
                    canvas.drawPath(seg, ringPaint)
                } else {
                    val first = Path()
                    measure.getSegment(start, len, first, true)
                    canvas.drawPath(first, ringPaint)
                    val second = Path()
                    measure.getSegment(0f, segLen - (len - start), second, true)
                    canvas.drawPath(second, ringPaint)
                }
            }
            ringPaint.alpha = 120
        }

        val txt = answerText
        if (txt != null) {
            // Pill mode: small star at the left, answer text centered.
            val starSize = 15f * density
            (if (scheme == 4) starDarkIcon else starIcon)?.let { d ->
                d.setBounds(
                    (outer.left + 11f * density).toInt(),
                    (cy - starSize / 2f).toInt(),
                    (outer.left + 11f * density + starSize).toInt(),
                    (cy + starSize / 2f).toInt()
                )
                d.draw(canvas)
            }
            val baseSize = 13f * density
            textPaint.color = if (scheme == 4) Color.parseColor("#17171B") else Color.WHITE
            textPaint.textSize = baseSize
            val measured = textPaint.measureText(txt)
            val avail = rectW - 46f * density
            val scale = if (measured > avail && measured > 0f) {
                (avail / measured).coerceAtLeast(0.62f)
            } else {
                1f
            }
            textPaint.textSize = baseSize * scale
            val textY = cy - (textPaint.descent() + textPaint.ascent()) / 2f
            canvas.drawText(txt, cx + 9f * density, textY, textPaint)
        } else {
            // white star glyph (gently pulsing while busy)
            (if (scheme == 4) starDarkIcon else starIcon)?.let { d ->
                val pulse = if (busy) {
                    1f + 0.10f * kotlin.math.sin(SystemClock.uptimeMillis() / 180.0).toFloat()
                } else {
                    1f
                }
                val size = minOf(rectW, rectH) * 0.52f * pulse
                d.setBounds(
                    (cx - size / 2).toInt(),
                    (cy - size / 2).toInt(),
                    (cx + size / 2).toInt(),
                    (cy + size / 2).toInt()
                )
                d.draw(canvas)
            }
        }
    }

    fun startSpin() {
        removeCallbacks(animTick)
        post(animTick)
    }

    fun stopSpin() {
        removeCallbacks(animTick)
        invalidate()
    }
}
