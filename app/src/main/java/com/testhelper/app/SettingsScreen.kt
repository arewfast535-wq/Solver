package com.testhelper.app

import android.os.Handler
import android.os.Looper
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun SettingsScreen(
    themeMode: String,
    onThemeMode: (String) -> Unit,
    glassEnabled: Boolean,
    onGlassEnabled: (Boolean) -> Unit,
    bubbleDp: Float,
    onBubbleChange: (Float) -> Unit,
    bubbleAlpha: Float,
    onBubbleAlphaChange: (Float) -> Unit,
    answerOutput: String,
    onAnswerOutput: (String) -> Unit,
    answerCardSize: String,
    onAnswerCardSize: (String) -> Unit,
    showExplanation: Boolean,
    onShowExplanation: (Boolean) -> Unit,
    vibration: Boolean,
    onVibration: (Boolean) -> Unit,
    answerDisplay: String,
    onAnswerDisplay: (String) -> Unit,
    answerHoldSec: Int,
    onAnswerHoldSec: (Int) -> Unit,
    stealth: Boolean,
    onStealth: (Boolean) -> Unit,
    bubbleColor: Int,
    onBubbleColor: (Int) -> Unit,
    onOpenOwnKey: () -> Unit,
    onOpenGuide: () -> Unit,
    onOpenTelegram: () -> Unit,
    onUpdateFound: (UpdateChecker.Info) -> Unit,
    statsLaunches: Int,
    statsAnswers: Int
) {
    val p = LocalPalette.current
    val context = LocalContext.current
    var updateChecking by remember { mutableStateOf(false) }
    var updateCheckMessage by remember { mutableStateOf("") }
    var bubbleExpanded by remember { mutableStateOf(false) }
    var aboutExpanded by remember { mutableStateOf(false) }

    val ownPreset = OwnProviders.byId(SettingsStore.ownProvider)
    val ownCfg = SettingsStore.ownProviderConfig()
    val ownKeyCount = SettingsStore.ownKeys(ownPreset.id).size
    val providerMark = when (ownPreset.id) {
        "gemini" -> "G"
        "groq" -> "Q"
        "openrouter" -> "O"
        else -> "+"
    }
    val keySummary = when {
        ownCfg == null -> "Натисніть, щоб додати ключ"
        ownKeyCount > 1 -> ownCfg.model + " · ключів: $ownKeyCount"
        else -> ownCfg.model
    }

    ScreenColumn {
        ScreenHeader(
            title = "Налаштування",
            subtitle = "Підключення, вигляд і відповіді",
            trailing = { VersionPill() }
        )

        SettingsSectionLabel("Підключення")
        AppCard(padding = 0.dp, spacing = 0.dp) {
            ConnectionRow(
                providerMark = providerMark,
                providerLabel = ownPreset.label,
                summary = keySummary,
                connected = ownCfg != null,
                onClick = onOpenOwnKey
            )
            HorizontalDivider(color = p.stroke, modifier = Modifier.padding(start = 76.dp, end = 16.dp))
            GuideShortcutRow(onClick = onOpenGuide)
        }

        SettingsSectionLabel("Вигляд")
        AppCard(padding = 16.dp, spacing = 14.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    "Тема оформлення",
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink
                )
                Text(
                    "Світла, темна або як у системі",
                    fontSize = 11.5.sp,
                    color = p.muted
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                ThemeOptionTile("Світла", "light", themeMode == "light", Modifier.weight(1f)) {
                    onThemeMode("light")
                }
                ThemeOptionTile("Темна", "dark", themeMode == "dark", Modifier.weight(1f)) {
                    onThemeMode("dark")
                }
                ThemeOptionTile("Системна", "system", themeMode == "system", Modifier.weight(1f)) {
                    onThemeMode("system")
                }
            }
            HorizontalDivider(color = p.stroke)
            GlassToggleRow(checked = glassEnabled, onChange = onGlassEnabled)
        }

        SettingsSectionLabel("Відповідь")
        AppCard(padding = 16.dp, spacing = 14.dp) {
            SettingOptionGroup("Вивід відповіді") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceChip("Картка", answerOutput == "card") { onAnswerOutput("card") }
                    ChoiceChip("У кнопці", answerOutput == "button") { onAnswerOutput("button") }
                }
            }
            if (answerOutput == "card") {
                HorizontalDivider(color = p.stroke)
                SettingOptionGroup("Розмір вікна") {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ChoiceChip("Мала", answerCardSize == AnswerCardMetrics.COMPACT) {
                            onAnswerCardSize(AnswerCardMetrics.COMPACT)
                        }
                        ChoiceChip("Середня", answerCardSize == AnswerCardMetrics.NORMAL) {
                            onAnswerCardSize(AnswerCardMetrics.NORMAL)
                        }
                        ChoiceChip("Велика", answerCardSize == AnswerCardMetrics.LARGE) {
                            onAnswerCardSize(AnswerCardMetrics.LARGE)
                        }
                    }
                    Text(
                        "Мала картка майже не закриває питання й варіанти.",
                        fontSize = 11.5.sp,
                        lineHeight = 15.sp,
                        color = p.muted
                    )
                }
            }
            HorizontalDivider(color = p.stroke)
            SettingOptionGroup("Що показувати") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceChip("Літера", answerDisplay == "letter") { onAnswerDisplay("letter") }
                    ChoiceChip("Текст", answerDisplay == "text") { onAnswerDisplay("text") }
                    ChoiceChip("Разом", answerDisplay == "both") { onAnswerDisplay("both") }
                }
            }
            HorizontalDivider(color = p.stroke)
            SettingOptionGroup("Тримати відповідь") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceChip("5 с", answerHoldSec == 5) { onAnswerHoldSec(5) }
                    ChoiceChip("10 с", answerHoldSec == 10) { onAnswerHoldSec(10) }
                    ChoiceChip("20 с", answerHoldSec == 20) { onAnswerHoldSec(20) }
                    ChoiceChip("Завжди", answerHoldSec == 0) { onAnswerHoldSec(0) }
                }
            }
        }

        SettingsSectionLabel("Поведінка")
        AppCard(padding = 16.dp, spacing = 0.dp) {
            SettingsToggleRow(
                title = "Коротке пояснення",
                subtitle = "Показувати пояснення під відповіддю",
                checked = showExplanation,
                onChange = onShowExplanation
            )
            HorizontalDivider(color = p.stroke)
            SettingsToggleRow(
                title = "Вібрація",
                subtitle = "Легкий відгук після відповіді",
                checked = vibration,
                onChange = onVibration
            )
            HorizontalDivider(color = p.stroke)
            SettingsToggleRow(
                title = "Стелс-режим",
                subtitle = "Приглушена кнопка й картка, без вібрації.",
                checked = stealth,
                onChange = onStealth
            )
        }

        ExpandableCard(
            title = "Кнопка на екрані",
            subtitle = "Розмір, прозорість і колір зірки",
            expanded = bubbleExpanded,
            onToggle = { bubbleExpanded = !bubbleExpanded }
        ) {
            SliderRow(title = "Розмір зірки", value = "${bubbleDp.toInt()} dp")
            Slider(
                value = bubbleDp,
                onValueChange = onBubbleChange,
                valueRange = 40f..76f,
                steps = 8,
                colors = sliderColors()
            )
            HorizontalDivider(color = p.stroke)
            SliderRow(title = "Прозорість зірки", value = "${(bubbleAlpha * 100).toInt()}%")
            Slider(
                value = bubbleAlpha,
                onValueChange = onBubbleAlphaChange,
                valueRange = 0.25f..1f,
                steps = 14,
                colors = sliderColors()
            )
            HorizontalDivider(color = p.stroke)
            Text("Колір зірки", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = p.muted)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                val schemeColors = listOf(
                    p.accentFill to "Тема",
                    Color(0xFF6D5DF6) to "Фіолет",
                    Color(0xFF4C6FE8) to "Синя",
                    Color(0xFF1C7A66) to "Смарагд",
                    Color(0xFFFFFFFF) to "Світла"
                )
                schemeColors.forEachIndexed { idx, entry ->
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(
                            Modifier
                                .size(38.dp)
                                .clip(CircleShape)
                                .background(entry.first)
                                .border(
                                    if (bubbleColor == idx) 2.dp else 1.dp,
                                    if (bubbleColor == idx) p.accent else p.strokeStrong,
                                    CircleShape
                                )
                                .clickable { onBubbleColor(idx) },
                            contentAlignment = Alignment.Center
                        ) {
                            if (bubbleColor == idx) {
                                Text(
                                    "✓",
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = when (idx) {
                                        0 -> p.onAccent
                                        4 -> Color(0xFF141821)
                                        else -> Color.White
                                    }
                                )
                            }
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(entry.second, fontSize = 10.sp, color = p.muted)
                    }
                }
            }
        }

        ExpandableCard(
            title = "Про застосунок",
            subtitle = "Версія ${BuildConfig.VERSION_NAME}",
            expanded = aboutExpanded,
            onToggle = { aboutExpanded = !aboutExpanded }
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                AboutStatTile("Запусків", statsLaunches.toString(), Modifier.weight(1f))
                AboutStatTile("Відповідей", statsAnswers.toString(), Modifier.weight(1f))
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Версія застосунку",
                    fontSize = 13.sp,
                    color = p.body,
                    modifier = Modifier.weight(1f)
                )
                Text(
                    BuildConfig.VERSION_NAME,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink
                )
            }
            SecondaryButton(
                text = if (updateChecking) "Перевіряю…" else "Перевірити оновлення",
                onClick = {
                    if (!updateChecking) {
                        updateChecking = true
                        updateCheckMessage = ""
                        // Manual check bypasses the foreground schedule (with a
                        // short tap cooldown + GitHub fallback limit inside).
                        UpdateChecker.check(context, force = true) { result ->
                            Handler(Looper.getMainLooper()).post {
                                updateChecking = false
                                when (result.status) {
                                    UpdateChecker.Status.UPDATE_AVAILABLE -> {
                                        val info = result.info
                                        if (info != null) {
                                            updateCheckMessage = "Доступна версія ${info.version}"
                                            onUpdateFound(info)
                                        }
                                    }
                                    UpdateChecker.Status.UP_TO_DATE ->
                                        updateCheckMessage = "У вас остання версія"
                                    UpdateChecker.Status.FAILED ->
                                        updateCheckMessage = "Не вдалося перевірити. Перевірте інтернет."
                                    UpdateChecker.Status.THROTTLED ->
                                        updateCheckMessage = "Зачекайте кілька секунд і спробуйте ще раз."
                                }
                            }
                        }
                    }
                },
                enabled = !updateChecking
            )
            if (updateCheckMessage.isNotBlank()) {
                Text(updateCheckMessage, fontSize = 12.sp, color = p.muted)
            }
            if (BuildConfig.TG_CHANNEL_URL.isNotBlank()) {
                LinkButton(
                    "Наш Telegram-канал",
                    onClick = onOpenTelegram,
                    modifier = Modifier.align(Alignment.CenterHorizontally)
                )
            }
        }

        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun VersionPill() {
    val p = LocalPalette.current
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(50)
    Box(
        modifier = Modifier
            .clip(shape)
            .then(
                if (glass) {
                    Modifier.liquidGlass(100.dp, p)
                } else {
                    Modifier.background(p.soft).border(1.dp, p.stroke, shape)
                }
            )
            .padding(horizontal = 10.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            "v${BuildConfig.VERSION_NAME}",
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            color = p.muted
        )
    }
}

@Composable
private fun SettingsSectionLabel(text: String) {
    val p = LocalPalette.current
    Row(
        modifier = Modifier.padding(start = 4.dp, top = 2.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier
                .size(5.dp)
                .clip(CircleShape)
                .background(p.accent)
        )
        Spacer(Modifier.width(7.dp))
        Text(
            text.uppercase(),
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 0.8.sp,
            color = p.muted
        )
    }
}

@Composable
private fun ConnectionRow(
    providerMark: String,
    providerLabel: String,
    summary: String,
    connected: Boolean,
    onClick: () -> Unit
) {
    val p = LocalPalette.current
    val glass = LocalGlassEnabled.current
    val rowInteraction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(rowInteraction, true)
    val markShape = RoundedCornerShape(16.dp)
    Row(
        Modifier
            .fillMaxWidth()
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clickable(
                interactionSource = rowInteraction,
                indication = LocalIndication.current,
                role = Role.Button,
                onClick = onClick
            )
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier
                .size(48.dp)
                .shadow(
                    elevation = if (p.isDark) 0.dp else 8.dp,
                    shape = markShape,
                    ambientColor = p.accent.copy(alpha = 0.18f),
                    spotColor = p.accent.copy(alpha = 0.30f)
                )
                .clip(markShape)
                .background(Brush.linearGradient(listOf(p.accentFill, p.accent2)))
                .border(1.dp, Color.White.copy(alpha = if (p.isDark) 0.18f else 0.35f), markShape),
            contentAlignment = Alignment.Center
        ) {
            Text(
                providerMark,
                fontSize = 20.sp,
                fontWeight = FontWeight.ExtraBold,
                color = p.onAccent
            )
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(if (connected) p.success else p.warning)
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    "API-КЛЮЧ · " + if (connected) "ПІДКЛЮЧЕНО" else "НЕ ДОДАНО",
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.6.sp,
                    color = if (connected) p.success else p.warning,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Text(
                providerLabel,
                fontSize = 15.5.sp,
                fontWeight = FontWeight.Bold,
                color = p.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                summary,
                fontSize = 11.5.sp,
                lineHeight = 15.sp,
                color = if (connected) p.muted else p.warning,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.width(8.dp))
        val arrowShape = CircleShape
        Box(
            Modifier
                .size(32.dp)
                .clip(arrowShape)
                .then(
                    if (glass) {
                        Modifier.liquidGlass(100.dp, p)
                    } else {
                        Modifier.background(p.accentSoft)
                    }
                ),
            contentAlignment = Alignment.Center
        ) {
            Text("›", fontSize = 19.sp, color = p.accentDeep)
        }
    }
}

@Composable
private fun GuideShortcutRow(onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(11.dp))
                .background(p.accentSoft),
            contentAlignment = Alignment.Center
        ) {
            Text("?", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = p.accentDeep)
        }
        Spacer(Modifier.width(11.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text("Як отримати ключ", fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            Text(
                "Покрокові інструкції для провайдерів",
                fontSize = 11.5.sp,
                lineHeight = 15.sp,
                color = p.muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.width(8.dp))
        Text("›", fontSize = 20.sp, color = p.faint)
    }
}

@Composable
private fun ThemeOptionTile(
    label: String,
    mode: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val p = LocalPalette.current
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(18.dp)
    val interaction = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interaction, true)
    val bg by animateColorAsState(
        targetValue = when {
            selected && glass -> p.accentSoft2.copy(alpha = 0.90f)
            selected -> p.accentSoft
            glass -> if (p.isDark) p.card.copy(alpha = 0.52f) else Color.White.copy(alpha = 0.52f)
            else -> p.soft
        },
        animationSpec = tween(200),
        label = "themeTileBg"
    )
    val border by animateColorAsState(
        targetValue = if (selected) p.accent else p.stroke,
        animationSpec = tween(200),
        label = "themeTileBorder"
    )
    Column(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .background(bg)
            .then(
                if (glass) {
                    Modifier.liquidGlass(18.dp, p, selected = selected, drawBase = false)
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
            .padding(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(7.dp)
    ) {
        Box(Modifier.fillMaxWidth()) {
            ThemePreview(mode, Modifier.fillMaxWidth().height(48.dp))
            if (selected) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(4.dp)
                        .size(18.dp)
                        .clip(CircleShape)
                        .background(p.accentFill),
                    contentAlignment = Alignment.Center
                ) {
                    Text("✓", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = p.onAccent)
                }
            }
        }
        Text(
            label,
            fontSize = 11.5.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (selected) p.accentDeep else p.body,
            maxLines = 1
        )
    }
}

@Composable
private fun ThemePreview(mode: String, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val corner = CornerRadius(11.dp.toPx(), 11.dp.toPx())
        val lightBg = Color(0xFFF4F5FB)
        val lightCard = Color(0xFFFFFFFF)
        val lightAccent = Color(0xFF5558E8)
        val lightOutline = Color(0xFFD7DBEC)
        val darkBg = Color(0xFF090B12)
        val darkCard = Color(0xFF1B2038)
        val darkAccent = Color(0xFFA4ABFF)
        val darkOutline = Color(0xFF343B5D)
        when (mode) {
            "dark" -> {
                drawRoundRect(darkBg, cornerRadius = corner)
                drawMiniPreview(w / 2f, darkCard, darkAccent, darkOutline)
            }
            "light" -> {
                drawRoundRect(lightBg, cornerRadius = corner)
                drawMiniPreview(w / 2f, lightCard, lightAccent, lightOutline)
            }
            else -> {
                drawRoundRect(darkBg, cornerRadius = corner)
                clipRect(left = 0f, top = 0f, right = w / 2f, bottom = h) {
                    drawRoundRect(lightBg, cornerRadius = corner)
                }
                drawMiniPreview(w * 0.25f, lightCard, lightAccent, lightOutline)
                drawMiniPreview(w * 0.75f, darkCard, darkAccent, darkOutline)
                drawLine(
                    Color.White.copy(alpha = 0.25f),
                    start = Offset(w / 2f, 0f),
                    end = Offset(w / 2f, h),
                    strokeWidth = 1.dp.toPx()
                )
            }
        }
        drawRoundRect(
            color = if (mode == "dark") darkOutline.copy(alpha = 0.8f) else Color(0xFFD7DBEC),
            cornerRadius = corner,
            style = Stroke(width = 0.9.dp.toPx())
        )
    }
}

private fun DrawScope.drawMiniPreview(
    centerX: Float,
    cardColor: Color,
    accentColor: Color,
    outlineColor: Color
) {
    val cardWidth = (size.width * 0.20f).coerceAtLeast(14.dp.toPx())
    val cardHeight = (size.height * 0.52f).coerceAtLeast(14.dp.toPx())
    val left = centerX - cardWidth / 2f
    val top = (size.height - cardHeight) / 2f
    val cardCorner = CornerRadius(5.dp.toPx(), 5.dp.toPx())
    drawRoundRect(
        color = cardColor,
        topLeft = Offset(left, top),
        size = Size(cardWidth, cardHeight),
        cornerRadius = cardCorner
    )
    drawRoundRect(
        color = outlineColor.copy(alpha = 0.55f),
        topLeft = Offset(left, top),
        size = Size(cardWidth, cardHeight),
        cornerRadius = cardCorner,
        style = Stroke(width = 0.8.dp.toPx())
    )
    drawCircle(
        color = accentColor,
        radius = 2.4.dp.toPx(),
        center = Offset(left + cardWidth * 0.30f, top + cardHeight * 0.38f)
    )
    drawRoundRect(
        color = accentColor.copy(alpha = 0.55f),
        topLeft = Offset(left + cardWidth * 0.48f, top + cardHeight * 0.52f),
        size = Size(cardWidth * 0.34f, 1.5.dp.toPx()),
        cornerRadius = CornerRadius(1.dp.toPx(), 1.dp.toPx())
    )
}

@Composable
private fun GlassToggleRow(checked: Boolean, onChange: (Boolean) -> Unit) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        val emblemShape = RoundedCornerShape(13.dp)
        Box(
            Modifier
                .size(40.dp)
                .clip(emblemShape)
                .background(
                    if (checked) {
                        Brush.linearGradient(listOf(p.accentFill, p.accent2))
                    } else {
                        Brush.verticalGradient(listOf(p.softStrong, p.soft))
                    }
                )
                .border(
                    1.dp,
                    if (checked) Color.White.copy(alpha = 0.30f) else p.stroke,
                    emblemShape
                ),
            contentAlignment = Alignment.Center
        ) {
            Text(
                "✦",
                fontSize = 18.sp,
                color = if (checked) p.onAccent else p.muted
            )
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                "Рідке скло",
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = p.ink
            )
            Text(
                if (checked) {
                    "Увімкнено · напівпрозорі картки з відблисками"
                } else {
                    "Вимкнено · звичайні поверхні"
                },
                fontSize = 11.5.sp,
                lineHeight = 15.sp,
                color = p.muted
            )
        }
        Spacer(Modifier.width(10.dp))
        Switch(
            checked = checked,
            onCheckedChange = onChange,
            colors = settingsSwitchColors()
        )
    }
}

@Composable
private fun settingsSwitchColors() = SwitchDefaults.colors(
    checkedThumbColor = LocalPalette.current.onAccent,
    checkedTrackColor = LocalPalette.current.accentFill,
    checkedBorderColor = LocalPalette.current.accentFill,
    uncheckedThumbColor = LocalPalette.current.faint,
    uncheckedTrackColor = LocalPalette.current.softStrong,
    uncheckedBorderColor = LocalPalette.current.strokeStrong
)

@Composable
private fun SettingsToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit
) {
    val p = LocalPalette.current
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                title,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = p.ink
            )
            Text(
                subtitle,
                fontSize = 11.5.sp,
                lineHeight = 15.sp,
                color = p.muted
            )
        }
        Spacer(Modifier.width(12.dp))
        Switch(
            checked = checked,
            onCheckedChange = onChange,
            colors = settingsSwitchColors()
        )
    }
}

@Composable
private fun SettingOptionGroup(label: String, content: @Composable () -> Unit) {
    val p = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = p.body)
        content()
    }
}

@Composable
private fun AboutStatTile(label: String, value: String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val glass = LocalGlassEnabled.current
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = modifier
            .clip(shape)
            .then(
                if (glass) {
                    Modifier.liquidGlass(16.dp, p)
                } else {
                    Modifier.background(p.soft).border(1.dp, p.stroke, shape)
                }
            )
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        Text(value, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
        Text(label, fontSize = 11.sp, color = p.muted)
    }
}
