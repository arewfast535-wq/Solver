package com.testhelper.app

import android.content.Context
import android.content.res.Configuration
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import kotlin.math.roundToInt

/** Plain Android ARGB palette used by the WindowManager overlay views. */
internal data class OverlayPalette(
    val isDark: Boolean,
    val isStealth: Boolean,
    val cardTop: Int,
    val cardBottom: Int,
    val cardBorder: Int,
    val soft: Int,
    val softStrong: Int,
    val stroke: Int,
    val ink: Int,
    val body: Int,
    val muted: Int,
    val accent: Int,
    val accentFill: Int,
    val onAccent: Int,
    val accentDeep: Int,
    val accentSoft: Int,
    val accentSoft2: Int,
    val success: Int,
    val successSoft: Int,
    val warning: Int,
    val danger: Int
)

internal data class BubbleScheme(
    val top: Int,
    val bottom: Int,
    val mark: Int,
    val rim: Int,
    val progress: Int,
    val answerTop: Int,
    val answerBottom: Int,
    val answerText: Int,
    val answerMark: Int
)

internal fun darkenArgb(argb: Int, factor: Float): Int {
    val f = 1f - factor.coerceIn(0f, 0.9f)
    val a = (argb ushr 24) and 0xFF
    val r = (((argb shr 16) and 0xFF) * f).toInt().coerceIn(0, 255)
    val g = (((argb shr 8) and 0xFF) * f).toInt().coerceIn(0, 255)
    val b = ((argb and 0xFF) * f).toInt().coerceIn(0, 255)
    return (a shl 24) or (r shl 16) or (g shl 8) or b
}

internal fun withAlphaArgb(argb: Int, alpha: Float): Int {
    val a = (alpha.coerceIn(0f, 1f) * 255f).roundToInt()
    return (a shl 24) or (argb and 0x00FFFFFF)
}

internal fun resolveOverlayPalette(context: Context): OverlayPalette {
    val night = context.resources.configuration.uiMode and
        Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    if (SettingsStore.stealthMode) {
        return OverlayPalette(
            isDark = true,
            isStealth = true,
            cardTop = Color(0xE61A1B28).toArgb(),
            cardBottom = Color(0xE6121320).toArgb(),
            cardBorder = Color(0x59464A66).toArgb(),
            soft = Color(0x24FFFFFF).toArgb(),
            softStrong = Color(0x33FFFFFF).toArgb(),
            stroke = Color(0x33FFFFFF).toArgb(),
            ink = Color(0xF2FFFFFF).toArgb(),
            body = Color(0xD9FFFFFF).toArgb(),
            muted = Color(0xA6FFFFFF).toArgb(),
            accent = Color(0xFFA9B0FF).toArgb(),
            accentFill = Color(0xFF5A5FEA).toArgb(),
            onAccent = Color(0xFFFFFFFF).toArgb(),
            accentDeep = Color(0xFFD6DAFF).toArgb(),
            accentSoft = Color(0xFF242849).toArgb(),
            accentSoft2 = Color(0xFF2E3360).toArgb(),
            success = Color(0xFF6FD3A0).toArgb(),
            successSoft = Color(0xCC163022).toArgb(),
            warning = Color(0xFFD9B366).toArgb(),
            danger = Color(0xFFE58E86).toArgb()
        )
    }
    val (p, _) = resolveTheme(SettingsStore.themeMode, night)
    return OverlayPalette(
        isDark = p.isDark,
        isStealth = false,
        cardTop = p.card.toArgb(),
        cardBottom = p.cardAlt.toArgb(),
        cardBorder = p.strokeStrong.toArgb(),
        soft = p.soft.toArgb(),
        softStrong = p.softStrong.toArgb(),
        stroke = p.stroke.toArgb(),
        ink = p.ink.toArgb(),
        body = p.body.toArgb(),
        muted = p.muted.toArgb(),
        accent = p.accent.toArgb(),
        accentFill = p.accentFill.toArgb(),
        onAccent = p.onAccent.toArgb(),
        accentDeep = p.accentDeep.toArgb(),
        accentSoft = p.accentSoft.toArgb(),
        accentSoft2 = p.accentSoft2.toArgb(),
        success = p.success.toArgb(),
        successSoft = p.successSoft.toArgb(),
        warning = p.warning.toArgb(),
        danger = p.danger.toArgb()
    )
}

/**
 * Five bubble colour schemes, all built from the restrained violet/indigo
 * palette of the app. Index 0 follows the active app theme accent; 1..4 are
 * curated fixed tones.
 */
internal fun bubbleSchemeFor(palette: OverlayPalette, index: Int): BubbleScheme {
    val s = if (palette.isStealth) 3 else index.coerceIn(0, 4)
    val scheme = when (s) {
        1 -> BubbleScheme(
            top = Color(0xFF6257E8).toArgb(), bottom = Color(0xFF4638B8).toArgb(),
            mark = Color(0xFFFFFFFF).toArgb(), rim = Color(0x38FFFFFF).toArgb(),
            progress = Color(0xFFFFFFFF).toArgb(),
            answerTop = Color(0xFF6257E8).toArgb(), answerBottom = Color(0xFF4638B8).toArgb(),
            answerText = Color(0xFFFFFFFF).toArgb(), answerMark = Color(0xFFFFFFFF).toArgb()
        )
        2 -> BubbleScheme(
            top = Color(0xFF3F63D9).toArgb(), bottom = Color(0xFF2B48A8).toArgb(),
            mark = Color(0xFFFFFFFF).toArgb(), rim = Color(0x38FFFFFF).toArgb(),
            progress = Color(0xFFFFFFFF).toArgb(),
            answerTop = Color(0xFF3F63D9).toArgb(), answerBottom = Color(0xFF2B48A8).toArgb(),
            answerText = Color(0xFFFFFFFF).toArgb(), answerMark = Color(0xFFFFFFFF).toArgb()
        )
        3 -> BubbleScheme(
            top = Color(0xFF1C7A66).toArgb(), bottom = Color(0xFF0F4E42).toArgb(),
            mark = Color(0xFFFFFFFF).toArgb(), rim = Color(0x38FFFFFF).toArgb(),
            progress = Color(0xFFFFFFFF).toArgb(),
            answerTop = Color(0xFF1C7A66).toArgb(), answerBottom = Color(0xFF0F4E42).toArgb(),
            answerText = Color(0xFFFFFFFF).toArgb(), answerMark = Color(0xFFFFFFFF).toArgb()
        )
        4 -> BubbleScheme(
            top = Color(0xFFFFFFFF).toArgb(), bottom = Color(0xFFEEF0FF).toArgb(),
            mark = Color(0xFF121526).toArgb(), rim = Color(0x22000000).toArgb(),
            progress = palette.accentFill,
            answerTop = palette.accentFill, answerBottom = darkenArgb(palette.accentFill, 0.14f),
            answerText = palette.onAccent, answerMark = palette.onAccent
        )
        else -> BubbleScheme(
            top = palette.accentFill,
            bottom = darkenArgb(palette.accentFill, 0.16f),
            mark = palette.onAccent,
            rim = withAlphaArgb(palette.onAccent, 0.24f),
            progress = palette.onAccent,
            answerTop = palette.accentFill,
            answerBottom = darkenArgb(palette.accentFill, 0.14f),
            answerText = palette.onAccent,
            answerMark = palette.onAccent
        )
    }
    if (!palette.isStealth) return scheme
    // Stealth answer pill stays dim and translucent on any theme.
    return scheme.copy(
        answerTop = Color(0xE61A1B28).toArgb(),
        answerBottom = Color(0xE6121320).toArgb(),
        answerText = Color(0xF2FFFFFF).toArgb(),
        answerMark = palette.accent
    )
}
