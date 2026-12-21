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
 * Neutral liquid-glass card material: achromatic translucent base, clean white
 * edge highlights, a subtle inner refraction band, a thin neutral outline and
 * corner specular arcs. No hue is baked into the surface, so it adapts to the
 * app/page showing through (white stays white/neutral, dark stays dark).
 */
internal data class GlassCardStyle(
    val top: Int,
    val bottom: Int,
    val cornerGlint: Int,
    val rimHighlight: Int,
    val rimMid: Int,
    val rimAccent: Int,
    val innerHighlight: Int,
    val refraction: Int,
    val outline: Int
)

/** Neutral text/star colours for glass cards, readable over both light and dark pages. */
internal data class GlassTextColors(
    val ink: Int,
    val body: Int,
    val muted: Int,
    val star: Int,
    val closeFill: Int,
    val closeStroke: Int
)

internal fun glassTextColorsFor(op: OverlayPalette): GlassTextColors = if (op.isDark) {
    GlassTextColors(
        ink = Color(0xFFFAFAFB).toArgb(),
        body = Color(0xFFE2E2E5).toArgb(),
        muted = Color(0xFFCCCCD1).toArgb(),
        star = Color(0xFFF4F4F6).toArgb(),
        closeFill = Color(0x26FFFFFF).toArgb(),
        closeStroke = Color(0x40FFFFFF).toArgb()
    )
} else {
    GlassTextColors(
        ink = Color(0xFF171719).toArgb(),
        body = Color(0xFF333338).toArgb(),
        muted = Color(0xFF505055).toArgb(),
        star = Color(0xFF222225).toArgb(),
        closeFill = Color(0x12000000).toArgb(),
        closeStroke = Color(0x1F000000).toArgb()
    )
}

internal fun glassCardStyleFor(op: OverlayPalette, isError: Boolean, verified: Boolean): GlassCardStyle {
    val white = Color(0xFFFFFFFF).toArgb()
    val semanticRim = when {
        isError -> op.danger
        verified -> op.success
        else -> 0
    }
    if (op.isDark) {
        val stealth = op.isStealth
        return GlassCardStyle(
            top = withAlphaArgb(Color(0xFF1F1F22).toArgb(), if (stealth) 0.82f else 0.78f),
            bottom = withAlphaArgb(Color(0xFF111113).toArgb(), if (stealth) 0.88f else 0.84f),
            cornerGlint = withAlphaArgb(white, if (stealth) 0.08f else 0.12f),
            rimHighlight = withAlphaArgb(white, if (stealth) 0.42f else 0.62f),
            rimMid = withAlphaArgb(white, if (stealth) 0.10f else 0.18f),
            rimAccent = if (semanticRim != 0) {
                withAlphaArgb(semanticRim, 0.72f)
            } else {
                withAlphaArgb(Color(0xFFD8D8DC).toArgb(), if (stealth) 0.24f else 0.34f)
            },
            innerHighlight = withAlphaArgb(white, if (stealth) 0.16f else 0.30f),
            refraction = withAlphaArgb(white, if (stealth) 0.10f else 0.20f),
            outline = withAlphaArgb(Color(0xFF000000).toArgb(), if (stealth) 0.50f else 0.58f)
        )
    }
    return GlassCardStyle(
        top = withAlphaArgb(Color(0xFFFCFCFD).toArgb(), 0.82f),
        bottom = withAlphaArgb(Color(0xFFE7E7EB).toArgb(), 0.88f),
        cornerGlint = withAlphaArgb(white, 0.55f),
        rimHighlight = withAlphaArgb(white, 0.98f),
        rimMid = withAlphaArgb(white, 0.45f),
        rimAccent = if (semanticRim != 0) {
            withAlphaArgb(semanticRim, 0.65f)
        } else {
            withAlphaArgb(Color(0xFFB4B4BC).toArgb(), 0.55f)
        },
        innerHighlight = withAlphaArgb(white, 0.80f),
        refraction = withAlphaArgb(white, 0.50f),
        outline = withAlphaArgb(Color(0xFF000000).toArgb(), 0.34f)
    )
}

/**
 * Neutral clear-glass bubble/pill palette. The surface is almost achromatic
 * and translucent, letting the actual page colour show through (white page →
 * neutral smoky glass, dark page → dark glass) with white marks/text that keep
 * >= 5:1 contrast even on a white page.
 */
internal fun bubbleGlassSchemeFor(palette: OverlayPalette): BubbleScheme {
    val white = Color(0xFFFFFFFF).toArgb()
    if (palette.isStealth) {
        return BubbleScheme(
            top = withAlphaArgb(Color(0xFF222225).toArgb(), 0.74f),
            bottom = withAlphaArgb(Color(0xFF0F0F11).toArgb(), 0.82f),
            mark = Color(0xFFE8E8EC).toArgb(),
            rim = withAlphaArgb(white, 0.50f),
            progress = Color(0xFFF0F0F2).toArgb(),
            answerTop = withAlphaArgb(Color(0xFF222225).toArgb(), 0.78f),
            answerBottom = withAlphaArgb(Color(0xFF0F0F11).toArgb(), 0.86f),
            answerText = withAlphaArgb(white, 0.96f),
            answerMark = Color(0xFFF0F0F2).toArgb()
        )
    }
    return BubbleScheme(
        top = withAlphaArgb(Color(0xFF2B2B2E).toArgb(), 0.62f),
        bottom = withAlphaArgb(Color(0xFF151517).toArgb(), 0.70f),
        mark = white,
        rim = withAlphaArgb(white, 0.72f),
        progress = white,
        answerTop = withAlphaArgb(Color(0xFF2B2B2E).toArgb(), 0.72f),
        answerBottom = withAlphaArgb(Color(0xFF151517).toArgb(), 0.80f),
        answerText = white,
        answerMark = white
    )
}

/**
 * Normal (non-glass) floating button: matches the Solver app logo — charcoal
 * gradient square/squircle with a crisp white four-point star. The answer pill
 * uses the same dark logo surface with white text so both states feel unified.
 */
internal fun bubbleLogoSchemeFor(palette: OverlayPalette): BubbleScheme {
    val scheme = BubbleScheme(
        top = Color(0xFF2B2B34).toArgb(),
        bottom = Color(0xFF0A0A0F).toArgb(),
        mark = Color(0xFFFFFFFF).toArgb(),
        rim = Color(0xFF3A3A46).toArgb(),
        progress = Color(0xFFFFFFFF).toArgb(),
        answerTop = Color(0xFF2B2B34).toArgb(),
        answerBottom = Color(0xFF0A0A0F).toArgb(),
        answerText = Color(0xFFFFFFFF).toArgb(),
        answerMark = Color(0xFFFFFFFF).toArgb()
    )
    if (!palette.isStealth) return scheme
    // Stealth answer pill stays dim and translucent on any theme.
    return scheme.copy(
        answerTop = Color(0xE61A1B28).toArgb(),
        answerBottom = Color(0xE6121320).toArgb(),
        answerText = Color(0xF2FFFFFF).toArgb(),
        answerMark = palette.accent
    )
}
