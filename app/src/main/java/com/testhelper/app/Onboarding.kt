package com.testhelper.app

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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

/** Shared success detection for provider key checks and the welcome message. */
internal fun ownKeyCheckLooksOk(message: String): Boolean =
    message.startsWith("✦ Вітаємо!") ||
        message.startsWith("Вітаємо!") ||
        (message.contains("Ключ працює") &&
            !message.contains("не підходить") &&
            !message.contains("Немає") &&
            !message.contains("кодом") &&
            !message.contains("Не вдалося")) ||
        message == "Готово"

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
    onAllow: () -> Unit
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
    onOpenGuide: () -> Unit = {},
    onOpenExaGuide: () -> Unit = {},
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
    var lastAutoPromo by remember { mutableStateOf("") }

    var exaInput by remember { mutableStateOf("") }
    var showExaKey by remember { mutableStateOf(false) }
    var exaSaved by remember { mutableStateOf(SettingsStore.hasExaKey()) }
    var exaChecking by remember { mutableStateOf(false) }
    var exaMessage by remember { mutableStateOf("") }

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
        lastAutoPromo = ""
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
                lastAutoPromo = ""
                Toast.makeText(context, res.message, Toast.LENGTH_LONG).show()
                GateChecker.checkAsync(context, force = true) { _ -> }
            }
        }
    }

    fun maybeAutoRedeem(raw: String) {
        val key = PromoClient.formatCode(raw)
        if (key == lastAutoPromo) return
        lastAutoPromo = key
        if (!PromoClient.isCompletePromoCode(raw)) return
        if (checking || promoBusy) return
        redeemPromo(raw)
    }

    fun addKeyAction() {
        if (PromoClient.looksLikePromoCode(newKey)) {
            redeemPromo(newKey)
            return
        }
        if (checking || promoBusy) return
        val parts = newKey.split('\n', ',', ';').map { it.trim() }.filter { it.isNotBlank() }
        if (parts.isEmpty()) {
            checkMessage = "Вставте API-ключ"
            return
        }
        val formatError = parts.firstNotNullOfOrNull { OwnProviders.keyFormatError(provider, it) }
        if (formatError != null) {
            checkMessage = formatError
            return
        }
        if (model.isBlank()) {
            checkMessage = "Вкажіть ID моделі"
            return
        }
        val baseUrl = if (custom) OwnProviders.normalizeCustomBaseUrl(base) else preset.baseUrl
        if (!baseUrl.startsWith("https://")) {
            checkMessage = "Адреса API має починатися з https://"
            return
        }
        checking = true
        checkMessage = ""
        scope.launch {
            val results = withContext(Dispatchers.IO) {
                parts.map { candidate ->
                    val cfg = OwnProviderConfig(
                        id = preset.id,
                        label = preset.label,
                        baseUrl = baseUrl,
                        model = model.trim(),
                        key = candidate,
                        providerCode = preset.providerCode,
                        keys = listOf(candidate)
                    )
                    candidate to AiClient.validateOwnKey(cfg)
                }
            }
            checking = false
            val valid = results.filter { it.second.ok }.map { it.first }
            val invalid = results.filter { !it.second.ok }.map { it.second.message }
            if (valid.isNotEmpty()) {
                val added = SettingsStore.addOwnKeys(provider, valid.joinToString("\n"))
                keys = SettingsStore.ownKeys(provider)
                newKey = ""
                lastAutoPromo = ""
                checkMessage = when {
                    invalid.isNotEmpty() -> "Додано ключів: $added. Відхилено: ${invalid.first()}"
                    added > 0 && valid.size > 1 -> "Ключ працює · модель доступна · додано ключів: $added"
                    added > 0 -> "Ключ працює · модель доступна"
                    else -> "Ключ працює · модель доступна · уже доданий"
                }
            } else {
                checkMessage = invalid.firstOrNull() ?: "Ключ не підходить"
            }
        }
    }

    fun submitExa(onSuccess: (() -> Unit)? = null) {
        if (exaChecking) return
        val key = exaInput.trim()
        val formatError = ExaClient.keyFormatError(key)
        if (formatError != null) {
            exaMessage = formatError
            return
        }
        exaChecking = true
        exaMessage = ""
        scope.launch {
            val res = withContext(Dispatchers.IO) { ExaClient.validateKey(key) }
            exaChecking = false
            if (res.ok) {
                SettingsStore.exaKey = key
                SettingsStore.exaAutoVerify = true
                exaSaved = SettingsStore.hasExaKey()
                exaInput = ""
                exaMessage = ""
                onSuccess?.invoke()
            } else {
                exaMessage = res.message
            }
        }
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
            // Header: back / logo, step counter, segmented progress.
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
                                Modifier.fillMaxWidth().padding(top = 96.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(14.dp)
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
                                Spacer(Modifier.height(2.dp))
                                Text("Solver", fontSize = 34.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                                Text(
                                    "Зараз потрібно пройти\nшвидке налаштування.",
                                    fontSize = 15.sp,
                                    lineHeight = 21.sp,
                                    color = p.muted,
                                    textAlign = TextAlign.Center
                                )
                            }
                        }

                        1 -> {
                            StepTitle("Підключіть ключ", "Gemini, Groq або OpenRouter — безкоштовно.")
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
                                Text(providerShortNote(preset.id), fontSize = 12.sp, color = p.muted)
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    LinkButton("Як отримати ключ?", onClick = onOpenGuide)
                                    Spacer(Modifier.weight(1f))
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
                                    onValueChange = {
                                        newKey = it
                                        maybeAutoRedeem(it)
                                    },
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
                                        onValueChange = {
                                            exaInput = it
                                            exaMessage = ""
                                        },
                                        label = "Ключ Exa",
                                        placeholder = "Вставте ключ Exa",
                                        visualTransformation = if (showExaKey) VisualTransformation.None else PasswordVisualTransformation(),
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password)
                                    )
                                    TextButton(onClick = { showExaKey = !showExaKey }) {
                                        Text(if (showExaKey) "Сховати" else "Показати", fontSize = 13.sp, color = p.accent)
                                    }
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        LinkButton("Як отримати ключ Exa?", onClick = onOpenExaGuide)
                                        Spacer(Modifier.weight(1f))
                                        LinkButton("Отримати ключ Exa", onClick = {
                                            runCatching {
                                                context.startActivity(
                                                    Intent(Intent.ACTION_VIEW, Uri.parse("https://dashboard.exa.ai/api-keys"))
                                                )
                                            }
                                        })
                                    }
                                    PrimaryButton(
                                        text = if (exaChecking) "Перевіряю…" else "Підключити Exa",
                                        onClick = { submitExa() },
                                        enabled = exaInput.isNotBlank() && !exaChecking
                                    )
                                    if (exaChecking) {
                                        OnboardingStatusText("Перевіряю ключ Exa…", ok = false, muted = true)
                                    } else if (exaMessage.isNotBlank()) {
                                        OnboardingStatusText(exaMessage, ok = false)
                                    }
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
                            onAllow = onBatteryClick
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

            val stepHasInput = when (step) {
                1 -> connected
                2 -> exaSaved || exaInput.isNotBlank()
                3 -> hasOverlay
                4 -> batteryOk
                else -> true
            }
            when (step) {
                0 -> PrimaryButton("Продовжити", { step = 1 })
                1, 2, 3, 4 -> PrimaryButton(
                    text = when {
                        step == 2 && exaChecking -> "Перевіряю…"
                        stepHasInput -> "Далі"
                        else -> "Пропустити"
                    },
                    enabled = !(step == 2 && exaChecking),
                    onClick = {
                        if (step == 2 && !exaSaved && exaInput.isNotBlank()) {
                            submitExa { step += 1 }
                        } else {
                            step += 1
                        }
                    }
                )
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
