package com.testhelper.app

enum class AssistMode(val title: String, val description: String, val badge: String?) {
    FAST("Швидкий", "Найшвидша відповідь", "старт"),
    BALANCED("Збалансований", "Баланс швидкості", "популярний"),
    AUTO("Авто", "Підбирає сам", "auto"),
    MAX("Максимальний", "Максимум точності", "max")
}

data class BoxNorm(
    val x: Int,
    val y: Int,
    val w: Int,
    val h: Int
) {
    fun clamped(): BoxNorm {
        val cx = x.coerceIn(0, 970)
        val cy = y.coerceIn(0, 970)
        val cw = w.coerceIn(24, 1000 - cx)
        val ch = h.coerceIn(18, 1000 - cy)
        return BoxNorm(cx, cy, cw, ch)
    }
}

data class CorrectAnswer(
    val text: String,
    val box: BoxNorm?,
    /** True when this answer must be typed into a text field on screen. */
    val isInput: Boolean = false,
    /** Option label as shown on screen (А/Б/В/Г or A/B/C/D), empty for typed answers. */
    val letter: String = "",
    /**
     * The model returned only an order letter on a page without visible
     * labels, so the text was filled from the option by position. Such an
     * answer is worth a careful second pass before caching it.
     */
    val textInferred: Boolean = false
)

data class AnalysisResult(
    val question: String = "",
    /** Normalized box around the question text, used to keep the answer card off it. */
    val questionBox: BoxNorm? = null,
    val answers: List<CorrectAnswer> = emptyList(),
    /** Every visible option text in order (for answer auditing in stats). */
    val options: List<String> = emptyList(),
    /**
     * False when the page shows plain options without letters/numbers
     * (e.g. vseosvita radio rows); the letter is then only an order position
     * and the answer text should be shown next to it.
     */
    val labelsVisible: Boolean = true,
    val explanation: String = "",
    val confidence: Double = 0.0,
    val needsSearch: Boolean = false,
    val searchQuery: String = "",
    /**
     * Deterministic self-check of the parsed answer (empty when consistent,
     * comma-separated otherwise): "text_no_option" — the answer text names no
     * option; "letter_text_mismatch" — the letter points at a different option
     * than the text; "single_answer_multiple" / "multi_answer_missing" /
     * "answers_count_mismatch" — the number of chosen options contradicts the
     * question wording; "solution_letter_mismatch" / "solution_sign_mismatch"
     * — the solution/explanation contradicts the chosen answer. Such an answer
     * is worth an independent second pass even when the model claims
     * confidence 1.0 and is never cached.
     */
    val answerIssue: String = ""
)

data class VideoResult(
    val letter: String = "",
    val text: String = "",
    val confidence: Double = 0.0,
    val question: String = "",
    val explanation: String = ""
)

data class HistoryItem(
    val timeMs: Long,
    val question: String,
    val answer: String,
    val explanation: String
)
