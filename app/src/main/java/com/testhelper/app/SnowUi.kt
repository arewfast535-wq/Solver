package com.testhelper.app

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import kotlin.math.sin

/**
 * Very light snowfall for the app background: a single Canvas drawing ~24
 * tiny pre-computed circles with one shared linear transition. No blur, no
 * extra layers and no per-frame allocations; when [LocalSnowEnabled] is off
 * the overlay is not composed at all, so it costs literally nothing.
 */
internal val LocalSnowEnabled = compositionLocalOf { false }

private data class SnowFlake(
    val x: Float,
    val start: Float,
    val radiusDp: Float,
    val alpha: Float,
    val sway: Float,
    val swayCycles: Int,
    val phase: Float
)

private val snowFlakes: List<SnowFlake> = run {
    var seed = 20261221L
    fun next(): Float {
        seed = (seed * 1664525L + 1013904223L) and 0xFFFFFFFFL
        return ((seed ushr 8).toFloat() / 16_777_216f).coerceIn(0f, 0.9999f)
    }
    List(24) { index ->
        SnowFlake(
            x = 0.04f + next() * 0.92f,
            start = next(),
            radiusDp = 0.9f + next() * 1.4f,
            alpha = 0.14f + next() * 0.20f,
            sway = 0.012f + next() * 0.022f,
            swayCycles = if (index % 2 == 0) 1 else 2,
            phase = next() * 6.2831853f
        )
    }
}

@Composable
internal fun SnowOverlay(modifier: Modifier = Modifier) {
    if (!LocalSnowEnabled.current) return
    val p = LocalPalette.current
    val transition = rememberInfiniteTransition(label = "snowFall")
    val fall by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 18_000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "snowProgress"
    )
    Canvas(modifier.fillMaxSize()) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@Canvas
        val t = fall
        val flakeColor = if (p.isDark) Color(0xFFE9EDFF) else Color(0xFF7E8BC8)
        val alphaScale = if (p.isDark) 1f else 0.85f
        for (f in snowFlakes) {
            val phase = (t + f.start) % 1f
            val y = (phase * 1.10f - 0.05f) * h
            val sway = sin((phase * 6.2831853f * f.swayCycles) + f.phase) * f.sway * w
            val x = f.x * w + sway
            val radius = f.radiusDp * density
            drawCircle(
                color = flakeColor.copy(alpha = f.alpha * alphaScale),
                radius = radius,
                center = Offset(x, y)
            )
        }
    }
}
