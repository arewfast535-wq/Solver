package com.testhelper.app

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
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
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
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
    "gemini" -> "Безкоштовний ключ · добре читає скріншоти"
    "groq" -> "Швидкі безкоштовні моделі"
    "openrouter" -> "Багато моделей · безкоштовний ліміт"
    else -> "Будь-який OpenAI-сумісний API"
}

private fun batteryExplanation(isXiaomi: Boolean, isSamsung: Boolean): String = when {
    isXiaomi -> "Щоб система не вимикала помічника під час тесту, дозвольте автозапуск і роботу без обмежень."
    isSamsung -> "Щоб система не вимикала помічника під час тесту, оберіть «Необмежено» для батареї."
    else -> "Дозвольте роботу у фоні, щоб система не зупиняла помічника під час тесту."
}

@Composable
private fun OnboardingFeatureRow(title: String, subtitle: String) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.Top) {
        Box(
            Modifier
                .padding(top = 6.dp)
                .size(6.dp)
                .clip(CircleShape)
                .background(p.accent)
        )
        Spacer(Modifier.width(12.dp))
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            Text(subtitle, fontSize = 12.5.sp, lineHeight = 17.sp, color = p.muted)
        }
    }
}

@Composable
private fun ProgressDots(step: Int, total: Int) {
    val p = LocalPalette.current
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        repeat(total) { index ->
            Box(
                Modifier
                    .height(6.dp)
                    .width(if (index == step) 20.dp else 6.dp)
                    .clip(RoundedCornerShape(50))
                    .background(
                        when {
                            index == step -> p.accentFill
                            index < step -> p.accent.copy(alpha = 0.45f)
                            else -> p.stroke
                        }
                    )
            )
        }
    }
}

@Composable
private fun ReadyRow(title: String, value: String, done: Boolean) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        StatusMark(done)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(title, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
            Text(
                value,
                fontSize = 12.sp,
                color = if (done) p.muted else p.warning,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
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
    val totalSteps = 5

    var provider by remember { mutableStateOf(SettingsStore.ownProvider) }
    var keys by remember { mutableStateOf(SettingsStore.ownKeys(provider)) }
    var newKey by remember { mutableStateOf("") }
    var model by remember { mutableStateOf(SettingsStore.ownModel(provider)) }
    var base by remember { mutableStateOf(SettingsStore.ownBaseUrl(provider)) }
    var showNewKey by remember { mutableStateOf(false) }
    var checkMessage by remember { mutableStateOf("") }
    var checking by remember { mutableStateOf(false) }
    var promoBusy by remember { mutableStateOf(false) }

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

    BackHandler(enabled = step > 0) {
        step -= 1
    }

    Box(
        Modifier
            .fillMaxSize()
            .background(p.bg)
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 12.dp)
        ) {
            Box(Modifier.fillMaxWidth().height(44.dp)) {
                if (step > 0) {
                    BackButton(onClick = { step -= 1 })
                }
                Box(Modifier.align(Alignment.Center)) {
                    ProgressDots(step = step, total = totalSteps)
                }
                if (step in 1 until totalSteps - 1) {
                    TextButton(
                        onClick = onFinish,
                        modifier = Modifier.align(Alignment.CenterEnd)
                    ) {
                        Text("Пропустити", fontSize = 13.sp, color = p.muted)
                    }
                }
            }

            Column(
                Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(top = 18.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                when (step) {
                    0 -> {
                        Column(
                            Modifier.fillMaxWidth().padding(top = 22.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            LogoBox(72)
                            Spacer(Modifier.height(8.dp))
                            Text("Solver", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                            Text(
                                "Відповіді на тести — з екрана, у кілька дотиків.",
                                fontSize = 14.5.sp,
                                lineHeight = 20.sp,
                                color = p.muted,
                                textAlign = TextAlign.Center
                            )
                        }
                        AppCard(spacing = 14.dp) {
                            OnboardingFeatureRow("Кнопка поверх тесту", "Натискаєте кнопку — бачите відповідь.")
                            OnboardingFeatureRow("Свій ключ або доступ", "Gemini, Groq чи OpenRouter — безкоштовно.")
                            OnboardingFeatureRow("Приватність", "Ключ зберігається лише на телефоні.")
                        }
                    }

                    1 -> {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("Підключіть доступ", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                            Text(
                                "Виберіть провайдера й додайте свій API-ключ.",
                                fontSize = 13.5.sp,
                                lineHeight = 19.sp,
                                color = p.muted
                            )
                        }
                        if (connected) {
                            AppCard(padding = 14.dp) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    StatusMark(done = true, size = 26.dp)
                                    Spacer(Modifier.width(10.dp))
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                        Text(
                                            if (cfgNow != null) "Ключ додано" else "Доступ активовано",
                                            fontSize = 13.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            color = p.ink
                                        )
                                        Text(
                                            if (cfgNow != null) {
                                                cfgNow.label + " · " + cfgNow.model
                                            } else {
                                                "Можна користуватися Solver"
                                            },
                                            fontSize = 11.5.sp,
                                            color = p.muted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                }
                            }
                        }
                        AppCard {
                            Text("Провайдер", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.body)
                            OwnProviders.presets.chunked(2).forEach { rowItems ->
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                    rowItems.forEach { item ->
                                        ChoiceChip(
                                            label = item.label,
                                            selected = provider == item.id,
                                            onClick = { selectProvider(item.id) },
                                            modifier = Modifier.weight(1f)
                                        )
                                    }
                                    if (rowItems.size == 1) Spacer(Modifier.weight(1f))
                                }
                            }
                            Text(providerShortNote(preset.id), fontSize = 12.sp, lineHeight = 16.sp, color = p.muted)
                            if (preset.keyUrl.isNotBlank()) {
                                TextButton(
                                    onClick = {
                                        runCatching {
                                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(preset.keyUrl)))
                                        }
                                    },
                                    contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)
                                ) {
                                    Text("Отримати ключ у ${preset.label}", fontSize = 13.sp, color = p.accent)
                                }
                            }
                        }
                        if (custom) {
                            AppCard {
                                Text("Свій провайдер", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                                AppTextField(
                                    value = model,
                                    onValueChange = {
                                        model = it
                                        SettingsStore.setOwnModel(provider, it)
                                        edited()
                                    },
                                    label = "ID моделі",
                                    placeholder = "наприклад, gpt-4o-mini або deepseek-chat"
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
                        AppCard {
                            Text("Ключ", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                            if (keys.isNotEmpty()) {
                                Text(
                                    if (keys.size == 1) "Додано: ${OwnProviders.maskKey(keys.first())}"
                                    else "Додано ключів: ${keys.size}",
                                    fontSize = 12.sp,
                                    color = p.muted
                                )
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
                                TextButton(
                                    onClick = { testKey() },
                                    contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)
                                ) {
                                    Text("Перевірити ключ", fontSize = 13.sp, color = p.accent)
                                }
                            }
                        }
                    }

                    2 -> {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("Показ поверх вікон", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                            Text(
                                "Щоб кнопка була видна на екрані тесту, дозвольте Solver показуватися поверх інших застосунків.",
                                fontSize = 13.5.sp,
                                lineHeight = 19.sp,
                                color = p.muted
                            )
                        }
                        AppCard {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                StatusMark(done = hasOverlay)
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        if (hasOverlay) "Дозвіл надано" else "Дозвіл не надано",
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = p.ink
                                    )
                                    Text(
                                        if (hasOverlay) {
                                            "Кнопка зʼявлятиметься на екрані тесту."
                                        } else {
                                            "У списку знайдіть Solver і ввімкніть перемикач."
                                        },
                                        fontSize = 12.sp,
                                        lineHeight = 16.sp,
                                        color = p.muted
                                    )
                                }
                            }
                            if (!hasOverlay) {
                                PrimaryButton("Дозволити", onOpenOverlay)
                            }
                        }
                    }

                    3 -> {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("Робота у фоні", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                            Text(
                                batteryExplanation(isXiaomi, isSamsung),
                                fontSize = 13.5.sp,
                                lineHeight = 19.sp,
                                color = p.muted
                            )
                        }
                        AppCard {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                StatusMark(done = batteryOk)
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        if (batteryOk) "Дозвіл надано" else "Дозвіл не надано",
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = p.ink
                                    )
                                    Text(
                                        if (batteryOk) {
                                            "Система не вимикатиме помічника."
                                        } else {
                                            "Відкрийте налаштування й дозвольте роботу без обмежень."
                                        },
                                        fontSize = 12.sp,
                                        lineHeight = 16.sp,
                                        color = p.muted
                                    )
                                }
                            }
                            if (!batteryOk) {
                                PrimaryButton("Дозволити", onBatteryClick)
                            }
                        }
                        if (isXiaomi) {
                            TextButton(
                                onClick = onBatteryClick,
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)
                            ) {
                                Text("Як дозволити на Xiaomi", fontSize = 13.sp, color = p.accent)
                            }
                        }
                    }

                    else -> {
                        Column(
                            Modifier.fillMaxWidth().padding(top = 10.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            StatusMark(done = connected, size = 52.dp)
                            Spacer(Modifier.height(4.dp))
                            Text("Все готово", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = p.ink)
                            Text(
                                if (connected) "Залишився один крок — запустити помічника." else "Ви можете додати ключ пізніше.",
                                fontSize = 13.5.sp,
                                lineHeight = 19.sp,
                                color = p.muted,
                                textAlign = TextAlign.Center
                            )
                        }
                        AppCard(spacing = 14.dp) {
                            ReadyRow(
                                title = "Доступ",
                                value = when {
                                    cfgNow != null -> cfgNow.label + " · " + cfgNow.model
                                    premiumActive -> "Активовано"
                                    else -> "Ключ не додано"
                                },
                                done = connected
                            )
                            HorizontalDivider(color = p.stroke)
                            ReadyRow(
                                title = "Поверх вікон",
                                value = if (hasOverlay) "Дозволено" else "Ще не дозволено",
                                done = hasOverlay
                            )
                            HorizontalDivider(color = p.stroke)
                            ReadyRow(
                                title = "Робота у фоні",
                                value = if (batteryOk) "Дозволено" else "Можна дозволити пізніше",
                                done = batteryOk
                            )
                        }
                        Text(
                            "Під час запуску система запитає доступ до екрана. На Android 14+ у полі «Діапазон» виберіть «Показати весь екран».",
                            fontSize = 12.sp,
                            lineHeight = 17.sp,
                            color = p.muted
                        )
                    }
                }
            }

            when (step) {
                0 -> PrimaryButton("Почати", { step = 1 })
                1 -> {
                    PrimaryButton("Далі", { step = 2 }, enabled = connected)
                    Spacer(Modifier.height(8.dp))
                    if (!connected) {
                        TextButton(
                            onClick = { step = 2 },
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text("Налаштувати пізніше", fontSize = 13.sp, color = p.muted)
                        }
                    }
                }
                2, 3 -> PrimaryButton("Далі", { step += 1 })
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
                        androidx.compose.material3.OutlinedButton(
                            onClick = onFinish,
                            modifier = Modifier.fillMaxWidth().height(50.dp),
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = p.body)
                        ) {
                            Text("На головну", fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }
    }
}
