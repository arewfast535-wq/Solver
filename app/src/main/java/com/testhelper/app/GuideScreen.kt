package com.testhelper.app

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private fun providerGuideMark(id: String): String = when (id) {
    "gemini" -> "G"
    "groq" -> "Q"
    "openrouter" -> "O"
    else -> "+"
}

private fun providerSteps(id: String): List<String> = when (id) {
    "gemini" -> listOf(
        "Відкрийте Google AI Studio і увійдіть у свій Google-акаунт.",
        "Натисніть «Create API key» (або «Створити ключ»).",
        "Виберіть наявний проєкт або створіть новий.",
        "Скопіюйте ключ, який починається на AIza…"
    )
    "groq" -> listOf(
        "Відкрийте Groq Console і увійдіть або зареєструйтеся.",
        "Перейдіть у розділ API Keys і натисніть «Create API Key».",
        "Введіть назву (наприклад, Solver) і скопіюйте ключ gsk_…"
    )
    "openrouter" -> listOf(
        "Відкрийте OpenRouter і увійдіть або зареєструйтеся.",
        "Перейдіть у розділ Keys і натисніть «Create Key».",
        "Вкажіть назву й скопіюйте ключ sk-or-…"
    )
    else -> listOf(
        "Увійдіть у кабінет вашого API-провайдера.",
        "Створіть API-ключ і скопіюйте його.",
        "Знайдіть Base URL (починається з https://) і точний ID моделі."
    )
}

private val commonGuideSteps = listOf(
    "Поверніться в Solver і відкрийте «Налаштування» → «API-ключ і модель».",
    "Виберіть провайдера, вставте ключ у поле «Додати ключ» і натисніть «Додати ключ».",
    "Натисніть «Перевірити ключ» — зʼявиться «Ключ працює…»."
)

private val exaGuideSteps = listOf(
    "Відкрийте dashboard.exa.ai/api-keys і створіть ключ.",
    "Скопіюйте ключ.",
    "У Solver відкрийте «Налаштування» → «API-ключ і модель» → «Пошук в інтернеті (Exa)».",
    "Вставте ключ, натисніть «Зберегти ключ» і увімкніть «Використовувати Exa»."
)

private val onboardingExaGuideSteps = listOf(
    "Відкрийте dashboard.exa.ai/api-keys і створіть ключ.",
    "Скопіюйте ключ.",
    "Поверніться в Solver, вставте ключ у поле «Ключ Exa» і натисніть «Підключити Exa»."
)

/**
 * Which parts of the guide to show. Onboarding step 2/6 only needs the main
 * provider key steps (Exa is not introduced yet), while step 3/6 shows only
 * the Exa instructions. Settings/OwnKey keep the complete guide.
 */
internal enum class GuideMode { ALL, MAIN_KEY, EXA }

@Composable
private fun GuideStep(number: Int, text: String) {
    val p = LocalPalette.current
    Row(verticalAlignment = Alignment.Top) {
        Box(
            Modifier
                .size(26.dp)
                .clip(CircleShape)
                .background(p.accentSoft),
            contentAlignment = Alignment.Center
        ) {
            Text("$number", fontSize = 11.5.sp, fontWeight = FontWeight.Bold, color = p.accentDeep)
        }
        Spacer(Modifier.width(11.dp))
        Text(
            text,
            fontSize = 13.5.sp,
            lineHeight = 19.sp,
            color = p.body,
            modifier = Modifier.weight(1f).padding(top = 2.dp)
        )
    }
}

@Composable
internal fun GuideScreen(mode: GuideMode = GuideMode.ALL, onBack: () -> Unit) {
    val p = LocalPalette.current
    val context = LocalContext.current
    var provider by remember { mutableStateOf("gemini") }
    val preset = OwnProviders.byId(provider)
    val steps = providerSteps(provider) + commonGuideSteps
    val showProviderGuide = mode != GuideMode.EXA
    val showExaGuide = mode != GuideMode.MAIN_KEY
    val exaSteps = if (mode == GuideMode.EXA) onboardingExaGuideSteps else exaGuideSteps

    fun openUrl(url: String) {
        runCatching {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        }
    }

    Box(Modifier.fillMaxWidth().navigationBarsPadding()) {
    ScreenColumn {
        ScreenHeader(
            title = "Довідка",
            subtitle = if (mode == GuideMode.EXA) {
                "Як отримати ключ Exa і підключити його в Solver"
            } else {
                "Як отримати API-ключ і підключити його в Solver"
            },
            onBack = onBack
        )

        if (showProviderGuide) {
        AppCard(padding = 16.dp, spacing = 12.dp) {
            Text("Провайдер", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = p.muted)
            OwnProviders.presets.chunked(2).forEach { rowItems ->
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    rowItems.forEach { item ->
                        SelectableCard(
                            selected = provider == item.id,
                            onClick = { provider = item.id },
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
                                        providerGuideMark(item.id),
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
                                    maxLines = 1
                                )
                            }
                        }
                    }
                }
            }
        }

        AppCard(padding = 16.dp, spacing = 14.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Покрокова інструкція",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink,
                    modifier = Modifier.weight(1f)
                )
                Box(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(p.accentSoft)
                        .padding(horizontal = 9.dp, vertical = 4.dp)
                ) {
                    Text(preset.label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = p.accentDeep)
                }
            }
            steps.forEachIndexed { index, text ->
                GuideStep(number = index + 1, text = text)
            }
            if (preset.keyUrl.isNotBlank()) {
                PrimaryButton("Відкрити сайт і створити ключ", onClick = { openUrl(preset.keyUrl) })
            }
            Text(
                "Ключ зберігається лише на цьому телефоні.",
                fontSize = 11.5.sp,
                color = p.muted
            )
        }
        }

        if (showExaGuide) {
        AppCard(padding = 16.dp, spacing = 14.dp) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Пошук Exa",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = p.ink,
                    modifier = Modifier.weight(1f)
                )
                Box(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(p.soft)
                        .padding(horizontal = 9.dp, vertical = 4.dp)
                ) {
                    Text("Необовʼязково", fontSize = 11.sp, fontWeight = FontWeight.Medium, color = p.muted)
                }
            }
            Text(
                "Exa перевіряє відповіді через пошук в інтернеті — менше помилок.",
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
                color = p.muted
            )
            exaSteps.forEachIndexed { index, text ->
                GuideStep(number = index + 1, text = text)
            }
            SecondaryButton(
                text = "Відкрити Exa",
                onClick = { openUrl("https://dashboard.exa.ai/api-keys") }
            )
        }
        }

        Spacer(Modifier.height(4.dp))
    }
    }
}

/** Small compact guide entry row reused inside Settings and OwnKeyScreen. */
@Composable
internal fun GuideEntryCard(
    subtitle: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val p = LocalPalette.current
    AppCard(modifier = modifier, onClick = onClick, padding = 14.dp, spacing = 0.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(11.dp))
                    .background(p.accentSoft),
                contentAlignment = Alignment.Center
            ) {
                Text("?", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = p.accentDeep)
            }
            Spacer(Modifier.width(11.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text("Як отримати ключ", fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink)
                Text(subtitle, fontSize = 11.5.sp, lineHeight = 15.sp, color = p.muted)
            }
            Spacer(Modifier.width(8.dp))
            Text("›", fontSize = 18.sp, color = p.faint)
        }
    }
}
