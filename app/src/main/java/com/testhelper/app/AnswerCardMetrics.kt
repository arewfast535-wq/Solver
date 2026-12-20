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
    /** Gap between the drag/close header and the answer text. */
    val headerGapDp: Float,
    val closeSizeDp: Float,
    val handleWidthDp: Float,
    val handleHeightDp: Float,
    val letterTextSp: Float,
    val answerTextSp: Float,
    val bodyTextSp: Float,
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
                topPaddingDp = 15f,
                bottomPaddingDp = 17f,
                headerGapDp = 6f,
                closeSizeDp = 34f,
                handleWidthDp = 46f,
                handleHeightDp = 6f,
                letterTextSp = 25f,
                answerTextSp = 19f,
                bodyTextSp = 13.5f,
                verifyTextSp = 14f,
                minLetterWidthDp = 176f,
                minTextWidthDp = 204f,
                maxWidthDp = 344f,
                elevationDp = 12f
            )
            NORMAL -> AnswerCardMetrics(
                cornerRadiusDp = 22f,
                horizontalPaddingDp = 17f,
                topPaddingDp = 13f,
                bottomPaddingDp = 15f,
                headerGapDp = 5f,
                closeSizeDp = 30f,
                handleWidthDp = 40f,
                handleHeightDp = 5f,
                letterTextSp = 22f,
                answerTextSp = 17f,
                bodyTextSp = 12f,
                verifyTextSp = 13f,
                minLetterWidthDp = 150f,
                minTextWidthDp = 176f,
                maxWidthDp = 300f,
                elevationDp = 10f
            )
            // Default (and the fallback for unknown saved values).
            else -> AnswerCardMetrics(
                cornerRadiusDp = 17f,
                horizontalPaddingDp = 12f,
                topPaddingDp = 8f,
                bottomPaddingDp = 10f,
                headerGapDp = 4f,
                closeSizeDp = 24f,
                handleWidthDp = 28f,
                handleHeightDp = 4f,
                letterTextSp = 21f,
                answerTextSp = 15f,
                bodyTextSp = 11.5f,
                verifyTextSp = 12f,
                minLetterWidthDp = 104f,
                minTextWidthDp = 136f,
                maxWidthDp = 264f,
                elevationDp = 6f
            )
        }
    }
}
