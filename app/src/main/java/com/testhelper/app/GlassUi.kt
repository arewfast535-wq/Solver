package com.testhelper.app

import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Lightweight "liquid glass" look: translucent layered fills, a soft specular
 * sheen, an accent wash and a bright gradient rim drawn in the normal Compose
 * draw phase. No RenderEffect / RenderScript blur and no offscreen buffers, so
 * it works on API 26+ and costs the same as a few rounded-rect gradients.
 *
 * The whole effect can be switched off from Settings (LocalGlassEnabled=false),
 * in which case every component falls back to its plain solid surface.
 */
internal val LocalGlassEnabled = compositionLocalOf { false }

internal fun Modifier.liquidGlass(
    cornerRadius: Dp,
    p: AppPalette,
    selected: Boolean = false,
    drawBase: Boolean = true
): Modifier = drawWithCache {
    val w = size.width
    val h = size.height
    if (w <= 0f || h <= 0f) return@drawWithCache onDrawBehind { }
    val corner = CornerRadius(cornerRadius.toPx().coerceAtMost(size.minDimension / 2f))
    val dark = p.isDark

    val base = Brush.verticalGradient(
        colors = when {
            selected -> listOf(
                p.accentSoft2.copy(alpha = 0.94f),
                p.accentSoft.copy(alpha = 0.88f)
            )
            dark -> listOf(
                p.card.copy(alpha = 0.82f),
                p.accentSoft.copy(alpha = 0.62f)
            )
            else -> listOf(
                Color.White.copy(alpha = 0.80f),
                p.accentSoft.copy(alpha = 0.62f)
            )
        },
        startY = 0f,
        endY = h
    )
    val sheen = Brush.radialGradient(
        colors = listOf(
            Color.White.copy(alpha = if (dark) 0.16f else 0.62f),
            Color.Transparent
        ),
        center = Offset(w * 0.16f, 0f),
        radius = (w * 0.95f).coerceAtLeast(1f)
    )
    val wash = Brush.linearGradient(
        colors = listOf(
            Color.Transparent,
            p.accent2.copy(alpha = if (dark) 0.22f else 0.12f)
        ),
        start = Offset(w * 0.32f, h * 0.08f),
        end = Offset(w, h)
    )
    val rimWidth = (if (selected) 1.5f else 1.1f).dp.toPx()
    val rim = Brush.linearGradient(
        colors = listOf(
            Color.White.copy(alpha = if (dark) 0.34f else 0.96f),
            p.accent.copy(
                alpha = if (selected) {
                    if (dark) 0.84f else 0.74f
                } else {
                    if (dark) 0.34f else 0.24f
                }
            ),
            p.accent2.copy(alpha = if (dark) 0.28f else 0.18f)
        ),
        start = Offset.Zero,
        end = Offset(w, h)
    )
    val innerHighlight = Brush.verticalGradient(
        colors = listOf(
            Color.White.copy(alpha = if (dark) 0.12f else 0.52f),
            Color.Transparent
        ),
        startY = 0f,
        endY = (h * 0.38f).coerceAtLeast(1f)
    )
    val inset = 1.dp.toPx()

    onDrawBehind {
        if (drawBase) {
            drawRoundRect(brush = base, cornerRadius = corner)
        }
        drawRoundRect(brush = sheen, cornerRadius = corner)
        drawRoundRect(brush = wash, cornerRadius = corner)
        val halfRim = rimWidth / 2f
        drawRoundRect(
            brush = rim,
            topLeft = Offset(halfRim, halfRim),
            size = Size(w - rimWidth, h - rimWidth),
            cornerRadius = CornerRadius((corner.x - halfRim).coerceAtLeast(0f)),
            style = Stroke(width = rimWidth)
        )
        if (w > inset * 2f && h > inset * 2f) {
            drawRoundRect(
                brush = innerHighlight,
                topLeft = Offset(inset, inset),
                size = Size(w - inset * 2f, h - inset * 2f),
                cornerRadius = CornerRadius((corner.x - inset).coerceAtLeast(0f)),
                style = Stroke(width = 0.9.dp.toPx())
            )
        }
    }
}
