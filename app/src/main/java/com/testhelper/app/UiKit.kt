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
 * Shared visual language: cool lavender-tinted surfaces, the deep indigo/violet
 * accent, layered gradients, soft shadows, generous radii and tactile press
 * feedback. Both light and dark palettes are complete schemes so controls,
 * dialogs and custom cards stay coherent in either theme.
 */
internal data class AppPalette(
    val isDark: Boolean,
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
    val accent2: Color,
    val accentFill: Color,
    val accentDeep: Color,
    val onAccent: Color,
    val accentSoft: Color,
    val accentSoft2: Color,
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val heroStart: Color,
    val heroEnd: Color,
    val heroText: Color,
    val heroSub: Color,
    val heroActionStart: Color,
    val heroActionEnd: Color
)

internal val LightPalette = AppPalette(
    isDark = false,
    bg = Color(0xFFF4F5FB),
    bgTop = Color(0xFFEBEDFF),
    card = Color(0xFFFFFFFF),
    cardAlt = Color(0xFFF9FAFF),
    soft = Color(0xFFF1F3FB),
    softStrong = Color(0xFFE7EAF6),
    stroke = Color(0xFFE6E8F3),
    strokeStrong = Color(0xFFD7DBEC),
    ink = Color(0xFF121526),
    body = Color(0xFF3E4562),
    muted = Color(0xFF575F80),
    faint = Color(0xFF606A8B),
    accent = Color(0xFF5558E8),
    accent2 = Color(0xFF8B5CF6),
    accentFill = Color(0xFF5558E8),
    accentDeep = Color(0xFF393CC4),
    onAccent = Color(0xFFFFFFFF),
    accentSoft = Color(0xFFEEF0FF),
    accentSoft2 = Color(0xFFE2E5FF),
    success = Color(0xFF0B7A55),
    successSoft = Color(0xFFE2F7EE),
    warning = Color(0xFF8B5C10),
    warningSoft = Color(0xFFFCF3E2),
    danger = Color(0xFFBE3944),
    dangerSoft = Color(0xFFFDECEF),
    heroStart = Color(0xFFFFFFFF),
    heroEnd = Color(0xFFEEF0FF),
    heroText = Color(0xFF121526),
    heroSub = Color(0xFF575F80),
    heroActionStart = Color(0xFF5558E8),
    heroActionEnd = Color(0xFF7357E6)
)

internal val DarkPalette = AppPalette(
    isDark = true,
    bg = Color(0xFF090B12),
    bgTop = Color(0xFF12152B),
    card = Color(0xFF15192B),
    cardAlt = Color(0xFF111421),
    soft = Color(0xFF1C2137),
    softStrong = Color(0xFF262C48),
    stroke = Color(0xFF252B45),
    strokeStrong = Color(0xFF343B5D),
    ink = Color(0xFFF4F6FD),
    body = Color(0xFFC8CDE4),
    muted = Color(0xFF9CA4C8),
    faint = Color(0xFF838CB2),
    accent = Color(0xFFA4ABFF),
    accent2 = Color(0xFFC2A7FF),
    accentFill = Color(0xFF5A5FEA),
    accentDeep = Color(0xFFC7CCFF),
    onAccent = Color(0xFFFFFFFF),
    accentSoft = Color(0xFF1D2244),
    accentSoft2 = Color(0xFF262C5C),
    success = Color(0xFF4BD3A2),
    successSoft = Color(0xFF102C24),
    warning = Color(0xFFF0B45C),
    warningSoft = Color(0xFF2E2515),
    danger = Color(0xFFF28D95),
    dangerSoft = Color(0xFF341B22),
    heroStart = Color(0xFF15192B),
    heroEnd = Color(0xFF1D2244),
    heroText = Color(0xFFF4F6FD),
    heroSub = Color(0xFF9CA4C8),
    heroActionStart = Color(0xFF5A5FEA),
    heroActionEnd = Color(0xFF4E53D6)
)

internal val LocalPalette = compositionLocalOf { LightPalette }

/** Resolves "system", "light" or "dark" (legacy/removed custom modes fall back gracefully). */
internal fun resolveTheme(mode: String, systemDark: Boolean): Pair<AppPalette, Boolean> = when (mode) {
    "dark", "amoled" -> DarkPalette to true
    "light", "paper", "graphite" -> LightPalette to false
    else -> if (systemDark) DarkPalette to true else LightPalette to false
}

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
    val glass = LocalGlassEnabled.current
    Box(
        Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(listOf(p.bgTop, p.bg, p.bg), startY = 0f, endY = 1150f))
    ) {
        Box(
            Modifier
                .size(360.dp)
                .align(Alignment.TopEnd)
                .offset(x = 140.dp, y = (-170).dp)
                .background(
                    Brush.radialGradient(
                        listOf(
                            p.accent.copy(alpha = if (p.isDark) 0.22f else 0.16f),
                            Color.Transparent
                        )
                    ),
                    CircleShape
                )
        )
        Box(
            Modifier
                .size(300.dp)
                .align(Alignment.TopStart)
                .offset(x = (-170).dp, y = 360.dp)
                .background(
                    Brush.radialGradient(
                        listOf(
                            p.accent2.copy(alpha = if (p.isDark) 0.13f else 0.10f),
                            Color.Transparent
                        )
                    ),
                    CircleShape
                )
        )
        if (glass) {
            // Static aurora blobs behind translucent cards. No animation and
            // no blur pass: just a couple of radial gradients for depth.
            Box(
                Modifier
                    .size(320.dp)
                    .align(Alignment.TopStart)
                    .offset(x = (-150).dp, y = (-140).dp)
                    .background(
                        Brush.radialGradient(
                            listOf(
                                Color(0xFF7F8BFF).copy(alpha = if (p.isDark) 0.22f else 0.16f),
                                Color.Transparent
                            )
                        ),
                        CircleShape
                    )
            )
            Box(
                Modifier
                    .size(300.dp)
                    .align(Alignment.BottomEnd)
                    .offset(x = 110.dp, y = 70.dp)
                    .background(
                        Brush.radialGradient(
                            listOf(
                                Color(0xFFA47CFF).copy(alpha = if (p.isDark) 0.20f else 0.14f),
                                Color.Transparent
                            )
                        ),
                        CircleShape
                    )
            )
        }
        SnowOverlay(Modifier.fillMaxSize())
    }
}

@Composable
internal fun rememberPressScale(interaction: MutableInteractionSource, enabled: Boolean): Float {
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.965f else 1f,
        animationSpec = spring(dampingRatio = 0.62f, stiffness = 700f),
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
                10.dp,
                shape,
                ambientColor = Color.Black.copy(alpha = 0.16f),
                spotColor = Color.Black.copy(alpha = 0.24f)
            )
            .clip(shape)
            .background(LogoBoxColor)
            .border(1.dp, p.strokeStrong.copy(alpha = 0.8f), shape)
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
            verticalArrangement = Arrangement.spacedBy(18.dp)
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
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(24.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, onClick != null)
    val base = modifier
        .fillMaxWidth()
        .graphicsLayer {
            scaleX = scale
            scaleY = scale
        }
        .shadow(
            elevation = if (p.isDark) 0.dp else 12.dp,
            shape = shape,
            ambientColor = if (glass) p.accent.copy(alpha = 0.10f) else Color(0xFF1C2050).copy(alpha = 0.06f),
            spotColor = if (glass) p.accent.copy(alpha = 0.18f) else Color(0xFF1C2050).copy(alpha = 0.12f)
        )
        .clip(shape)
        .then(
            if (glass) {
                Modifier.liquidGlass(24.dp, p)
            } else {
                Modifier
                    .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
                    .border(1.dp, p.stroke, shape)
            }
        )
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
    val shape = RoundedCornerShape(16.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, enabled)
    val bg = if (enabled) {
        Brush.linearGradient(listOf(p.accentFill, p.accent2))
    } else {
        SolidColor(p.softStrong)
    }
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(52.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(
                elevation = if (enabled && !p.isDark) 10.dp else 0.dp,
                shape = shape,
                ambientColor = p.accent.copy(alpha = 0.18f),
                spotColor = p.accent.copy(alpha = 0.34f)
            )
            .clip(shape)
            .background(bg)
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
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(16.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, enabled)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(52.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(
                elevation = if (enabled && !p.isDark) 4.dp else 0.dp,
                shape = shape,
                ambientColor = Color(0xFF1C2050).copy(alpha = 0.05f),
                spotColor = Color(0xFF1C2050).copy(alpha = 0.08f)
            )
            .clip(shape)
            .then(
                if (glass && enabled) {
                    Modifier.liquidGlass(16.dp, p)
                } else {
                    Modifier
                        .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
                        .border(1.dp, if (enabled) p.strokeStrong else p.stroke, shape)
                }
            )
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

/** Accent action button for the launch card (same shape and structure in both themes). */
@Composable
internal fun HeroPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    icon: ImageVector? = null
) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, enabled)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(52.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(
                elevation = if (enabled && !p.isDark) 10.dp else 0.dp,
                shape = shape,
                ambientColor = p.accent.copy(alpha = 0.18f),
                spotColor = p.accent.copy(alpha = 0.34f)
            )
            .clip(shape)
            .background(
                if (enabled) Brush.linearGradient(listOf(p.heroActionStart, p.heroActionEnd))
                else SolidColor(p.softStrong)
            )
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
                    modifier = Modifier.size(19.dp)
                )
                Spacer(Modifier.width(8.dp))
            }
            Text(
                text,
                fontSize = 14.5.sp,
                fontWeight = FontWeight.Bold,
                color = if (enabled) p.onAccent else p.faint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

/** Quiet outlined button for the launch card (stop action). */
@Composable
internal fun HeroGhostButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null
) {
    val p = LocalPalette.current
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(16.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, true)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(52.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .then(
                if (glass) {
                    Modifier.liquidGlass(16.dp, p)
                } else {
                    Modifier
                        .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
                        .border(1.dp, p.strokeStrong, shape)
                }
            )
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                role = Role.Button,
                onClick = onClick
            )
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) {
                Icon(icon, contentDescription = null, tint = p.ink, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
            }
            Text(
                text,
                fontSize = 14.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = p.ink,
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
        shape = RoundedCornerShape(16.dp)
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
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(50)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, true)
    val bg by animateColorAsState(
        targetValue = when {
            selected && glass -> p.accentSoft2.copy(alpha = 0.88f)
            selected -> p.accentSoft2
            glass -> if (p.isDark) p.card.copy(alpha = 0.58f) else Color.White.copy(alpha = 0.58f)
            else -> p.soft
        },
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
            .then(
                if (glass) {
                    Modifier.liquidGlass(100.dp, p, selected = selected, drawBase = false)
                } else {
                    Modifier.border(1.dp, border, shape)
                }
            )
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                role = Role.Button,
                onClick = onClick
            )
            .padding(horizontal = 12.dp, vertical = 9.dp),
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
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(20.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, true)
    val bg by animateColorAsState(
        targetValue = when {
            selected && glass -> p.accentSoft2.copy(alpha = 0.90f)
            selected -> p.accentSoft2
            glass -> if (p.isDark) p.card.copy(alpha = 0.58f) else Color.White.copy(alpha = 0.58f)
            else -> p.soft
        },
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
            .shadow(
                elevation = if (selected && !p.isDark) 8.dp else 0.dp,
                shape = shape,
                ambientColor = p.accent.copy(alpha = 0.10f),
                spotColor = p.accent.copy(alpha = 0.22f)
            )
            .clip(shape)
            .background(bg)
            .then(
                if (glass) {
                    Modifier.liquidGlass(20.dp, p, selected = selected, drawBase = false)
                } else {
                    Modifier.border(if (selected) 1.5.dp else 1.dp, border, shape)
                }
            )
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
    val glass = LocalGlassEnabled.current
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
                ambientColor = Color(0xFF1C2050).copy(alpha = 0.06f),
                spotColor = Color(0xFF1C2050).copy(alpha = 0.10f)
            )
            .clip(CircleShape)
            .then(
                if (glass) {
                    Modifier.liquidGlass(100.dp, p)
                } else {
                    Modifier
                        .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
                        .border(1.dp, p.stroke, CircleShape)
                }
            )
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
            Text(title, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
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
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(24.dp)
    val rotation by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = spring(dampingRatio = 0.75f, stiffness = 500f),
        label = "expandArrow"
    )
    Column(
        Modifier
            .fillMaxWidth()
            .shadow(
                elevation = if (p.isDark) 0.dp else 12.dp,
                shape = shape,
                ambientColor = if (glass) p.accent.copy(alpha = 0.10f) else Color(0xFF1C2050).copy(alpha = 0.06f),
                spotColor = if (glass) p.accent.copy(alpha = 0.18f) else Color(0xFF1C2050).copy(alpha = 0.12f)
            )
            .clip(shape)
            .then(
                if (glass) {
                    Modifier.liquidGlass(24.dp, p)
                } else {
                    Modifier
                        .background(Brush.verticalGradient(listOf(p.card, p.cardAlt)))
                        .border(1.dp, p.stroke, shape)
                }
            )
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
            enter = expandVertically(tween(240)) + fadeIn(tween(200)),
            exit = shrinkVertically(tween(200)) + fadeOut(tween(140))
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
internal fun GhostTextButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    contentColor: Color? = null
) {
    val p = LocalPalette.current
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(p.soft)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.SemiBold,
            color = contentColor ?: p.accent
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
