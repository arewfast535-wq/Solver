package com.testhelper.app

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Shared visual language for the redesigned app: warm-neutral surfaces, one
 * calm indigo accent instead of the old bright coral fills, flat bordered
 * cards and compact typography. Both light and dark palettes are explicit so
 * Material controls (text fields, switches, dialogs) match the app surface.
 */
internal data class AppPalette(
    val bg: Color,
    val card: Color,
    val soft: Color,
    val stroke: Color,
    val ink: Color,
    val body: Color,
    val muted: Color,
    val faint: Color,
    val accent: Color,
    val accentFill: Color,
    val onAccent: Color,
    val accentSoft: Color,
    val accentDeep: Color,
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color
)

internal val LightPalette = AppPalette(
    bg = Color(0xFFF4F5F7),
    card = Color(0xFFFFFFFF),
    soft = Color(0xFFEEF0F4),
    stroke = Color(0xFFE2E5EC),
    ink = Color(0xFF141821),
    body = Color(0xFF3F4654),
    muted = Color(0xFF6B7382),
    faint = Color(0xFF858D9C),
    accent = Color(0xFF3B5BDB),
    accentFill = Color(0xFF3B5BDB),
    onAccent = Color(0xFFFFFFFF),
    accentSoft = Color(0xFFEDF1FF),
    accentDeep = Color(0xFF2942AE),
    success = Color(0xFF15875A),
    successSoft = Color(0xFFE7F5EE),
    warning = Color(0xFFB07418),
    warningSoft = Color(0xFFFBF2E1),
    danger = Color(0xFFC0453A),
    dangerSoft = Color(0xFFFBECE9)
)

internal val DarkPalette = AppPalette(
    bg = Color(0xFF0E1015),
    card = Color(0xFF171A22),
    soft = Color(0xFF20242F),
    stroke = Color(0xFF2A2F3C),
    ink = Color(0xFFF3F5F9),
    body = Color(0xFFC7CEDA),
    muted = Color(0xFF929BAC),
    faint = Color(0xFF77808F),
    accent = Color(0xFF9AB0FF),
    accentFill = Color(0xFF4663E0),
    onAccent = Color(0xFFFFFFFF),
    accentSoft = Color(0xFF1C2440),
    accentDeep = Color(0xFFB7C5FF),
    success = Color(0xFF4CC38A),
    successSoft = Color(0xFF13291F),
    warning = Color(0xFFE0A84C),
    warningSoft = Color(0xFF2A2114),
    danger = Color(0xFFF08A7E),
    dangerSoft = Color(0xFF2D1A18)
)

internal val LocalPalette = compositionLocalOf { LightPalette }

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
        outline = p.stroke,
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
        outline = p.stroke,
        outlineVariant = p.stroke,
        error = p.danger,
        onError = Color.White
    )
}

internal val LogoBoxColor = Color(0xFF17171B)

@Composable
internal fun LogoBox(size: Int) {
    // In-app logo follows the launcher icon variant chosen in settings.
    val logoRes = when (SettingsStore.appIcon) {
        1 -> R.drawable.app_logo_coral
        2 -> R.drawable.app_logo_blue
        3 -> R.drawable.app_logo_green
        4 -> R.drawable.app_logo_violet
        5 -> R.drawable.app_logo_white
        else -> R.drawable.app_logo_dark
    }
    val p = LocalPalette.current
    Box(
        Modifier
            .size(size.dp)
            .clip(RoundedCornerShape((size * 0.28f).dp))
            .background(LogoBoxColor)
            .border(1.dp, p.stroke, RoundedCornerShape((size * 0.28f).dp))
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
    val p = LocalPalette.current
    Box(
        Modifier
            .fillMaxSize()
            .background(p.bg)
    ) {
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
    val shape = RoundedCornerShape(20.dp)
    val base = modifier
        .fillMaxWidth()
        .clip(shape)
        .background(p.card)
        .border(1.dp, p.stroke, shape)
    val clickable = if (onClick != null) base.clickable(onClick = onClick) else base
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
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().height(50.dp),
        shape = RoundedCornerShape(14.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = p.accentFill,
            contentColor = p.onAccent,
            disabledContainerColor = p.soft,
            disabledContentColor = p.faint
        ),
        contentPadding = PaddingValues(horizontal = 12.dp)
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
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
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().height(50.dp),
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, p.stroke),
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = p.card,
            contentColor = p.ink,
            disabledContentColor = p.faint
        ),
        contentPadding = PaddingValues(horizontal = 12.dp)
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
internal fun appTextFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = LocalPalette.current.accent,
    unfocusedBorderColor = LocalPalette.current.stroke,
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
        placeholder = placeholder?.let { { Text(it, fontSize = 12.5.sp, color = p.faint) } },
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
    val shape = RoundedCornerShape(50)
    Box(
        modifier = modifier
            .clip(shape)
            .background(if (selected) p.accentSoft else p.soft)
            .border(1.dp, if (selected) p.accent else p.stroke, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 9.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            label,
            fontSize = 13.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (selected) p.accentDeep else p.body,
            maxLines = 1
        )
    }
}

@Composable
internal fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Text(
        text,
        modifier = modifier.padding(start = 4.dp, top = 4.dp),
        fontSize = 12.5.sp,
        fontWeight = FontWeight.SemiBold,
        color = p.muted
    )
}

@Composable
internal fun BackButton(onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(
        modifier = Modifier
            .size(38.dp)
            .clip(CircleShape)
            .background(p.card)
            .border(1.dp, p.stroke, CircleShape)
            .clickable(onClick = onClick),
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
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
            if (!subtitle.isNullOrBlank()) {
                Text(subtitle, fontSize = 12.5.sp, lineHeight = 17.sp, color = p.muted)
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
                uncheckedTrackColor = p.soft,
                uncheckedBorderColor = p.stroke
            )
        )
    }
}

@Composable
internal fun sliderColors() = SliderDefaults.colors(
    thumbColor = LocalPalette.current.accentFill,
    activeTrackColor = LocalPalette.current.accentFill,
    inactiveTrackColor = LocalPalette.current.soft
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
                .padding(horizontal = 9.dp, vertical = 4.dp)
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
    val shape = RoundedCornerShape(20.dp)
    Column(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.card)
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
            Spacer(Modifier.width(8.dp))
            Icon(
                Icons.Filled.KeyboardArrowDown,
                contentDescription = if (expanded) "Згорнути" else "Розгорнути",
                tint = p.muted,
                modifier = Modifier.size(22.dp).rotate(if (expanded) 180f else 0f)
            )
        }
        AnimatedVisibility(visible = expanded) {
            Column(
                Modifier.padding(start = 18.dp, end = 18.dp, bottom = 18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                content = content
            )
        }
    }
}

/** Small round status/check mark used in onboarding checklists. */
@Composable
internal fun StatusMark(done: Boolean, size: Dp = 28.dp) {
    val p = LocalPalette.current
    Box(
        Modifier
            .size(size)
            .clip(CircleShape)
            .background(if (done) p.successSoft else p.soft),
        contentAlignment = Alignment.Center
    ) {
        Text(
            if (done) "✓" else "•",
            fontSize = if (done) 14.sp else 18.sp,
            fontWeight = FontWeight.Bold,
            color = if (done) p.success else p.faint
        )
    }
}
