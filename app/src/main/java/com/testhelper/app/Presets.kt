package com.testhelper.app

data class PresetAnswer(
    /** Alternative token sets; a set matches when all its tokens are present. */
    val alternatives: List<List<String>>,
    val letter: String,
    val text: String
)

/**
 * Ready-made answer[s] for the algebra test used when filming.
 * Matched against the question text transcribed by the model from the
 * screenshot (normalized), so transcription variants still hit.
 */
object PresetAnswers {

    val algebra8: List<PresetAnswer> = if (!BuildConfig.VIDEO_SECTION) {
        emptyList()
    } else listOf(
        // Q1: 2^4 · 2^-3 = 2
        PresetAnswer(listOf(listOf("2^4", "2^-3")), "B", "2"),
        // Q2: 3^-2 = 1/9
        PresetAnswer(listOf(listOf("3^-2")), "D", "1/9"),
        // Q3: (1/5)^-2 = 25
        PresetAnswer(listOf(listOf("(1/5)^-2")), "F", "25"),
        // Q4: (alpha^5)^-4 = alpha^-20
        PresetAnswer(
            listOf(listOf("(α^5)^-4"), listOf("(a^5)^-4")),
            "C", "α^-20"
        ),
        // Q5: (alpha^-7)^-2 * alpha^2 * (alpha^5)^-3 = alpha^1
        PresetAnswer(
            listOf(
                listOf("α^-7", "α^2", "α^5"),
                listOf("a^-7", "a^2", "a^5")
            ),
            "D", "α"
        ),
        // Q6: b^5 : b^-3 = b^8
        PresetAnswer(listOf(listOf("b^5", "b^-3")), "A", "b^8"),
        // Q7: x^6 : x^-2 = x^8
        PresetAnswer(listOf(listOf("x^6", "x^-2")), "A", "x^8"),
        // Q8: 5^0 + (-2)^-3 = 1 - 1/8 = 7/8
        PresetAnswer(
            listOf(
                listOf("5^0", "(-2)^-3"),
                listOf("5^0", "2^-3")
            ),
            "A", "7/8"
        )
    )

    fun normalize(raw: String): String {
        val sb = StringBuilder()
        // After a superscript minus we already emitted "^-", so the
        // following superscript digit must not add another '^'.
        var afterSupMinus = false
        for (ch in raw.lowercase()) {
            when (ch) {
                '⁰' -> { sb.append(if (afterSupMinus) "0" else "^0"); afterSupMinus = false }
                '¹' -> { sb.append(if (afterSupMinus) "1" else "^1"); afterSupMinus = false }
                '²' -> { sb.append(if (afterSupMinus) "2" else "^2"); afterSupMinus = false }
                '³' -> { sb.append(if (afterSupMinus) "3" else "^3"); afterSupMinus = false }
                '⁴' -> { sb.append(if (afterSupMinus) "4" else "^4"); afterSupMinus = false }
                '⁵' -> { sb.append(if (afterSupMinus) "5" else "^5"); afterSupMinus = false }
                '⁶' -> { sb.append(if (afterSupMinus) "6" else "^6"); afterSupMinus = false }
                '⁷' -> { sb.append(if (afterSupMinus) "7" else "^7"); afterSupMinus = false }
                '⁸' -> { sb.append(if (afterSupMinus) "8" else "^8"); afterSupMinus = false }
                '⁹' -> { sb.append(if (afterSupMinus) "9" else "^9"); afterSupMinus = false }
                '⁻' -> { sb.append("^-"); afterSupMinus = true }
                '−', '–', '-' -> { sb.append('-'); afterSupMinus = false }
                '·', '×', '*' -> { sb.append('*'); afterSupMinus = false }
                ' ', '\t', '\n', '=', ':', '?', '.', ',' -> {
                    // separators are dropped by normalization
                    afterSupMinus = false
                }
                else -> { sb.append(ch); afterSupMinus = false }
            }
        }
        return sb.toString()
    }

    fun match(question: String): PresetAnswer? {
        if (question.isBlank()) return null
        val q = normalize(question)
        if (q.isBlank()) return null
        for (preset in algebra8) {
            val hit = preset.alternatives.any { alt ->
                alt.all { token -> q.contains(normalize(token)) }
            }
            if (hit) return preset
        }
        return null
    }
}
