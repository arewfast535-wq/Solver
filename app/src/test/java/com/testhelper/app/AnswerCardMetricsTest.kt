package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AnswerCardMetricsTest {

    @Test
    fun compactIsTheDefaultAndUnknownValuesFallBackToIt() {
        val compact = AnswerCardMetrics.forSize(AnswerCardMetrics.COMPACT)
        assertEquals(compact, AnswerCardMetrics.forSize("huge"))
        assertEquals(compact, AnswerCardMetrics.forSize(""))
    }

    @Test
    fun sizesGrowFromCompactToLarge() {
        val compact = AnswerCardMetrics.forSize(AnswerCardMetrics.COMPACT)
        val normal = AnswerCardMetrics.forSize(AnswerCardMetrics.NORMAL)
        val large = AnswerCardMetrics.forSize(AnswerCardMetrics.LARGE)

        listOf(
            compact.minLetterWidthDp to normal.minLetterWidthDp,
            normal.minLetterWidthDp to large.minLetterWidthDp,
            compact.maxWidthDp to normal.maxWidthDp,
            normal.maxWidthDp to large.maxWidthDp,
            compact.letterTextSp to normal.letterTextSp,
            normal.letterTextSp to large.letterTextSp,
            compact.answerTextSp to normal.answerTextSp,
            normal.answerTextSp to large.answerTextSp,
            compact.secondaryTextSp to normal.secondaryTextSp,
            normal.secondaryTextSp to large.secondaryTextSp,
            compact.detailTextSp to normal.detailTextSp,
            normal.detailTextSp to large.detailTextSp,
            compact.closeSizeDp to normal.closeSizeDp,
            normal.closeSizeDp to large.closeSizeDp,
            compact.brandSizeDp to normal.brandSizeDp,
            normal.brandSizeDp to large.brandSizeDp
        ).forEach { (smaller, bigger) ->
            assertTrue("expected $smaller < $bigger", smaller < bigger)
        }
    }

    @Test
    fun compactCardIsMuchSmallerThanTheOldDefault() {
        val compact = AnswerCardMetrics.forSize(AnswerCardMetrics.COMPACT)
        // The old card had a 150 dp minimum width, 17 dp side padding and a
        // separate 40x5 handle bar above a 30 dp close row.
        assertTrue(compact.minLetterWidthDp <= 110f)
        assertTrue(compact.horizontalPaddingDp <= 15f)
        assertTrue(compact.closeSizeDp <= 20f)
        // The letter stays the focal point even in the smallest card.
        assertTrue(compact.letterTextSp >= 26f)
        assertTrue(compact.letterTextSp > compact.answerTextSp)
        assertTrue(compact.answerTextSp > compact.secondaryTextSp)
        assertTrue(compact.secondaryTextSp > compact.detailTextSp)
    }

    @Test
    fun allMetricsArePositive() {
        listOf(
            AnswerCardMetrics.COMPACT,
            AnswerCardMetrics.NORMAL,
            AnswerCardMetrics.LARGE
        ).map(AnswerCardMetrics::forSize).forEach { m ->
            listOf(
                m.cornerRadiusDp,
                m.horizontalPaddingDp,
                m.topPaddingDp,
                m.bottomPaddingDp,
                m.headerGapDp,
                m.closeSizeDp,
                m.brandSizeDp,
                m.letterTextSp,
                m.answerTextSp,
                m.secondaryTextSp,
                m.detailTextSp,
                m.verifyTextSp,
                m.minLetterWidthDp,
                m.minTextWidthDp,
                m.maxWidthDp,
                m.elevationDp
            ).forEach { assertTrue("metric must be > 0, was $it", it > 0f) }
            assertTrue(m.minLetterWidthDp <= m.minTextWidthDp)
            assertTrue(m.minTextWidthDp < m.maxWidthDp)
            // The header row (star + close) must fit into the narrowest card.
            assertTrue(m.minLetterWidthDp > m.brandSizeDp + m.closeSizeDp + m.horizontalPaddingDp * 2f)
        }
    }
}
