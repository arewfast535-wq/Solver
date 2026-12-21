package com.testhelper.app

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Shared visual language: calm, editorial surfaces with one disciplined accent
 * per theme, hairline borders, restrained elevation and no decorative purple
 * gradients. Every palette is a complete light/dark scheme (surface, text,
 * accent, semantic tones) so controls, dialogs and custom cards stay coherent.
 */
internal data class AppPalette(
    val id: String,
    val label: String,
    val isDark: Boolean,
    val ambientAlpha: Float,
    val bg: Color,
    val bgTop: Color,
    val card: Color,
    val cardAlt: Color,
    val soft: Color,
    val softStrong: Color,
    val stroke: Color,
    val strokeStrong: Color,
    val ink: Color,
    val body: Color,
    val muted: Color,
    val faint: Color,
    val accent: Color,
    val accentFill: Color,
    val onAccent: Color,
    val accentDeep: Color,
    val accentSoft: Color,
    val accentSoft2: Color,
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color
)

internal val LightPalette = AppPalette(
    id = "light", label = "Світла", isDark = false, ambientAlpha = 0.06f,
    bg = Color(0xFFF5F4F0), bgTop = Color(0xFFEEEFEA),
    card = Color(0xFFFFFFFF), cardAlt = Color(0xFFFAF9F6),
    soft = Color(0xFFEFEDE7), softStrong = Color(0xFFE4E1D9),
    stroke = Color(0xFFE7E4DC), strokeStrong = Color(0xFFD5D1C6),
    ink = Color(0xFF1B1D1B), body = Color(0xFF3F4540),
    muted = Color(0xFF545C56), faint = Color(0xFF606861),
    accent = Color(0xFF176B5B), accentFill = Color(0xFF176B5B),
    onAccent = Color(0xFFFFFFFF), accentDeep = Color(0xFF0F4E42),
    accentSoft = Color(0xFFE6F1EE), accentSoft2 = Color(0xFFD3E8E2),
    success = Color(0xFF1C7550), successSoft = Color(0xFFE1F1E8),
    warning = Color(0xFF8A5E14), warningSoft = Color(0xFFF7EEDC),
    danger = Color(0xFFB0433D), dangerSoft = Color(0xFFF8E6E4)
)

internal val GraphitePalette = AppPalette(
    id = "graphite", label = "Графіт", isDark = false, ambientAlpha = 0.06f,
    bg = Color(0xFFECEDEF), bgTop = Color(0xFFE4E7EB),
    card = Color(0xFFFFFFFF), cardAlt = Color(0xFFF8F9FA),
    soft = Color(0xFFE9EBEE), softStrong = Color(0xFFDDE0E4),
    stroke = Color(0xFFDEE1E5), strokeStrong = Color(0xFFC6CBD1),
    ink = Color(0xFF161A1E), body = Color(0xFF3B434A),
    muted = Color(0xFF4F5962), faint = Color(0xFF5B656E),
    accent = Color(0xFF2C5F80), accentFill = Color(0xFF2C5F80),
    onAccent = Color(0xFFFFFFFF), accentDeep = Color(0xFF1E4560),
    accentSoft = Color(0xFFE4EDF4), accentSoft2 = Color(0xFFD1E1ED),
    success = Color(0xFF1F7457), successSoft = Color(0xFFE1F0EA),
    warning = Color(0xFF855E17), warningSoft = Color(0xFFF6EEDC),
    danger = Color(0xFFAE443F), dangerSoft = Color(0xFFF8E6E4)
)

internal val PaperPalette = AppPalette(
    id = "paper", label = "Папір", isDark = false, ambientAlpha = 0.05f,
    bg = Color(0xFFF5EDDD), bgTop = Color(0xFFEFE4CF),
    card = Color(0xFFFCF6E9), cardAlt = Color(0xFFF8F1E2),
    soft = Color(0xFFEDE3D0), softStrong = Color(0xFFE4D8C2),
    stroke = Color(0xFFE1D6C1), strokeStrong = Color(0xFFCBBCA0),
    ink = Color(0xFF2A2218), body = Color(0xFF4F4538),
    muted = Color(0xFF655744), faint = Color(0xFF6F614E),
    accent = Color(0xFF7D3E48), accentFill = Color(0xFF7D3E48),
    onAccent = Color(0xFFFFF9F2), accentDeep = Color(0xFF5D2B34),
    accentSoft = Color(0xFFF1E2E0), accentSoft2 = Color(0xFFE7D0CE),
    success = Color(0xFF476E4B), successSoft = Color(0xFFE4EBD9),
    warning = Color(0xFF7F5B1C), warningSoft = Color(0xFFF1E6CE),
    danger = Color(0xFF9C3B34), dangerSoft = Color(0xFFF3DDD8)
)

internal val DarkPalette = AppPalette(
    id = "dark", label = "Темна", isDark = true, ambientAlpha = 0.07f,
    bg = Color(0xFF111416), bgTop = Color(0xFF171C20),
    card = Color(0xFF191D21), cardAlt = Color(0xFF14171A),
    soft = Color(0xFF21262B), softStrong = Color(0xFF2B3238),
    stroke = Color(0xFF262C31), strokeStrong = Color(0xFF3A424A),
    ink = Color(0xFFF0F2F1), body = Color(0xFFC6CBC7),
    muted = Color(0xFFA3ACA6), faint = Color(0xFF8A948D),
    accent = Color(0xFF7AC5B2), accentFill = Color(0xFF7AC5B2),
    onAccent = Color(0xFF0A1B17), accentDeep = Color(0xFFA9DDD0),
    accentSoft = Color(0xFF173029), accentSoft2 = Color(0xFF1F3E35),
    success = Color(0xFF6DCE9A), successSoft = Color(0xFF152B20),
    warning = Color(0xFFD9B366), warningSoft = Color(0xFF2B2416),
    danger = Color(0xFFE38D85), dangerSoft = Color(0xFF301B1A)
)

internal val AmoledPalette = AppPalette(
    id = "amoled", label = "AMOLED", isDark = true, ambientAlpha = 0f,
    bg = Color(0xFF000000), bgTop = Color(0xFF000000),
    card = Color(0xFF0B0C0D), cardAlt = Color(0xFF070808),
    soft = Color(0xFF131516), softStrong = Color(0xFF1C1F21),
    stroke = Color(0xFF1E2123), strokeStrong = Color(0xFF2D3236),
    ink = Color(0xFFF3F4F3), body = Color(0xFFC4C9C5),
    muted = Color(0xFF9CA59F), faint = Color(0xFF858F88),
    accent = Color(0xFF6FD4BE), accentFill = Color(0xFF6FD4BE),
    onAccent = Color(0xFF051612), accentDeep = Color(0xFFA5E6D8),
    accentSoft = Color(0xFF0D251F), accentSoft2 = Color(0xFF14332B),
    success = Color(0xFF65D098), successSoft = Color(0xFF0E2419),
    warning = Color(0xFFD8B268), warningSoft = Color(0xFF251D11),
    danger = Color(0xFFE58E86), dangerSoft = Color(0xFF2B1615)
)

internal val LocalPalette = compositionLocalOf { LightPalette }

/** Resolves a stored theme mode ("system", "light", "paper", "graphite", "dark", "amoled"). */
internal fun resolveTheme(mode: String, systemDark: Boolean): Pair<AppPalette, Boolean> = when (mode) {
    "paper" -> PaperPalette to false
    "graphite" -> GraphitePalette to false
    "dark" -> DarkPalette to true
    "amoled" -> AmoledPalette to true
    "light" -> LightPalette to false
    else -> if (systemDark) DarkPalette to true else LightPalette to false
}

internal data class ThemeOption(
    val id: String,
    val label: String,
    val previewBg: Color,
    val previewCard: Color,
    val previewAccent: Color,
    val splitPreview: Boolean = false
)

internal val themeOptions = listOf(
    ThemeOption("system", "Системна", LightPalette.bg, DarkPalette.card, LightPalette.accent, splitPreview = true),
    ThemeOption("light", "Світла", LightPalette.bg, LightPalette.card, LightPalette.accent),
    ThemeOption("paper", "Папір", PaperPalette.bg, PaperPalette.card, PaperPalette.accent),
    ThemeOption("graphite", "Графіт", GraphitePalette.bg, GraphitePalette.card, GraphitePalette.accent),
    ThemeOption("dark", "Темна", DarkPalette.bg, DarkPalette.card, DarkPalette.accent),
    ThemeOption("amoled", "AMOLED", AmoledPalette.bg, AmoledPalette.card, AmoledPalette.accent)
)

internal val Inter = FontFamily(
    Font(R.font.inter_regular, FontWeight.Normal),
    Font(R.font.inter_medium, FontWeight.Medium),
    Font(R.font.inter_semibold, FontWeight.SemiBold),
    Font(R.font.inter_bold, FontWeight.Bold),
    Font(R.font.inter_extrabold, FontWeight.ExtraBold)
)

internal fun interTypography() = Typography(
    bodyLarge = TextStyle(fontFamily = Inter, fontSize = 15.sp),
    bodyMedium = TextStyle(fontFamily = Inter, fontSize = 14.sp),
    bodySmall = TextStyle(fontFamily = Inter, fontSize = 13.sp),
    titleLarge = TextStyle(fontFamily = Inter, fontSize = 20.sp, fontWeight = FontWeight.Bold),
    titleMedium = TextStyle(fontFamily = Inter, fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
    titleSmall = TextStyle(fontFamily = Inter, fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
    labelLarge = TextStyle(fontFamily = Inter, fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontFamily = Inter, fontSize = 12.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontFamily = Inter, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
)

internal fun appColorScheme(p: AppPalette, dark: Boolean) = if (dark) {
    darkColorScheme(
        primary = p.accentFill,
        onPrimary = p.onAccent,
        primaryContainer = p.accentSoft,
        onPrimaryContainer = p.accentDeep,
        secondary = p.accent,
        onSecondary = p.onAccent,
        background = p.bg,
        onBackground = p.ink,
        surface = p.card,
        onSurface = p.ink,
        surfaceVariant = p.soft,
        onSurfaceVariant = p.body,
        outline = p.strokeStrong,
        outlineVariant = p.stroke,
        error = p.danger,
        onError = Color.White
    )
} else {
    lightColorScheme(
        primary = p.accentFill,
        onPrimary = p.onAccent,
        primaryContainer = p.accentSoft,
        onPrimaryContainer = p.accentDeep,
        secondary = p.accent,
        onSecondary = p.onAccent,
        background = p.bg,
        onBackground = p.ink,
        surface = p.card,
        onSurface = p.ink,
        surfaceVariant = p.soft,
        onSurfaceVariant = p.body,
        outline = p.strokeStrong,
        outlineVariant = p.stroke,
        error = p.danger,
        onError = Color.White
    )
}

internal val LogoBoxColor = Color(0xFF17171B)

@Composable
internal fun AppBackground() {
    val p = LocalPalette.current
    val background = if (p.bgTop == p.bg) {
        SolidColor(p.bg)
    } else {
        Brush.verticalGradient(listOf(p.bgTop, p.bg, p.bg), startY = 0f, endY = 1000f)
    }
    Box(Modifier.fillMaxSize().background(background)) {
        if (p.ambientAlpha > 0f) {
            Box(
                Modifier
                    .size(340.dp)
                    .align(Alignment.TopEnd)
                    .offset(x = 150.dp, y = (-170).dp)
                    .background(
                        Brush.radialGradient(
                            listOf(p.accent.copy(alpha = p.ambientAlpha), Color.Transparent)
                        ),
                        CircleShape
                    )
            )
            Box(
                Modifier
                    .size(260.dp)
                    .align(Alignment.TopStart)
                    .offset(x = (-150).dp, y = 420.dp)
                    .background(
                        Brush.radialGradient(
                            listOf(p.accent.copy(alpha = p.ambientAlpha * 0.55f), Color.Transparent)
                        ),
                        CircleShape
                    )
            )
        }
    }
}

@Composable
internal fun rememberPressScale(interaction: MutableInteractionSource, enabled: Boolean): Float {
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.975f else 1f,
        animationSpec = spring(dampingRatio = 0.72f, stiffness = 800f),
        label = "pressScale"
    )
    return scale
}

@Composable
internal fun LogoBox(size: Int) {
    // In-app logo follows the previously chosen launcher variant; new users
    // always get the default dark logo.
    val logoRes = when (SettingsStore.appIcon) {
        1 -> R.drawable.app_logo_coral
        2 -> R.drawable.app_logo_blue
        3 -> R.drawable.app_logo_green
        4 -> R.drawable.app_logo_violet
        5 -> R.drawable.app_logo_white
        else -> R.drawable.app_logo_dark
    }
    val p = LocalPalette.current
    val shape = RoundedCornerShape((size * 0.28f).dp)
    Box(
        Modifier
            .size(size.dp)
            .shadow(
                8.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.14f),
                spotColor = Color.Black.copy(alpha = 0.20f)
            )
            .clip(shape)
            .background(LogoBoxColor)
            .border(1.dp, p.strokeStrong.copy(alpha = 0.7f), shape)
    ) {
        Image(
            painter = painterResource(logoRes),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize()
        )
    }
}

@Composable
internal fun ScreenColumn(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize()) {
        AppBackground()
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .statusBarsPadding()
                .padding(horizontal = 20.dp, vertical = 18.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            content()
        }
    }
}

@Composable
internal fun AppCard(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    padding: Dp = 18.dp,
    spacing: Dp = 12.dp,
    content: @Composable ColumnScope.() -> Unit
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(22.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, onClick != null)
    val softShadow = if (p.isDark) 0.dp else 6.dp
    val base = modifier
        .fillMaxWidth()
        .graphicsLayer {
            scaleX = scale
            scaleY = scale
        }
        .shadow(
            elevation = softShadow,
            shape = shape,
            ambientColor = Color(0xFF14181A).copy(alpha = 0.05f),
            spotColor = Color(0xFF14181A).copy(alpha = 0.09f)
        )
        .clip(shape)
        .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
        .border(1.dp, p.stroke, shape)
    val clickable = if (onClick != null) {
        base.clickable(
            interactionSource = interaction,
            indication = LocalIndication.current,
            role = Role.Button,
            onClick = onClick
        )
    } else base
    Column(
        modifier = clickable.padding(padding),
        verticalArrangement = Arrangement.spacedBy(spacing),
        content = content
    )
}

@Composable
internal fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(14.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, enabled)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(50.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(
                elevation = if (enabled && !p.isDark) 5.dp else 0.dp,
                shape = shape,
                ambientColor = p.accentFill.copy(alpha = 0.16f),
                spotColor = p.accentFill.copy(alpha = 0.24f)
            )
            .clip(shape)
            .background(if (enabled) SolidColor(p.accentFill) else SolidColor(p.softStrong))
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick
            )
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) {
                Icon(
                    icon,
                    contentDescription = null,
                    tint = if (enabled) p.onAccent else p.faint,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
            }
            Text(
                text,
                fontSize = 14.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (enabled) p.onAccent else p.faint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
internal fun SecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(14.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, enabled)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(50.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
            .border(1.dp, if (enabled) p.strokeStrong else p.stroke, shape)
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick
            )
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) {
                Icon(
                    icon,
                    contentDescription = null,
                    tint = if (enabled) p.ink else p.faint,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(8.dp))
            }
            Text(
                text,
                fontSize = 14.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (enabled) p.ink else p.faint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
internal fun appTextFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = LocalPalette.current.accent,
    unfocusedBorderColor = LocalPalette.current.strokeStrong,
    disabledBorderColor = LocalPalette.current.stroke,
    focusedContainerColor = LocalPalette.current.soft,
    unfocusedContainerColor = LocalPalette.current.soft,
    disabledContainerColor = LocalPalette.current.soft,
    focusedTextColor = LocalPalette.current.ink,
    unfocusedTextColor = LocalPalette.current.ink,
    disabledTextColor = LocalPalette.current.muted,
    focusedLabelColor = LocalPalette.current.accent,
    unfocusedLabelColor = LocalPalette.current.muted,
    disabledLabelColor = LocalPalette.current.faint,
    cursorColor = LocalPalette.current.accent
)

@Composable
internal fun AppTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    singleLine: Boolean = true,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else 5,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    enabled: Boolean = true
) {
    val p = LocalPalette.current
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth(),
        enabled = enabled,
        label = { Text(label, fontSize = 13.sp) },
        placeholder = placeholder?.let { ph -> { Text(ph, fontSize = 12.5.sp, color = p.faint) } },
        singleLine = singleLine,
        minLines = if (singleLine) 1 else minLines,
        maxLines = maxLines,
        visualTransformation = visualTransformation,
        keyboardOptions = keyboardOptions,
        colors = appTextFieldColors(),
        shape = RoundedCornerShape(14.dp)
    )
}

@Composable
internal fun ChoiceChip(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(12.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, true)
    val bg by animateColorAsState(
        targetValue = if (selected) p.accentSoft2 else p.soft,
        animationSpec = tween(180),
        label = "chipBg"
    )
    val border by animateColorAsState(
        targetValue = if (selected) p.accent else p.stroke,
        animationSpec = tween(180),
        label = "chipBorder"
    )
    val textColor by animateColorAsState(
        targetValue = if (selected) p.accentDeep else p.body,
        animationSpec = tween(180),
        label = "chipText"
    )
    Box(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .background(bg)
            .border(1.dp, border, shape)
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                role = Role.Button,
                onClick = onClick
            )
            .padding(horizontal = 12.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            label,
            fontSize = 12.5.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = textColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
internal fun SelectableCard(
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    padding: Dp = 14.dp,
    content: @Composable ColumnScope.() -> Unit
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, true)
    val bg by animateColorAsState(
        targetValue = if (selected) p.accentSoft2 else p.soft,
        animationSpec = tween(200),
        label = "tileBg"
    )
    val border by animateColorAsState(
        targetValue = if (selected) p.accent else p.stroke,
        animationSpec = tween(200),
        label = "tileBorder"
    )
    Column(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .background(bg)
            .border(if (selected) 1.5.dp else 1.dp, border, shape)
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                role = Role.Button,
                onClick = onClick
            )
            .padding(padding),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        content = content
    )
}

@Composable
internal fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Text(
        text,
        modifier = modifier.padding(start = 4.dp, top = 2.dp),
        fontSize = 12.5.sp,
        fontWeight = FontWeight.SemiBold,
        color = p.muted
    )
}

@Composable
internal fun SectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    trailing: @Composable RowScope.() -> Unit = {}
) {
    val p = LocalPalette.current
    Row(
        modifier = modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink, modifier = Modifier.weight(1f))
        trailing()
    }
}

@Composable
internal fun BackButton(onClick: () -> Unit) {
    val p = LocalPalette.current
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, true)
    Box(
        modifier = Modifier
            .size(40.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(
                elevation = if (p.isDark) 0.dp else 4.dp,
                shape = CircleShape,
                ambientColor = Color(0xFF14181A).copy(alpha = 0.05f),
                spotColor = Color(0xFF14181A).copy(alpha = 0.08f)
            )
            .clip(CircleShape)
            .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
            .border(1.dp, p.stroke, CircleShape)
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                role = Role.Button,
                onClick = onClick
            ),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            Icons.AutoMirrored.Filled.ArrowBack,
            contentDescription = "Назад",
            tint = p.ink,
            modifier = Modifier.size(19.dp)
        )
    }
}

@Composable
internal fun ScreenHeader(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    trailing: @Composable RowScope.() -> Unit = {}
) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) {
            BackButton(onBack)
            Spacer(Modifier.width(12.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(title, fontSize = 26.sp, lineHeight = 31.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
            if (!subtitle.isNullOrBlank()) {
                Text(subtitle, fontSize = 13.sp, lineHeight = 18.sp, color = p.muted)
            }
        }
        trailing()
    }
}

@Composable
internal fun SettingToggle(
    title: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    subtitle: String? = null,
    enabled: Boolean = true
) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                title,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = if (enabled) p.ink else p.muted
            )
            if (!subtitle.isNullOrBlank()) {
                Text(subtitle, fontSize = 11.5.sp, lineHeight = 15.sp, color = p.muted)
            }
        }
        Spacer(Modifier.width(12.dp))
        Switch(
            checked = checked,
            enabled = enabled,
            onCheckedChange = onChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = p.onAccent,
                checkedTrackColor = p.accentFill,
                checkedBorderColor = p.accentFill,
                uncheckedThumbColor = p.faint,
                uncheckedTrackColor = p.softStrong,
                uncheckedBorderColor = p.strokeStrong
            )
        )
    }
}

@Composable
internal fun sliderColors() = SliderDefaults.colors(
    thumbColor = LocalPalette.current.accentFill,
    activeTrackColor = LocalPalette.current.accentFill,
    inactiveTrackColor = LocalPalette.current.softStrong
)

@Composable
internal fun SliderRow(title: String, value: String) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), fontSize = 14.sp, fontWeight = FontWeight.Medium, color = p.ink)
        Box(
            Modifier
                .clip(RoundedCornerShape(50))
                .background(p.accentSoft)
                .padding(horizontal = 10.dp, vertical = 4.dp)
        ) {
            Text(value, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = p.accentDeep)
        }
    }
}

@Composable
internal fun ExpandableCard(
    title: String,
    subtitle: String? = null,
    expanded: Boolean,
    onToggle: () -> Unit,
    content: @Composable ColumnScope.() -> Unit
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(22.dp)
    val rotation by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = spring(dampingRatio = 0.78f, stiffness = 550f),
        label = "expandArrow"
    )
    Column(
        Modifier
            .fillMaxWidth()
            .shadow(
                elevation = if (p.isDark) 0.dp else 6.dp,
                shape = shape,
                ambientColor = Color(0xFF14181A).copy(alpha = 0.05f),
                spotColor = Color(0xFF14181A).copy(alpha = 0.09f)
            )
            .clip(shape)
            .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
            .border(1.dp, p.stroke, shape)
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(onClick = onToggle)
                .padding(horizontal = 18.dp, vertical = 15.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                if (!subtitle.isNullOrBlank()) {
                    Text(subtitle, fontSize = 12.sp, lineHeight = 16.sp, color = p.muted)
                }
            }
            Spacer(Modifier.width(10.dp))
            Box(
                Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .background(p.soft),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Filled.KeyboardArrowDown,
                    contentDescription = if (expanded) "Згорнути" else "Розгорнути",
                    tint = p.muted,
                    modifier = Modifier.size(20.dp).rotate(rotation)
                )
            }
        }
        AnimatedVisibility(
            visible = expanded,
            enter = expandVertically(tween(230)) + fadeIn(tween(190)),
            exit = shrinkVertically(tween(190)) + fadeOut(tween(130))
        ) {
            Column(
                Modifier.padding(start = 18.dp, end = 18.dp, bottom = 18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                content = content
            )
        }
    }
}

/** Round check/status mark used in lists and onboarding checklists. */
@Composable
internal fun StatusMark(done: Boolean, size: Dp = 28.dp, warn: Boolean = false) {
    val p = LocalPalette.current
    val bg = when {
        done -> p.successSoft
        warn -> p.warningSoft
        else -> p.softStrong
    }
    val fg = when {
        done -> p.success
        warn -> p.warning
        else -> p.faint
    }
    Box(
        Modifier
            .size(size)
            .clip(CircleShape)
            .background(bg),
        contentAlignment = Alignment.Center
    ) {
        Text(
            if (done) "✓" else "•",
            fontSize = (size.value * 0.5f).coerceIn(12f, 22f).sp,
            fontWeight = FontWeight.Bold,
            color = fg
        )
    }
}

@Composable
internal fun LinkButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val p = LocalPalette.current
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 2.dp, vertical = 4.dp)
    ) {
        Text(text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.accent)
    }
}
