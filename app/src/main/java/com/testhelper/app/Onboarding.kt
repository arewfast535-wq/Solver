package com.testhelper.app

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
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
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Pure helpers for the first-run onboarding migration. Kept separate from
 * Compose so the "old install" detection can be unit-tested.
 */
internal object OnboardingState {
    const val PREF_KEY = "onboarding_completed_v1"

    /**
     * SettingsStore.init runs before anything else in the process and writes
     * PREF_KEY on first launch. So if any preference exists while PREF_KEY is
     * still missing, the app was used by an older version before this update.
     * We intentionally check the whole key set (not a fixed list) so even very
     * old or uncommon preference keys keep existing users out of onboarding.
     */
    fun looksLikeExistingInstall(prefKeys: Set<String>): Boolean = prefKeys.isNotEmpty()
}

/** Shared success detection for provider key checks and neutral "Готово". */
internal fun ownKeyCheckLooksOk(message: String): Boolean =
    (message.contains("Ключ працює") &&
        !message.contains("не підходить") &&
        !message.contains("Немає") &&
        !message.contains("кодом") &&
        !message.contains("Не вдалося")) || message == "Готово"

private fun providerShortNote(id: String): String = when (id) {
    "gemini" -> "Найкраще для скріншотів"
    "groq" -> "Дуже швидкий"
    "openrouter" -> "Багато моделей"
    else -> "OpenAI-сумісний API"
}

private fun providerMark(id: String): String = when (id) {
    "gemini" -> "G"
    "groq" -> "Q"
    "openrouter" -> "O"
    else -> "+"
}

private fun batteryExplanation(isXiaomi: Boolean, isSamsung: Boolean): String = when {
    isXiaomi -> "Увімкніть автозапуск і «Без обмежень»."
    isSamsung -> "Оберіть «Необмежено» для батареї."
    else -> "Дозвольте роботу без обмежень."
}

@Composable
private fun WelcomeFeature(icon: ImageVector, text: String) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(11.dp))
                .background(p.accentSoft),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, contentDescription = null, tint = p.accent, modifier = Modifier.size(17.dp))
        }
        Spacer(Modifier.width(12.dp))
        Text(text, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = p.ink)
    }
}

@Composable
private fun StepHeroIcon(icon: ImageVector) {
    val p = LocalPalette.current
    Box(
        Modifier
            .size(68.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(Brush.linearGradient(listOf(p.accentSoft2, p.accentSoft)))
            .border(1.dp, p.stroke, RoundedCornerShape(22.dp)),
        contentAlignment = Alignment.Center
    ) {
        Icon(icon, contentDescription = null, tint = p.accent, modifier = Modifier.size(30.dp))
    }
}

@Composable
private fun StepTitle(title: String, subtitle: String) {
    val p = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text(title, fontSize = 26.sp, lineHeight = 31.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
        Text(subtitle, fontSize = 13.5.sp, lineHeight = 19.sp, color = p.muted)
    }
}

@Composable
private fun OnboardingStatusText(message: String, ok: Boolean, muted: Boolean = false) {
    val p = LocalPalette.current
    Text(
        message,
        fontSize = 12.5.sp,
        lineHeight = 17.sp,
        fontWeight = FontWeight.SemiBold,
        color = when {
            ok -> p.success
            muted -> p.muted
            else -> p.danger
        }
    )
}

@Composable
private fun ReadyRow(title: String, value: String, done: Boolean, optional: Boolean = false) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 2.dp)) {
        StatusMark(done = done, size = 28.dp)
        Spacer(Modifier.width(12.dp))
        Text(title, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink, modifier = Modifier.weight(1f))
        Text(
            value,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            color = if (done) p.success else if (optional) p.muted else p.warning,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun OnboardingPermissionStep(
    icon: ImageVector,
    title: String,
    subtitle: String,
    granted: Boolean,
    helper: String,
    onAllow: () -> Unit,
    extraLink: String? = null
) {
    val p = LocalPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        StepHeroIcon(icon)
        StepTitle(title, subtitle)
        AppCard(padding = 16.dp, spacing = 12.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                StatusMark(done = granted, size = 34.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        if (granted) "Дозвіл надано" else "Дозвіл не надано",
                        fontSize = 14.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = p.ink
                    )
                    if (!granted) {
                        Text(helper, fontSize = 12.sp, lineHeight = 16.sp, color = p.muted)
                    }
                }
            }
            if (!granted) {
                PrimaryButton("Дозволити", onAllow)
            }
            if (extraLink != null && !granted) {
                LinkButton(extraLink, onAllow, modifier = Modifier.align(Alignment.CenterHorizontally))
            }
        }
    }
}

@Composable
internal fun OnboardingScreen(
    hasOverlay: Boolean,
    batteryOk: Boolean,
    isXiaomi: Boolean,
    isSamsung: Boolean,
    onOpenOverlay: () -> Unit,
    onBatteryClick: () -> Unit,
    onFinish: () -> Unit,
    onOpenKeySettings: () -> Unit,
    onStartAssistant: () -> Unit
) {
    val p = LocalPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var step by remember { mutableStateOf(0) }
    val totalSteps = 6

    var provider by remember { mutableStateOf(SettingsStore.ownProvider) }
    var keys by remember { mutableStateOf(SettingsStore.ownKeys(provider)) }
    var newKey by remember { mutableStateOf("") }
    var model by remember { mutableStateOf(SettingsStore.ownModel(provider)) }
    var base by remember { mutableStateOf(SettingsStore.ownBaseUrl(provider)) }
    var showNewKey by remember { mutableStateOf(false) }
    var checkMessage by remember { mutableStateOf("") }
    var checking by remember { mutableStateOf(false) }
    var promoBusy by remember { mutableStateOf(false) }

    var exaInput by remember { mutableStateOf("") }
    var showExaKey by remember { mutableStateOf(false) }
    var exaSaved by remember { mutableStateOf(SettingsStore.hasExaKey()) }

    val busy = checking || promoBusy
    val preset = OwnProviders.byId(provider)
    val cfgNow = SettingsStore.ownProviderConfig()
    val premiumActive = SettingsStore.hasActivePremium()
    val connected = cfgNow != null || premiumActive
    val custom = OwnProviders.isCustom(provider)
    val checkOk = ownKeyCheckLooksOk(checkMessage)

    fun edited() {
        checkMessage = ""
    }

    fun selectProvider(id: String) {
        if (provider == id) return
        provider = id
        SettingsStore.ownProvider = id
        keys = SettingsStore.ownKeys(id)
        newKey = ""
        showNewKey = false
        checkMessage = ""
        model = SettingsStore.ownModel(id)
        base = SettingsStore.ownBaseUrl(id)
    }

    fun testKey() {
        val cfg = SettingsStore.ownProviderConfig()
        if (cfg == null) {
            checkMessage = when {
                keys.isEmpty() -> "Спочатку вставте API-ключ"
                model.isBlank() -> "Вкажіть ID моделі"
                else -> "Адреса API має починатися з https://"
            }
            return
        }
        if (checking || promoBusy) return
        checking = true
        checkMessage = ""
        scope.launch {
            val result = withContext(Dispatchers.IO) { AiClient.testOwnProvider(cfg) }
            checkMessage = result
            checking = false
        }
    }

    fun redeemPromo(raw: String) {
        if (promoBusy) return
        promoBusy = true
        checkMessage = ""
        scope.launch {
            val res = withContext(Dispatchers.IO) { PromoClient.redeem(raw) }
            promoBusy = false
            checkMessage = res.message
            if (res.ok) {
                newKey = ""
                GateChecker.checkAsync(context, force = true) { _ -> }
            }
        }
    }

    fun addKeyAction() {
        if (PromoClient.looksLikePromoCode(newKey)) {
            redeemPromo(newKey)
            return
        }
        val added = SettingsStore.addOwnKeys(provider, newKey)
        keys = SettingsStore.ownKeys(provider)
        newKey = ""
        checkMessage = if (added > 0) "Додано ключів: $added" else "Не додано: ключ уже є або закороткий (мінімум 8 символів)"
        if (added > 0) {
            val cfg = SettingsStore.ownProviderConfig()
            if (cfg != null) {
                checking = true
                scope.launch {
                    val result = withContext(Dispatchers.IO) { AiClient.testOwnProvider(cfg) }
                    checkMessage = result
                    checking = false
                }
            }
        }
    }

    fun saveExa() {
        val key = exaInput.trim()
        if (key.isBlank()) return
        SettingsStore.exaKey = key
        SettingsStore.exaAutoVerify = true
        exaSaved = SettingsStore.hasExaKey()
        exaInput = ""
    }

    BackHandler(enabled = step > 0) {
        step -= 1
    }

    Box(Modifier.fillMaxSize()) {
        AppBackground()
        Column(
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 12.dp)
        ) {
            // Header: back / logo, step counter, skip, segmented progress.
            Row(Modifier.fillMaxWidth().height(44.dp), verticalAlignment = Alignment.CenterVertically) {
                if (step > 0) {
                    BackButton(onClick = { step -= 1 })
                } else {
                    LogoBox(36)
                }
                Spacer(Modifier.weight(1f))
                Text(
                    "${step + 1} / $totalSteps",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.muted
                )
                if (step == 1 || step == 3 || step == 4) {
                    Spacer(Modifier.width(8.dp))
                    Box(
                        Modifier
                            .clip(RoundedCornerShape(50))
                            .background(p.soft)
                            .clickable(onClick = onFinish)
                            .padding(horizontal = 11.dp, vertical = 6.dp)
                    ) {
                        Text("Пропустити", fontSize = 12.sp, fontWeight = FontWeight.Medium, color = p.muted)
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                repeat(totalSteps) { index ->
                    val barColor by animateColorAsState(
                        targetValue = when {
                            index == step -> p.accent
                            index < step -> p.accent.copy(alpha = 0.45f)
                            else -> p.softStrong
                        },
                        animationSpec = tween(260),
                        label = "onboardingProgress"
                    )
                    Box(
                        Modifier
                            .weight(1f)
                            .height(4.dp)
                            .clip(RoundedCornerShape(50))
                            .background(barColor)
                    )
                }
            }

            AnimatedContent(
                targetState = step,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                transitionSpec = {
                    val forward = targetState > initialState
                    val slideSpec = tween<androidx.compose.ui.unit.IntOffset>(320)
                    val fadeSpec = tween<Float>(240)
                    if (forward) {
                        (slideInHorizontally(slideSpec) { it / 5 } + fadeIn(fadeSpec)) togetherWith
                            (slideOutHorizontally(slideSpec) { -it / 5 } + fadeOut(tween(160)))
                    } else {
                        (slideInHorizontally(slideSpec) { -it / 5 } + fadeIn(fadeSpec)) togetherWith
                            (slideOutHorizontally(slideSpec) { it / 5 } + fadeOut(tween(160)))
                    }
                },
                label = "onboardingStep"
            ) { currentStep ->
                Column(
                    Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(top = 18.dp, bottom = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    when (currentStep) {
                        0 -> {
                            Column(
                                Modifier.fillMaxWidth().padding(top = 42.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Box(
                                        Modifier
                                            .size(132.dp)
                                            .background(
                                                Brush.radialGradient(
                                                    listOf(
                                                        p.accent.copy(alpha = if (p.isDark) 0.32f else 0.22f),
                                                        Color.Transparent
                                                    )
                                                ),
                                                CircleShape
                                            )
                                    )
                                    LogoBox(84)
                                }
                                Spacer(Modifier.height(4.dp))
                                Text("Solver", fontSize = 34.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                                Text(
                                    "Відповіді на тести з екрана.",
                                    fontSize = 15.sp,
                                    color = p.muted,
                                    textAlign = TextAlign.Center
                                )
                            }
                            AppCard(padding = 16.dp, spacing = 15.dp) {
                                WelcomeFeature(Icons.Filled.PlayArrow, "Кнопка поверх тесту")
                                WelcomeFeature(Icons.Filled.Star, "Відповідь за секунди")
                                WelcomeFeature(Icons.Filled.CheckCircle, "Ключ лише на телефоні")
                            }
                        }

                        1 -> {
                            StepTitle("Підключіть ключ", "Gemini, Groq або OpenRouter — безкоштовно.")
                            if (connected) {
                                AppCard(padding = 14.dp, spacing = 0.dp) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        StatusMark(done = true, size = 30.dp)
                                        Spacer(Modifier.width(10.dp))
                                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                            Text(
                                                if (cfgNow != null) "Ключ додано" else "Доступ активовано",
                                                fontSize = 13.5.sp,
                                                fontWeight = FontWeight.SemiBold,
                                                color = p.ink
                                            )
                                            Text(
                                                if (cfgNow != null) cfgNow.label + " · " + cfgNow.model
                                                else "Можна користуватися Solver",
                                                fontSize = 11.5.sp,
                                                color = p.muted,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                    }
                                }
                            }
                            AppCard(padding = 16.dp, spacing = 12.dp) {
                                Text("Провайдер", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = p.muted)
                                OwnProviders.presets.chunked(2).forEach { rowItems ->
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        rowItems.forEach { item ->
                                            SelectableCard(
                                                selected = provider == item.id,
                                                onClick = { selectProvider(item.id) },
                                                modifier = Modifier.weight(1f),
                                                padding = 11.dp
                                            ) {
                                                Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                                ) {
                                                    Box(
                                                        Modifier
                                                            .size(26.dp)
                                                            .clip(CircleShape)
                                                            .background(if (provider == item.id) p.accentFill else p.card),
                                                        contentAlignment = Alignment.Center
                                                    ) {
                                                        Text(
                                                            providerMark(item.id),
                                                            fontSize = 12.sp,
                                                            fontWeight = FontWeight.Bold,
                                                            color = if (provider == item.id) p.onAccent else p.accent
                                                        )
                                                    }
                                                    Text(
                                                        item.label,
                                                        fontSize = 12.5.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                        color = if (provider == item.id) p.accentDeep else p.ink,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis
                                                    )
                                                }
                                            }
                                        }
                                        if (rowItems.size == 1) Spacer(Modifier.weight(1f))
                                    }
                                }
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        providerShortNote(preset.id),
                                        fontSize = 12.sp,
                                        color = p.muted,
                                        modifier = Modifier.weight(1f)
                                    )
                                    if (preset.keyUrl.isNotBlank()) {
                                        LinkButton("Отримати ключ", onClick = {
                                            runCatching {
                                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(preset.keyUrl)))
                                            }
                                        })
                                    }
                                }
                            }
                            if (custom) {
                                AppCard(padding = 16.dp, spacing = 12.dp) {
                                    Text("Свій провайдер", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                                    AppTextField(
                                        value = model,
                                        onValueChange = {
                                            model = it
                                            SettingsStore.setOwnModel(provider, it)
                                            edited()
                                        },
                                        label = "ID моделі",
                                        placeholder = "наприклад, gpt-4o-mini"
                                    )
                                    AppTextField(
                                        value = base,
                                        onValueChange = {
                                            base = it
                                            SettingsStore.setOwnBaseUrl(provider, it)
                                            edited()
                                        },
                                        label = "Адреса API (Base URL)",
                                        placeholder = "https://api.example.com/v1"
                                    )
                                }
                            }
                            AppCard(padding = 16.dp, spacing = 12.dp) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("API-ключ", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink, modifier = Modifier.weight(1f))
                                    if (keys.isNotEmpty()) {
                                        Text(
                                            if (keys.size == 1) OwnProviders.maskKey(keys.first())
                                            else "ключів: ${keys.size}",
                                            fontSize = 11.5.sp,
                                            color = p.muted
                                        )
                                    }
                                }
                                AppTextField(
                                    value = newKey,
                                    onValueChange = { newKey = it },
                                    label = "Додати ключ",
                                    placeholder = "Вставте API-ключ",
                                    singleLine = false,
                                    maxLines = 4,
                                    visualTransformation = if (showNewKey) VisualTransformation.None else PasswordVisualTransformation(),
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
                                )
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    TextButton(onClick = { showNewKey = !showNewKey }) {
                                        Text(
                                            if (showNewKey) "Сховати" else "Показати",
                                            fontSize = 13.sp,
                                            color = p.accent
                                        )
                                    }
                                    Spacer(Modifier.weight(1f))
                                    Text("Лише на телефоні", fontSize = 10.5.sp, color = p.faint)
                                }
                                PrimaryButton(
                                    text = if (checking) "Перевіряю…" else if (promoBusy) "Зберігаю…" else "Додати ключ",
                                    onClick = { addKeyAction() },
                                    enabled = newKey.isNotBlank() && !busy
                                )
                                if (checkMessage.isNotBlank()) {
                                    OnboardingStatusText(
                                        message = checkMessage,
                                        ok = checkOk,
                                        muted = checking || checkMessage.startsWith("Додано ключів")
                                    )
                                }
                                if (connected && keys.isNotEmpty() && !checking && !promoBusy) {
                                    LinkButton("Перевірити ключ", onClick = { testKey() }, modifier = Modifier.align(Alignment.CenterHorizontally))
                                }
                            }
                        }

                        2 -> {
                            StepHeroIcon(Icons.Filled.Search)
                            StepTitle("Пошук в інтернеті", "Exa шукає факти в інтернеті й перевіряє відповідь — менше помилок.")
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Box(
                                    Modifier
                                        .clip(RoundedCornerShape(50))
                                        .background(p.accentSoft2)
                                        .padding(horizontal = 10.dp, vertical = 5.dp)
                                ) {
                                    Text("Рекомендуємо", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = p.accentDeep)
                                }
                                Text("Ключ безкоштовний", fontSize = 11.5.sp, color = p.muted)
                            }
                            AppCard(padding = 16.dp, spacing = 12.dp) {
                                if (exaSaved) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        StatusMark(done = true, size = 34.dp)
                                        Spacer(Modifier.width(12.dp))
                                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text("Exa підключено", fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                                            Text("Пошук перевірятиме відповіді", fontSize = 12.sp, color = p.muted)
                                        }
                                    }
                                } else {
                                    AppTextField(
                                        value = exaInput,
                                        onValueChange = { exaInput = it },
                                        label = "Ключ Exa",
                                        placeholder = "Вставте ключ Exa",
                                        visualTransformation = if (showExaKey) VisualTransformation.None else PasswordVisualTransformation(),
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
                                    )
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        TextButton(onClick = { showExaKey = !showExaKey }) {
                                            Text(if (showExaKey) "Сховати" else "Показати", fontSize = 13.sp, color = p.accent)
                                        }
                                        Spacer(Modifier.weight(1f))
                                        LinkButton("Отримати ключ Exa", onClick = {
                                            runCatching {
                                                context.startActivity(
                                                    Intent(Intent.ACTION_VIEW, Uri.parse("https://dashboard.exa.ai/api-keys"))
                                                )
                                            }
                                        })
                                    }
                                    PrimaryButton("Підключити Exa", onClick = { saveExa() }, enabled = exaInput.isNotBlank())
                                }
                            }
                            Text("Можна пропустити й додати пізніше.", fontSize = 12.sp, color = p.muted)
                        }

                        3 -> OnboardingPermissionStep(
                            icon = Icons.Filled.Star,
                            title = "Показ поверх вікон",
                            subtitle = "Щоб кнопка була видна на екрані тесту.",
                            granted = hasOverlay,
                            helper = "У списку знайдіть Solver і ввімкніть перемикач.",
                            onAllow = onOpenOverlay
                        )

                        4 -> OnboardingPermissionStep(
                            icon = Icons.Filled.Refresh,
                            title = "Робота у фоні",
                            subtitle = "Щоб система не вимикала помічника.",
                            granted = batteryOk,
                            helper = batteryExplanation(isXiaomi, isSamsung),
                            onAllow = onBatteryClick,
                            extraLink = if (isXiaomi) "Як дозволити на Xiaomi" else null
                        )

                        else -> {
                            Column(
                                Modifier.fillMaxWidth().padding(top = 8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Box(
                                    Modifier
                                        .size(72.dp)
                                        .clip(CircleShape)
                                        .background(
                                            Brush.linearGradient(
                                                listOf(
                                                    p.success.copy(alpha = 0.20f),
                                                    p.accent.copy(alpha = 0.16f)
                                                )
                                            )
                                        )
                                        .border(1.dp, p.stroke, CircleShape),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text("✓", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold, color = p.success)
                                }
                                Spacer(Modifier.height(4.dp))
                                Text("Готово", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                                Text(
                                    if (connected) "Можна запускати помічника." else "Ключ можна додати пізніше.",
                                    fontSize = 13.5.sp,
                                    color = p.muted,
                                    textAlign = TextAlign.Center
                                )
                            }
                            AppCard(padding = 16.dp, spacing = 10.dp) {
                                ReadyRow(
                                    title = "Ключ",
                                    value = when {
                                        cfgNow != null -> cfgNow.label + " · " + cfgNow.model
                                        premiumActive -> "Активовано"
                                        else -> "Не додано"
                                    },
                                    done = connected
                                )
                                HorizontalDivider(color = p.stroke)
                                ReadyRow(
                                    title = "Exa",
                                    value = if (SettingsStore.hasExaKey()) "Підключено" else "Не підключено",
                                    done = SettingsStore.hasExaKey(),
                                    optional = true
                                )
                                HorizontalDivider(color = p.stroke)
                                ReadyRow(
                                    title = "Поверх вікон",
                                    value = if (hasOverlay) "Дозволено" else "Не дозволено",
                                    done = hasOverlay
                                )
                                HorizontalDivider(color = p.stroke)
                                ReadyRow(
                                    title = "Робота у фоні",
                                    value = if (batteryOk) "Дозволено" else "Можна пізніше",
                                    done = batteryOk,
                                    optional = true
                                )
                            }
                        }
                    }
                }
            }

            when (step) {
                0 -> PrimaryButton("Почати", { step = 1 })
                1 -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        PrimaryButton("Далі", { step = 2 }, enabled = connected)
                        AnimatedVisibility(visible = !connected) {
                            TextButton(
                                onClick = { step = 2 },
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text("Налаштувати пізніше", fontSize = 13.sp, color = p.muted)
                            }
                        }
                    }
                }
                2 -> PrimaryButton("Далі", { step = 3 })
                3, 4 -> PrimaryButton("Далі", { step += 1 })
                else -> {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (connected) {
                            PrimaryButton(
                                text = "Запустити помічника",
                                onClick = onStartAssistant,
                                icon = Icons.Filled.PlayArrow
                            )
                        } else {
                            PrimaryButton("Додати ключ", onOpenKeySettings)
                        }
                        SecondaryButton("На головну", onFinish)
                    }
                }
            }
        }
    }
}
