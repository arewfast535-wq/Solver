package com.testhelper.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OnboardingStateTest {

    @Test
    fun freshInstallIsNotTreatedAsLegacy() {
        assertFalse(OnboardingState.looksLikeExistingInstall(emptySet()))
    }

    @Test
    fun anyExistingPreferenceMarksAnOlderInstall() {
        assertTrue(OnboardingState.looksLikeExistingInstall(setOf("install_id")))
        assertTrue(OnboardingState.looksLikeExistingInstall(setOf("launch_count")))
        assertTrue(OnboardingState.looksLikeExistingInstall(setOf("own_keys_openrouter")))
        assertTrue(OnboardingState.looksLikeExistingInstall(setOf("something_from_an_old_build")))
    }

    @Test
    fun keyCheckSuccessDetectionMatchesExistingMessages() {
        assertTrue(ownKeyCheckLooksOk("Готово"))
        assertTrue(ownKeyCheckLooksOk("Ключ працює й модель підключена"))
        assertFalse(ownKeyCheckLooksOk("Ключ працює, але модель не підходить"))
        assertFalse(ownKeyCheckLooksOk("Не вдалося перевірити ключ"))
        assertFalse(ownKeyCheckLooksOk("Цей код уже використано."))
        assertFalse(ownKeyCheckLooksOk("Додано ключів: 1"))
    }
}
