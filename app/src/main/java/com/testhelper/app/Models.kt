package com.testhelper.app

enum class AssistMode(val title: String, val description: String, val badge: String?) {
    FAST("Швидкий", "За кілька секунд", "старт"),
    BALANCED("Збалансований", "Баланс швидкості", "популярний"),
    AUTO("Авто", "Підбирає режим сама", "auto"),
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
    val letter: String = ""
)

data class AnalysisResult(
    val question: String = "",
    /** Normalized box around the question text, used to keep the answer card off it. */
    val questionBox: BoxNorm? = null,
    val answers: List<CorrectAnswer> = emptyList(),
    /** Every visible option text in order (for answer auditing in stats). */
    val options: List<String> = emptyList(),
    val explanation: String = "",
    val confidence: Double = 0.0,
    val needsSearch: Boolean = false,
    val searchQuery: String = ""
)

data class VideoResult(
    val letter: String = "",
    val text: String = "",
    val confidence: Double = 0.0,
    val question: String = "",
    val explanation: String = ""
)

data class PrepItem(
    val question: String,
    val letter: String,
    val text: String,
    val explanation: String = ""
)

data class HistoryItem(
    val timeMs: Long,
    val question: String,
    val answer: String,
    val explanation: String
)
