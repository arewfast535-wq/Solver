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
 * Neutral liquid-glass surface for the floating answer card, inspired by the
 * clear/regular glass materials used by modern Android glass libraries:
 *  - achromatic translucent fill (lets the real backdrop show through);
 *  - thin dark outer hairline so the glass reads on a white page;
 *  - clean white edge highlight + small corner specular arcs (Fresnel rim);
 *  - subtle inner refraction band and a soft corner glint.
 * No colour tint, no heavy blur or RenderEffect, so it stays cheap and works on
 * every supported Android version.
 */
internal class GlassCardDrawable(
    private val cornerRadius: Float,
    private val rimWidth: Float,
    private val style: GlassCardStyle
) : Drawable() {

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val arc = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val boundsF = RectF()
    private val shape = Path()

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.isEmpty) return
        boundsF.set(b.left.toFloat(), b.top.toFloat(), b.right.toFloat(), b.bottom.toFloat())
        shape.reset()
        shape.addRoundRect(boundsF, cornerRadius, cornerRadius, Path.Direction.CW)

        // 1. Achromatic translucent base.
        fill.shader = LinearGradient(
            boundsF.left, boundsF.top, boundsF.left, boundsF.bottom,
            style.top, style.bottom, Shader.TileMode.CLAMP
        )
        canvas.drawRoundRect(boundsF, cornerRadius, cornerRadius, fill)

        val save = canvas.save()
        canvas.clipPath(shape)

        // 2. Soft top-left corner glint, confined to the corner band.
        val glintX = boundsF.left + cornerRadius * 0.12f
        val glintY = boundsF.top + cornerRadius * 0.12f
        fill.shader = RadialGradient(
            glintX, glintY,
            (cornerRadius * 1.8f).coerceAtLeast(1f),
            intArrayOf(style.cornerGlint, Color.TRANSPARENT),
            floatArrayOf(0f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawRect(boundsF, fill)

        // 3. Inner refraction band (simulated lens compression near the edge).
        val bandStroke = (rimWidth * 2.2f).coerceAtLeast(1.5f)
        val bandInset = rimWidth * 2.0f + bandStroke / 2f
        if (boundsF.width() > bandInset * 2f && boundsF.height() > bandInset * 2f) {
            stroke.strokeWidth = bandStroke
            stroke.shader = LinearGradient(
                boundsF.left, boundsF.top, boundsF.right, boundsF.bottom,
                intArrayOf(style.refraction, Color.TRANSPARENT, style.refraction),
                floatArrayOf(0f, 0.5f, 1f),
                Shader.TileMode.CLAMP
            )
            val r = (cornerRadius - bandInset).coerceAtLeast(0f)
            canvas.drawRoundRect(
                boundsF.left + bandInset,
                boundsF.top + bandInset,
                boundsF.right - bandInset,
                boundsF.bottom - bandInset,
                r, r, stroke
            )
        }

        // 4. Crisp inner top light band.
        val topInset = rimWidth * 1.15f
        if (boundsF.width() > topInset * 2f && boundsF.height() > topInset * 2f) {
            stroke.strokeWidth = (rimWidth * 0.8f).coerceAtLeast(1f)
            stroke.shader = LinearGradient(
                boundsF.left, boundsF.top + topInset,
                boundsF.left, boundsF.top + boundsF.height() * 0.45f,
                intArrayOf(style.innerHighlight, Color.TRANSPARENT),
                floatArrayOf(0f, 1f),
                Shader.TileMode.CLAMP
            )
            val r = (cornerRadius - topInset).coerceAtLeast(0f)
            canvas.drawRoundRect(
                boundsF.left + topInset,
                boundsF.top + topInset,
                boundsF.right - topInset,
                boundsF.bottom - topInset,
                r, r, stroke
            )
        }
        canvas.restoreToCount(save)

        // 5. Thin dark outer hairline — defines the glass edge on white pages.
        val outlineWidth = (rimWidth * 0.65f).coerceAtLeast(1f)
        val halfOutline = outlineWidth / 2f
        stroke.shader = null
        stroke.strokeWidth = outlineWidth
        stroke.color = style.outline
        val outlineRadius = (cornerRadius - halfOutline).coerceAtLeast(0f)
        canvas.drawRoundRect(
            boundsF.left + halfOutline,
            boundsF.top + halfOutline,
            boundsF.right - halfOutline,
            boundsF.bottom - halfOutline,
            outlineRadius, outlineRadius, stroke
        )

        // 6. Clean neutral rim highlight (white at the light corner → subtle grey).
        val rimStroke = (rimWidth * 1.1f).coerceAtLeast(1.5f)
        val rimInset = rimStroke / 2f + rimWidth * 0.15f
        if (boundsF.width() > rimInset * 2f && boundsF.height() > rimInset * 2f) {
            val rimRectL = boundsF.left + rimInset
            val rimRectT = boundsF.top + rimInset
            val rimRectR = boundsF.right - rimInset
            val rimRectB = boundsF.bottom - rimInset
            val rimRadius = (cornerRadius - rimInset).coerceAtLeast(0f)
            stroke.strokeWidth = rimStroke
            stroke.shader = LinearGradient(
                rimRectL, rimRectT, rimRectR, rimRectB,
                intArrayOf(style.rimHighlight, style.rimMid, style.rimAccent),
                floatArrayOf(0f, 0.55f, 1f),
                Shader.TileMode.CLAMP
            )
            canvas.drawRoundRect(rimRectL, rimRectT, rimRectR, rimRectB, rimRadius, rimRadius, stroke)

            // 7. Specular corner arcs (top-left bright, bottom-right quiet).
            val arcInset = rimInset + rimStroke * 0.15f
            val arcRadius = cornerRadius - arcInset
            if (arcRadius > 1f && boundsF.width() > arcInset * 2f + arcRadius * 2f &&
                boundsF.height() > arcInset * 2f + arcRadius * 2f
            ) {
                val arcWidth = (rimStroke * 0.95f).coerceAtLeast(1f)
                arc.strokeWidth = arcWidth
                arc.color = style.rimHighlight
                canvas.drawArc(
                    boundsF.left + arcInset,
                    boundsF.top + arcInset,
                    boundsF.left + arcInset + arcRadius * 2f,
                    boundsF.top + arcInset + arcRadius * 2f,
                    180f, 90f, false, arc
                )
                arc.color = style.rimMid
                canvas.drawArc(
                    boundsF.right - arcInset - arcRadius * 2f,
                    boundsF.bottom - arcInset - arcRadius * 2f,
                    boundsF.right - arcInset,
                    boundsF.bottom - arcInset,
                    0f, 90f, false, arc
                )
            }
        }
    }

    override fun setAlpha(alpha: Int) {
        // The View/LinearLayout handles fade animations at the View level.
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
        fill.colorFilter = colorFilter
        stroke.colorFilter = colorFilter
        arc.colorFilter = colorFilter
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    override fun getOutline(outline: Outline) {
        outline.setRoundRect(bounds, cornerRadius)
    }
}
