package com.testhelper.app

/**
 * Visual metrics for the floating answer card. The card is compact by
 * default: a single letter should not cover a big part of the test. The
 * user can pick a bigger window in settings («Розмір вікна»).
 */
data class AnswerCardMetrics(
    val cornerRadiusDp: Float,
    val horizontalPaddingDp: Float,
    val topPaddingDp: Float,
    val bottomPaddingDp: Float,
    /** Gap between the brand/close header row and the answer letter. */
    val headerGapDp: Float,
    /** Subtle circular close button at the right of the header. */
    val closeSizeDp: Float,
    /** Small accent star brand mark at the left of the header. */
    val brandSizeDp: Float,
    /** Big answer letter(s) in «Літера» / «Разом» modes. */
    val letterTextSp: Float,
    /** Main answer text when there are no visible option letters. */
    val answerTextSp: Float,
    /** Option text under the letter («Разом» and unlabeled pages). */
    val secondaryTextSp: Float,
    /** Explanation line under the answer. */
    val detailTextSp: Float,
    val verifyTextSp: Float,
    val minLetterWidthDp: Float,
    val minTextWidthDp: Float,
    val maxWidthDp: Float,
    val elevationDp: Float
) {
    companion object {
        const val COMPACT = "compact"
        const val NORMAL = "normal"
        const val LARGE = "large"

        fun forSize(size: String): AnswerCardMetrics = when (size) {
            LARGE -> AnswerCardMetrics(
                cornerRadiusDp = 26f,
                horizontalPaddingDp = 20f,
                topPaddingDp = 13f,
                bottomPaddingDp = 16f,
                headerGapDp = 5f,
                closeSizeDp = 28f,
                brandSizeDp = 15f,
                letterTextSp = 34f,
                answerTextSp = 19f,
                secondaryTextSp = 15.5f,
                detailTextSp = 13.5f,
                verifyTextSp = 14f,
                minLetterWidthDp = 164f,
                minTextWidthDp = 200f,
                maxWidthDp = 344f,
                elevationDp = 12f
            )
            NORMAL -> AnswerCardMetrics(
                cornerRadiusDp = 22f,
                horizontalPaddingDp = 17f,
                topPaddingDp = 11f,
                bottomPaddingDp = 14f,
                headerGapDp = 4f,
                closeSizeDp = 24f,
                brandSizeDp = 13f,
                letterTextSp = 30f,
                answerTextSp = 17f,
                secondaryTextSp = 14f,
                detailTextSp = 12f,
                verifyTextSp = 13f,
                minLetterWidthDp = 136f,
                minTextWidthDp = 172f,
                maxWidthDp = 300f,
                elevationDp = 10f
            )
            // Default (and the fallback for unknown saved values).
            else -> AnswerCardMetrics(
                cornerRadiusDp = 18f,
                horizontalPaddingDp = 14f,
                topPaddingDp = 8f,
                bottomPaddingDp = 10f,
                headerGapDp = 3f,
                closeSizeDp = 18f,
                brandSizeDp = 10f,
                letterTextSp = 28f,
                answerTextSp = 15f,
                secondaryTextSp = 12.5f,
                detailTextSp = 11f,
                verifyTextSp = 11.5f,
                minLetterWidthDp = 96f,
                minTextWidthDp = 136f,
                maxWidthDp = 264f,
                elevationDp = 8f
            )
        }
    }
}
