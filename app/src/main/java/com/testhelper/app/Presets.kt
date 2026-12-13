package com.testhelper.app

data class PresetAnswer(
    /** Alternative token sets; a set matches when all its tokens are present. */
    val alternatives: List<List<String>>,
    val letter: String,
    val text: String
)

/**
 * Ready-made answers for the English test used when filming.
 * Matched against the question text transcribed by the model from the
 * screenshot (normalized), so transcription variants still hit.
 * In scripted filming mode they are shown strictly by tap order.
 */
object PresetAnswers {

    val filming8: List<PresetAnswer> = if (!BuildConfig.VIDEO_SECTION) {
        emptyList()
    } else listOf(
        // Q1: There isn't ______ crime in my neighbourhood. -> much
        PresetAnswer(listOf(listOf("crime", "neighbourhood")), "B", "much"),
        // Q2: My sister and I are having ______ arguments at the moment. -> many
        PresetAnswer(listOf(listOf("sister", "arguments")), "B", "many"),
        // Q3: We did ______ sightseeing on holiday, but we mainly relaxed... -> a little
        PresetAnswer(listOf(listOf("sightseeing", "beach")), "C", "a little"),
        // Q4: I'm taking out the rubbish. Have you got ______? -> any
        PresetAnswer(listOf(listOf("rubbish")), "A", "any"),
        // Q5: I made ______ new friends at the party. -> a few
        PresetAnswer(listOf(listOf("new friends", "party")), "C", "a few"),
        // Q6: How ______ boarding passes have you got in your hand? -> many
        PresetAnswer(listOf(listOf("boarding passes")), "B", "many"),
        // Q7: There's ______ traffic on the roads this evening. -> a lot of
        PresetAnswer(listOf(listOf("traffic", "roads")), "A", "a lot of"),
        // Q8: ...there's ______ vandalism. -> a little
        PresetAnswer(listOf(listOf("vandalism")), "A", "a little")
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
        for (preset in filming8) {
            val hit = preset.alternatives.any { alt ->
                alt.all { token -> q.contains(normalize(token)) }
            }
            if (hit) return preset
        }
        return null
    }
}
