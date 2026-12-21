package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Test

class OverlayStyleTest {

    @Test
    fun darkenKeepsAlphaAndDarkensRgb() {
        val base = 0xCC808080.toInt()
        val dark = darkenArgb(base, 0.25f)
        assertEquals(0xCC, (dark ushr 24) and 0xFF)
        assertEquals(0x60, (dark shr 16) and 0xFF)
        assertEquals(0x60, (dark shr 8) and 0xFF)
        assertEquals(0x60, dark and 0xFF)
    }

    @Test
    fun withAlphaReplacesOnlyAlphaChannel() {
        val base = 0xFF123456.toInt()
        assertEquals(0x80123456.toInt(), withAlphaArgb(base, 0.5f))
        assertEquals(0xFF123456.toInt(), withAlphaArgb(base, 1f))
        assertEquals(0x00123456, withAlphaArgb(base, 0f))
    }
}
