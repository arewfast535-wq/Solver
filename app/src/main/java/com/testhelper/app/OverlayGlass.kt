package com.testhelper.app

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable

/**
 * Lightweight View-side "liquid glass" surface for the floating answer card:
 * translucent rounded gradient base, soft top-left specular sheen, accent wash
 * in the lower-right corner, an inner highlight and a luminous gradient rim.
 *
 * It is drawn with plain Android Canvas gradients (no blur / RenderEffect), so
 * it is cheap, works on every supported Android version and looks identical
 * over any app underneath the overlay window.
 */
internal class GlassCardDrawable(
    private val cornerRadius: Float,
    private val rimWidth: Float,
    private val style: GlassCardStyle
) : Drawable() {

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val boundsF = RectF()
    private val shape = Path()

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.isEmpty) return
        boundsF.set(b.left.toFloat(), b.top.toFloat(), b.right.toFloat(), b.bottom.toFloat())
        shape.reset()
        shape.addRoundRect(boundsF, cornerRadius, cornerRadius, Path.Direction.CW)

        // Translucent glass base.
        fill.shader = LinearGradient(
            boundsF.left, boundsF.top, boundsF.left, boundsF.bottom,
            style.top, style.bottom, Shader.TileMode.CLAMP
        )
        canvas.drawRoundRect(boundsF, cornerRadius, cornerRadius, fill)

        val save = canvas.save()
        canvas.clipPath(shape)

        // Soft specular sheen from the top-left.
        fill.shader = RadialGradient(
            boundsF.left + boundsF.width() * 0.16f,
            boundsF.top,
            (boundsF.width() * 0.95f).coerceAtLeast(1f),
            intArrayOf(style.sheen, Color.TRANSPARENT),
            floatArrayOf(0f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawRect(boundsF, fill)

        // Accent wash in the lower-right corner.
        fill.shader = LinearGradient(
            boundsF.left + boundsF.width() * 0.38f,
            boundsF.top + boundsF.height() * 0.10f,
            boundsF.right,
            boundsF.bottom,
            intArrayOf(Color.TRANSPARENT, style.wash),
            floatArrayOf(0f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawRect(boundsF, fill)

        // Inner top highlight line.
        val innerInset = rimWidth * 1.6f
        if (boundsF.width() > innerInset * 2f && boundsF.height() > innerInset * 2f) {
            stroke.strokeWidth = (rimWidth * 0.7f).coerceAtLeast(1f)
            stroke.shader = LinearGradient(
                boundsF.left, boundsF.top + innerInset,
                boundsF.left, boundsF.top + boundsF.height() * 0.42f,
                intArrayOf(style.innerHighlight, Color.TRANSPARENT),
                floatArrayOf(0f, 1f),
                Shader.TileMode.CLAMP
            )
            val innerRadius = (cornerRadius - innerInset).coerceAtLeast(0f)
            canvas.drawRoundRect(
                boundsF.left + innerInset,
                boundsF.top + innerInset,
                boundsF.right - innerInset,
                boundsF.bottom - innerInset,
                innerRadius,
                innerRadius,
                stroke
            )
        }
        canvas.restoreToCount(save)

        // Luminous gradient rim.
        val half = rimWidth / 2f
        val rimRect = RectF(
            boundsF.left + half,
            boundsF.top + half,
            boundsF.right - half,
            boundsF.bottom - half
        )
        stroke.strokeWidth = rimWidth
        stroke.shader = LinearGradient(
            rimRect.left, rimRect.top, rimRect.right, rimRect.bottom,
            intArrayOf(style.rimHighlight, style.rimAccent, style.rimAccent),
            floatArrayOf(0f, 0.55f, 1f),
            Shader.TileMode.CLAMP
        )
        val r = (cornerRadius - half).coerceAtLeast(0f)
        canvas.drawRoundRect(rimRect, r, r, stroke)
    }

    override fun setAlpha(alpha: Int) {
        // The View/LinearLayout handles fade animations at the View level.
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        fill.colorFilter = colorFilter
        stroke.colorFilter = colorFilter
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    override fun getOutline(outline: Outline) {
        outline.setRoundRect(bounds, cornerRadius)
    }
}
