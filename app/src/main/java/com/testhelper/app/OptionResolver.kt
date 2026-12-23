package com.testhelper.app

/**
 * Pure helper for option-label detection and answer matching.
 *
 * Tests in the wild label options as Latin letters (A/B/C), Ukrainian letters
 * (А/Б/В), digits (1., 2., 1), 2)) or show no labels at all. Option VALUES can
 * also be numbers ("1", "2", "3") or formulas, so a numeric prefix is treated
 * as a label only when the labels form the exact 1..N sequence.
 */
data class OptionLabelInfo(
    val style: String,
    val labels: List<String>
) {
    val hasVisibleLabels: Boolean get() = style != "none"
}

object OptionResolver {
    val LATIN: List<String> = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".map { it.toString() }
    val CYRILLIC: List<String> = listOf(
        "А", "Б", "В", "Г", "Д", "Е", "Є", "Ж", "З", "И", "І", "Ї", "Й", "К", "Л", "М",
        "Н", "О", "П", "Р", "С", "Т", "У", "Ф", "Х", "Ц", "Ч", "Ш", "Щ", "Ь", "Ю", "Я"
    )
    private const val CYRILLIC_ORDER_FULL = "АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ"

    private const val LETTER_CHARS = "A-Za-zА-Яа-яІЇЄҐіїєґ"
    private val CYR_TO_LATIN_LABEL = mapOf(
        'А' to 'A', 'В' to 'B', 'С' to 'C', 'Е' to 'E', 'Н' to 'H',
        'І' to 'I', 'К' to 'K', 'М' to 'M', 'О' to 'O', 'Р' to 'P',
        'Т' to 'T', 'Х' to 'X', 'У' to 'Y'
    )
    private val LATIN_TO_CYR_LABEL = mapOf(
        'A' to 'А', 'B' to 'В', 'C' to 'С', 'E' to 'Е', 'H' to 'Н',
        'I' to 'І', 'K' to 'К', 'M' to 'М', 'O' to 'О', 'P' to 'Р',
        'T' to 'Т', 'X' to 'Х', 'Y' to 'У'
    )
    private fun toLatinLabel(ch: Char): Char? = when {
        ch in 'A'..'Z' -> ch
        else -> CYR_TO_LATIN_LABEL[ch]
    }
    private fun toCyrillicLabel(ch: Char): Char? = when {
        ch in '\u0400'..'\u04FF' -> ch
        else -> LATIN_TO_CYR_LABEL[ch]
    }

    private val NUM_PAREN = Regex("^\\s*[\\(\\[]?(\\d{1,2})[\\)\\]]\\s*[:.\\-–—]?\\s*(.+)$")
    private val NUM_DOT = Regex("^\\s*(\\d{1,2})\\.(?!\\d)\\s*(.+)$")
    private val NUM_SEP = Regex("^\\s*(\\d{1,2})\\s+[-–—]\\s+(.+)$")
    private val NUM_COLON = Regex("^\\s*(\\d{1,2})\\s*[:]\\s*(.+)$")

    private val LET_PAREN = Regex("^\\s*[\\(\\[]([$LETTER_CHARS])[\\)\\]]\\s*(.+)$")
    private val LET_SEP = Regex("^\\s*([$LETTER_CHARS])\\s*[\\)\\].:\\-–—]\\s*(.+)$")
    private val LET_SPACE = Regex("^\\s*([$LETTER_CHARS])\\s+(.+)$")

    private data class LabelCandidate(val label: String, val rest: String, val kind: String)

    private fun numericCandidate(text: String): LabelCandidate? {
        val patterns = listOf(NUM_PAREN, NUM_DOT, NUM_SEP, NUM_COLON)
        for (re in patterns) {
            val m = re.find(text) ?: continue
            val n = m.groupValues[1].toIntOrNull() ?: continue
            val rest = m.groupValues[2].trim()
            if (rest.isNotBlank()) return LabelCandidate(n.toString(), rest, "numeric")
        }
        return null
    }

    private fun letterCandidate(text: String): LabelCandidate? {
        val patterns = listOf(LET_PAREN, LET_SEP, LET_SPACE)
        for (re in patterns) {
            val m = re.find(text) ?: continue
            val ch = m.groupValues[1].uppercase()
            val rest = m.groupValues[2].trim()
            if (rest.isBlank()) continue
            val kind = if (ch[0] in '\u0400'..'\u04FF') "cyrillic" else "latin"
            return LabelCandidate(ch, rest, kind)
        }
        return null
    }

    private fun matchesSequence(candidate: LabelCandidate?, expected: String?, kind: String): Boolean {
        if (candidate == null) return false
        if (candidate.kind != kind) return false
        return expected != null && candidate.label == expected
    }

    /**
     * True when [labels] are all distinct and together make up the first
     * [labels].size entries of [alphabet] — i.e. the same labels a normal test
     * would show, but printed in a shuffled order (some tests list "в) ...",
     * "д) ...", "а) ..."). Such pages still have visible labels, so the label
     * printed next to each option must be used as-is instead of falling back to
     * position letters.
     */
    private fun isLabelPermutation(labels: List<String>, alphabet: List<String>): Boolean {
        if (labels.size < 2 || labels.size > alphabet.size) return false
        val prefix = alphabet.take(labels.size).toSet()
        return labels.toSet().size == labels.size && labels.all { it in prefix }
    }

    /**
     * Detects the visible label style of [options]. Returns style "latin",
     * "cyrillic", "numeric" or "none" and the label per option.
     */
    fun inferOptionLabels(options: List<String>): OptionLabelInfo {
        val clean = options.map { it.trim() }
        if (clean.isEmpty()) return OptionLabelInfo("none", emptyList())
        val n = clean.size

        val numeric = clean.map { numericCandidate(it) }
        if (n > 0 && numeric.withIndex().all { (i, c) ->
                matchesSequence(c, (i + 1).toString(), "numeric")
            }) {
            return OptionLabelInfo("numeric", numeric.map { it!!.label })
        }
        // Numbered options printed out of order ("2) ...", "1) ...") still
        // carry visible labels; keep the printed numbers instead of treating
        // the page as unlabeled.
        if (n >= 2 && numeric.all { it != null && it.kind == "numeric" }) {
            val numLabels = numeric.map { it!!.label }
            if (isLabelPermutation(numLabels, (1..n).map { it.toString() })) {
                return OptionLabelInfo("numeric", numLabels)
            }
        }

        val letters = clean.map { letterCandidate(it) }
        if (letters.all { it != null }) {
            // Latin A, B, C... option labels, tolerating Cyrillic lookalikes
            // a vision model may transcribe (А/В/С/Е...) and canonicalizing
            // homoglyph labels back to the actual Latin sequence.
            val latin = letters.map { c -> c!!.label[0].let { toLatinLabel(it) } }
            if (latin.all { it != null }) {
                val latinStr = latin.map { it!!.toString() }
                if (latinStr == LATIN.take(n) || isLabelPermutation(latinStr, LATIN)) {
                    return OptionLabelInfo("latin", latinStr)
                }
            }
            // Ukrainian А, Б, В, Г... (both the school Д order and full alphabet
            // with Ґ), tolerating Latin lookalikes from the model.
            val cyr = letters.map { c -> c!!.label[0].let { toCyrillicLabel(it) } }
            if (cyr.all { it != null }) {
                val cyrStr = cyr.map { it!!.toString() }
                val school = cyrStr == CYRILLIC.take(n)
                var fullOk = cyrStr.firstOrNull() == "А"
                var prev = -1
                for (s in cyrStr) {
                    val idx = CYRILLIC_ORDER_FULL.indexOf(s)
                    if (idx <= prev) {
                        fullOk = false
                        break
                    }
                    prev = idx
                }
                if (school || fullOk || isLabelPermutation(cyrStr, CYRILLIC)) {
                    return OptionLabelInfo("cyrillic", cyrStr)
                }
            }
        }
        return OptionLabelInfo("none", emptyList())
    }

    /** Removes a leading visible label (A. / Б) / 1. / 2)) from an option or answer text. */
    fun stripLeadingLabel(text: String): String {
        val s = text.trim()
        numericCandidate(s)?.let { if (it.rest.isNotBlank()) return it.rest }
        letterCandidate(s)?.let { if (it.rest.isNotBlank()) return it.rest }
        return s
    }

    fun fallbackLabels(count: Int, cyrillic: Boolean): List<String> {
        val alphabet = if (cyrillic) CYRILLIC else LATIN
        return (0 until count).map { i ->
            alphabet.getOrNull(i) ?: (i + 1).toString()
        }
    }

    fun labelForIndex(index: Int, info: OptionLabelInfo, cyrillicContext: Boolean): String {
        if (index < 0) return ""
        info.labels.getOrNull(index)?.let { if (it.isNotBlank()) return it }
        val alphabet = if (cyrillicContext) CYRILLIC else LATIN
        return alphabet.getOrNull(index) ?: (index + 1).toString()
    }

    /**
     * Position of an order letter/number ("А", "Б", "B", "2") among unlabeled
     * options. Used when the page shows plain options without visible labels
     * (e.g. vseosvita radio rows): the model returns only the order letter and
     * a single letter must still point to the right option.
     */
    fun indexFromOrderLetter(raw: String, optionCount: Int): Int {
        val s = raw.trim()
        if (s.length != 1 || optionCount <= 0) return -1
        val ch = s[0]
        if (ch in '1'..'9') {
            val num = ch - '0'
            return if (num <= optionCount) num - 1 else -1
        }
        val upper = ch.uppercaseChar()
        val latin = LATIN.indexOf(upper.toString())
        if (latin in 0 until optionCount) return latin
        val cyr = when {
            upper in '\u0400'..'\u04FF' -> {
                val i = CYRILLIC.indexOf(upper.toString())
                if (i >= 0) i else if (upper == 'Ґ') 4 else -1
            }
            else -> -1
        }
        return if (cyr in 0 until optionCount) cyr else -1
    }

    private val HOMOGLYPHS = mapOf(
        'а' to 'a', 'в' to 'b', 'е' to 'e', 'к' to 'k', 'м' to 'm', 'н' to 'h',
        'о' to 'o', 'р' to 'p', 'с' to 'c', 'т' to 't', 'х' to 'x', 'у' to 'y', 'і' to 'i'
    )

    /** Normalization used only for comparing answer text with option text. */
    fun normalizeForMatch(raw: String): String {
        var s = raw.trim().lowercase()
        s = s.replace(Regex("[“”„‟ʼ’`«»]"), "'")
        s = s.replace('−', '-').replace('–', '-').replace('—', '-')
        s = s.replace("½", "1/2").replace("⅓", "1/3").replace("⅔", "2/3")
            .replace("¼", "1/4").replace("¾", "3/4")
        val sup = "⁰¹²³⁴⁵⁶⁷⁸⁹"
        val sub = "₀₁₂₃₄₅₆₇₈₉"
        val out = StringBuilder(s.length)
        for (ch in s) {
            val si = sup.indexOf(ch)
            val bi = sub.indexOf(ch)
            when {
                si >= 0 -> out.append(('0' + si))
                bi >= 0 -> out.append(('0' + bi))
                ch == '⁻' || ch == '₋' -> out.append('-')
                ch == '⁺' || ch == '₊' -> out.append('+')
                ch == '·' || ch == '⋅' || ch == '×' -> out.append('*')
                ch == '÷' -> out.append('/')
                ch == '^' -> {}
                else -> out.append(ch)
            }
        }
        s = out.toString()
        s = s.replace(Regex("(\\d),(\\d)"), "$1.$2")
        s = s.replace('\u00A0', ' ')
        s = s.map { HOMOGLYPHS[it] ?: it }.joinToString("")
        s = s.replace(Regex("[\\s\\u00A0]+"), " ")
        s = s.trimEnd('.', ';')
        return s.trim()
    }

    private fun compact(s: String): String = s.replace(Regex("\\s+"), "")

    /**
     * Finds the option index(es) whose text matches [answerText]. Handles an
     * answer that repeats the visible label, short options, superscripts,
     * dashes and missing/extra label prefixes.
     */
    fun matchOptionIndexes(answerText: String, options: List<String>): List<Int> {
        val answer = normalizeForMatch(answerText)
        if (answer.isBlank()) return emptyList()
        val answerStripped = normalizeForMatch(stripLeadingLabel(answerText))
        val answerVariants = listOf(answer, answerStripped).filter { it.isNotBlank() }.distinct()
        val answerCompact = answerVariants.map { compact(it) }.filter { it.isNotBlank() }.distinct()

        val optionVariants = options.map { opt ->
            val full = normalizeForMatch(opt)
            val stripped = normalizeForMatch(stripLeadingLabel(opt))
            val set = mutableListOf<String>()
            if (full.isNotBlank()) set.add(full)
            if (stripped.isNotBlank()) set.add(stripped)
            set.distinct()
        }
        val optionCompact = optionVariants.map { list -> list.map { compact(it) }.filter { it.isNotBlank() }.distinct() }

        // 1) Exact full/stripped match, then compact match.
        val exact = options.indices.filter { i ->
            optionVariants[i].any { it in answerVariants } || optionCompact[i].any { it in answerCompact }
        }
        if (exact.isNotEmpty()) {
            // Prefer a stripped-vs-stripped exact match when both exist.
            val best = exact.filter { i ->
                val optStripped = normalizeForMatch(stripLeadingLabel(options[i]))
                optStripped.isNotBlank() && optStripped == answerStripped
            }
            return if (best.isNotEmpty()) best else exact
        }

        // 2) Containment for meanings like "Київ" vs "Київ (столиця)" or
        //    "D = b2 - 4ac" vs "D = b^2 - 4ac"; short fragments (<3 chars) only exact.
        var bestIdx = -1
        var bestScore = -1
        for (i in options.indices) {
            val variants = optionVariants[i]
            var localScore = -1
            for (ov in variants) {
                for (av in answerVariants) {
                    if (ov.length >= 3 && av.length >= 3 && (ov.contains(av) || av.contains(ov))) {
                        localScore = maxOf(localScore, minOf(ov.length, av.length))
                    }
                }
            }
            if (localScore > bestScore) {
                bestScore = localScore
                bestIdx = i
            }
        }
        if (bestIdx >= 0) return listOf(bestIdx)
        return emptyList()
    }

    /**
     * Maps a raw model letter (or 1-based number, or "1-В" matching pair) to
     * the visible label of the selected option. Returns empty if it cannot be
     * resolved to a valid option.
     */
    fun resolveLetterToLabel(
        rawLetter: String,
        options: List<String>,
        info: OptionLabelInfo,
        cyrillicContext: Boolean
    ): String {
        val raw = rawLetter.trim()
            .trim(' ', '"', '\'', '`', '(', '[', ')', ']', '.', ':')
        if (raw.isEmpty()) return ""
        val n = options.size

        // Exact visible label match first.
        info.labels.indexOfFirst { it.equals(raw, ignoreCase = true) }.let {
            if (it >= 0) return info.labels[it]
        }
        // A lookalike letter from the other script (e.g. Cyrillic "С" for a
        // Latin-labelled option C) still identifies the same visible label.
        if (info.style == "latin" && raw.length == 1) {
            val mapped = toLatinLabel(raw[0].uppercaseChar())
            if (mapped != null) {
                val idx = info.labels.indexOfFirst { it.equals(mapped.toString(), ignoreCase = true) }
                if (idx >= 0) return info.labels[idx]
            }
        }
        if (raw.all { it.isDigit() }) {
            val num = raw.toIntOrNull()
            if (num != null && num in 1..n) return labelForIndex(num - 1, info, cyrillicContext)
        }
        if (raw.length == 1) {
            val ch = raw[0].uppercaseChar()
            val idx = when {
                ch in 'A'..'Z' -> LATIN.indexOf(ch.toString())
                ch in '\u0400'..'\u04FF' -> {
                    val ci = CYRILLIC.indexOf(ch.toString())
                    if (ci >= 0) ci else if (ch == 'Ґ') 4 else -1
                }
                else -> -1
            }
            if (idx in 0 until n) return labelForIndex(idx, info, cyrillicContext)
        }
        // Matching pair "1-В" / "1-B": map the right side to the option label.
        val pair = Regex("^(\\d+)\\s*[-–—]\\s*(.+)$").matchEntire(raw)
        if (pair != null) {
            val right = pair.groupValues[2].trim()
            val mapped = resolveLetterToLabel(right, options, info, cyrillicContext)
            if (mapped.isNotBlank()) return pair.groupValues[1] + "-" + mapped
        }
        return raw
    }

    /**
     * Models sometimes return the separate root/component options (e.g. "7"
     * and "−7") even though one option already lists both ("7; −7"). Collapse
     * that when the question is not a genuine multi-select and one existing
     * option contains exactly the selected components.
     */
    fun collapseAllRootsChoice(
        selectedIndexes: List<Int>,
        options: List<String>,
        question: String
    ): List<Int> {
        if (selectedIndexes.size <= 1 || options.size < 2) return selectedIndexes
        val q = question.lowercase()
        val multiCue = Regex(
            "кілька правильних|декілька правильних|оберіть усі|виберіть усі|усі правильні|" +
                "оберіть кілька|select all|choose all|multiple answers|more than one"
        ).containsMatchIn(q)
        if (multiCue) return selectedIndexes
        val parts = selectedIndexes.map {
            normalizeForMatch(stripLeadingLabel(options.getOrNull(it).orEmpty()))
        }
        if (parts.any { it.isBlank() }) return selectedIndexes
        val partSet = parts.toSet()
        for (j in options.indices) {
            if (j in selectedIndexes) continue
            val raw = stripLeadingLabel(options[j])
            val rawTokens = raw.split(
                Regex("\\s*[;,•/]\\s*|\\s+(?:і|та|and|or)\\s+", RegexOption.IGNORE_CASE)
            ).map { it.trim() }.filter { it.isNotBlank() }
            if (rawTokens.size < 2) continue
            val tokenSet = rawTokens.map { normalizeForMatch(it) }.filter { it.isNotBlank() }.toSet()
            if (tokenSet == partSet) return listOf(j)
        }
        return selectedIndexes
    }

    /**
     * Strict option lookup used by the consistency check: exact match on the
     * full or label-stripped text first, then a containment match only when it
     * points to exactly one option. Returns -1 when the answer text does not
     * clearly name an option.
     */
    fun strictOptionIndex(text: String, options: List<String>): Int {
        val t = normalizeForMatch(text)
        if (t.isBlank() || options.isEmpty()) return -1
        val ts = normalizeForMatch(stripLeadingLabel(text))
        // Exact full match first: "B -4" must win over option "A 4" whose
        // stripped text is also "4".
        for (i in options.indices) {
            if (t == normalizeForMatch(options[i])) return i
        }
        if (ts.isNotBlank()) {
            for (i in options.indices) {
                if (ts == normalizeForMatch(stripLeadingLabel(options[i]))) return i
            }
        }
        val hits = options.indices.filter { i ->
            val os = normalizeForMatch(stripLeadingLabel(options[i]))
            ts.isNotBlank() && os.isNotBlank() && ts.length >= 4 && os.length >= 4 &&
                (ts.contains(os) || os.contains(ts))
        }
        return if (hits.size == 1) hits[0] else -1
    }

    /**
     * True when [text] is a matching pair / statement row ("2x — x² + C",
     * "1. ... — Правда", "1 → 3") rather than a single option text.
     */
    fun looksLikePairOrRowText(text: String): Boolean {
        val t = text.trim()
        if (t.isEmpty()) return false
        if (Regex("\\s(?:—|–|→|->)\\s").containsMatchIn(t)) return true
        if (Regex("^\\s*\\d+\\s*[.)]\\s+\\S").containsMatchIn(t)) return true
        if (Regex("(?iu)(?:^|\\s)(?:правда|неправда|true|false)\\s*$").containsMatchIn(t)) return true
        return false
    }

    /** Returns "Правда"/"Неправда" when [text] is a true/false answer row, else "". */
    fun tfAnswerWord(text: String): String {
        val t = text.trim()
        if (t.isEmpty()) return ""
        fun norm(w: String): String = when (w.lowercase()) {
            "правда", "true" -> "Правда"
            "неправда", "false" -> "Неправда"
            else -> ""
        }
        val lead = Regex("(?iu)^(правда|неправда|true|false)\\s*(?:[—–\\-:.]|$)").find(t)
        if (lead != null) return norm(lead.groupValues[1])
        val tail = Regex("(?iu)(?:^|[\\s—–\\-:•])(правда|неправда|true|false)\\s*[.!]?\\s*$").find(t)
        if (tail != null) return norm(tail.groupValues[1])
        return ""
    }

    /** Short true/false row: keeps the leading item number when present ("1. Правда"). */
    fun shortTfAnswerText(text: String): String {
        val word = tfAnswerWord(text)
        if (word.isEmpty()) return text
        val num = Regex("^\\s*(\\d{1,2})\\s*[.)\\-–—:]\\s*").find(text.trim())?.groupValues?.get(1)
        return if (num != null) "$num. $word" else word
    }

    private fun isExactOptionText(text: String, options: List<String>): Boolean {
        val t = normalizeForMatch(text)
        if (t.isBlank()) return false
        val stripped = normalizeForMatch(stripLeadingLabel(text))
        return options.any { opt ->
            val full = normalizeForMatch(opt)
            val optStripped = normalizeForMatch(stripLeadingLabel(opt))
            full == t || full == stripped || optStripped == t || optStripped == stripped
        }
    }

    /**
     * Deterministic sanity check of a parsed answer. Returns a short issue code
     * when the answer contradicts itself or the option list, empty otherwise.
     * Only unambiguous cases are reported: multi-answer and matching answers
     * are skipped, and a letter is compared with the option that actually
     * carries that visible label (so shuffled labels are not flagged).
     */
    fun consistencyIssue(
        text: String,
        letter: String,
        options: List<String>,
        info: OptionLabelInfo
    ): String {
        if (options.size < 2) return ""
        val t = text.trim()
        if (t.isBlank()) return ""
        if (t.contains("•") || t.contains(";")) return ""
        if (Regex("^\\d+\\s*[-–—]").containsMatchIn(t)) return ""
        if (looksLikePairOrRowText(t)) return ""
        val idx = strictOptionIndex(t, options)
        if (idx < 0) return "text_no_option"
        val raw = letter.trim().trim(' ', '"', '\'', '`', '(', '[', ')', ']', '.', ':')
        if (raw.isEmpty() || raw.length > 2) return ""
        val byLabel = if (info.hasVisibleLabels) {
            val cyrContext = info.style == "cyrillic"
            val label = resolveLetterToLabel(raw, options, info, cyrContext)
            info.labels.indexOfFirst { it.equals(label, ignoreCase = true) }
        } else {
            indexFromOrderLetter(raw, options.size)
        }
        if (byLabel >= 0 && byLabel < options.size && byLabel != idx) return "letter_text_mismatch"
        return ""
    }

    /**
     * Full resolution for one answer: returns the option index if [text] or
     * [letter] points to a valid option, plus the visible label.
     */
    fun resolveAnswer(
        text: String,
        rawLetter: String,
        options: List<String>,
        info: OptionLabelInfo,
        cyrillicContext: Boolean
    ): Pair<Int, String> {
        val byText = matchOptionIndexes(text, options)
        val pairLetter = rawLetter.trim().matches(Regex("^\\d+\\s*[-–—]\\s*.+$"))
        val pairText = Regex("^\\s*\\d+\\s*[-–—]\\s*").containsMatchIn(text.trim()) ||
            (looksLikePairOrRowText(text) && !isExactOptionText(text, options))
        if (pairText && !pairLetter) return -1 to ""
        if (pairLetter && (pairText || byText.isEmpty())) {
            val mapped = resolveLetterToLabel(rawLetter, options, info, cyrillicContext)
            return (byText.firstOrNull() ?: -1) to mapped
        }
        if (byText.isNotEmpty()) {
            val idx = byText.first()
            val rawTrim = rawLetter.trim()
            // The model may have dropped numeric labels from options but still
            // returned the visible number in letter (e.g. options "9","11" on
            // a numbered page, letter "2"). Keep that number as the label.
            if (info.style == "none" && rawTrim.all { it.isDigit() } &&
                rawTrim.toIntOrNull() == idx + 1
            ) {
                return idx to rawTrim
            }
            return idx to labelForIndex(idx, info, cyrillicContext)
        }
        if (rawLetter.isNotBlank()) {
            // No visible labels on the page (plain radio rows): the model
            // returns an order letter/number. Map it straight to the option
            // position so letter-only answers still carry the option text.
            if (info.style == "none") {
                val exactIdx = matchOptionIndexes(rawLetter, options).firstOrNull()
                if (exactIdx != null) {
                    return exactIdx to labelForIndex(exactIdx, info, cyrillicContext)
                }
                val byPosition = indexFromOrderLetter(rawLetter, options.size)
                if (byPosition >= 0) {
                    return byPosition to labelForIndex(byPosition, info, cyrillicContext)
                }
            }
            val label = resolveLetterToLabel(rawLetter, options, info, cyrillicContext)
            val idx = info.labels.indexOfFirst { it.equals(label, ignoreCase = true) }
            if (idx >= 0) return idx to label
            val matchIdx = when {
                label.all { it.isDigit() } -> (label.toIntOrNull() ?: 0) - 1
                else -> -1
            }
            if (matchIdx in options.indices) return matchIdx to labelForIndex(matchIdx, info, cyrillicContext)
            return -1 to label
        }
        return -1 to ""
    }

    // ---------- Deterministic verification helpers ----------

    private fun normalizeCues(text: String): String =
        text.lowercase()
            .replace(Regex("[’ʼ`]"), "'")
            .replace(Regex("\\s+"), " ")
            .trim()

    private fun countFromWord(token: String): Int? = when (val t = token.lowercase()) {
        "одна", "один", "одну", "1", "one" -> 1
        "дві", "два", "двох", "2", "two" -> 2
        "три", "трьох", "3", "three" -> 3
        "чотири", "чотирьох", "4", "four" -> 4
        "п'ять", "п'яти", "5", "five" -> 5
        else -> t.toIntOrNull()?.takeIf { it in 1..10 }
    }

    /** Matching/ordering tasks have one entry per pair/position, not a fixed answer count. */
    fun isMatchingOrOrderingQuestion(question: String): Boolean {
        val q = normalizeCues(question)
        if (q.isBlank()) return false
        return Regex(
            """(?:відповідн(?:ість|ості|істю)|послідовність|розташуйте|установіть\s+порядок|встановіть\s+порядок|matching|match\s+the|put\s+in\s+order|ordering|соответстви|последовательн)"""
        ).containsMatchIn(q)
    }

    /**
     * Number of correct options explicitly requested by the question wording
     * (e.g. "дві правильні відповіді", "(3 правильні відповіді)",
     * "оберіть 2 варіанти", "select two answers"). Null when unspecified.
     */
    fun requestedChoiceCount(question: String): Int? {
        val q = normalizeCues(question)
        if (q.isBlank()) return null
        val patterns = listOf(
            Regex("""(?:^|\s)(дві|два|три|чотири|п'ять|2|3|4|5|two|three|four|five)\s+(?:правильн|вірн|correct)"""),
            Regex("""(?:^|\s)(?:оберіть|обери|виберіть|вибери|укажіть|укажи|позначте|познач|назвіть|назви|select|choose)\s+(?:рівно\s+)?(дві|два|три|чотири|п'ять|2|3|4|5)\b"""),
            Regex("""\((\d+)\s*(?:правильн|вірн)"""),
            Regex("""(?:^|\s)(?:оберіть|виберіть|select|choose)\s+(\d+)\s+(?:варіант|відповід|твердженн|option|answer)""")
        )
        for (re in patterns) {
            val m = re.find(q) ?: continue
            val n = countFromWord(m.groupValues[1])
            if (n != null && n >= 1) return n
        }
        return null
    }

    /**
     * True when the question clearly asks for several correct options.
     * "усі корені"/"усі значення" are excluded because a math task expects
     * ONE option that lists all roots.
     */
    fun hasMultiChoiceCue(question: String): Boolean {
        val q = normalizeCues(question)
        if (q.isBlank()) return false
        val expected = requestedChoiceCount(q)
        if (expected != null && expected >= 2) return true
        if (Regex("""(?:оберіть|обери|виберіть|вибери|укажіть|укажи|позначте|познач|назвіть|назви)\s+(?:усі|всі|кілька|декілька)\b(?!\s+(?:корен|розв'язк|значенн|можлив))""")
                .containsMatchIn(q)
        ) return true
        if (Regex("""(?:усі|всі|кілька|декілька)\s+правильн""").containsMatchIn(q)) return true
        if (Regex("""правильні\s+(?:відповіді|твердження|варіанти)""").containsMatchIn(q)) return true
        if (Regex("""правильних\s+(?:відповід|тверджень|варіантів)""").containsMatchIn(q)) return true
        if (Regex("""select\s+all|choose\s+all|all\s+that\s+apply|multiple\s+(?:answers?|choice)|more\s+than\s+one|several\s+(?:correct|answers)|checkbox""")
                .containsMatchIn(q)
        ) return true
        // Plural wording "Які з рівностей/тверджень/формул ...?" names a set
        // of statements/propositions, so more than one option can satisfy it.
        // Exclude value/root questions ("Які значення ...?", "Які з чисел ...?")
        // where one option may list all values (e.g. "±3").
        if (Regex("""(?:^|\s)які\s+з\s+(?:наведених\s+|перелічених\s+)?(?:рівност|тверджень|твердження|формул|висловлюван|положен|ознак|властивост|вираз)""")
                .containsMatchIn(q)
        ) return true
        if (Regex("""(?:^|\s)які\s+(?:наведені\s+|перелічені\s+)?(?:твердження|рівності|формули|висловлювання|положення|ознаки|властивості|вирази)\b""")
                .containsMatchIn(q)
        ) return true
        return false
    }

    /** True when the question explicitly asks for a single answer. */
    fun hasSingleChoiceCue(question: String): Boolean {
        val q = normalizeCues(question)
        if (q.isBlank()) return false
        if (Regex("""одну\s+правильн|один\s+(?:варіант|правильн)|одна\s+правильн|єдин(?:у|ий|а)\s+правильн|лише\s+один|тільки\s+один|only\s+one|single\s+(?:answer|choice|option)|choose\s+one|select\s+one|one\s+correct""")
                .containsMatchIn(q)
        ) return true
        if (Regex("""(?:оберіть|обери|виберіть|вибери|укажіть|укажи|позначте|познач)\s+(?:одну\s+|1\s+)?правильну\s+(?:відповідь|літеру|букву)""")
                .containsMatchIn(q)
        ) return true
        if (Regex("""(?:оберіть|обери|виберіть|вибери)\s+(?:одну|1)\b""").containsMatchIn(q)) return true
        // Singular interrogatives ask for one option/row/value. Keep the list
        // to unambiguous singular forms so plural "Які ..." questions are not
        // forced into single-choice.
        if (Regex("""(?:^|\s)(?:у|в|на|при|для|за|до)\s+яком(?:у|ій|ого|ому)\b""").containsMatchIn(q)) return true
        if (Regex("""(?:^|\s)(?:який|яка|яке|котрий|котра|котре|скільки)(?=\s|$|[?!.,;:])""").containsMatchIn(q)) return true
        return false
    }

    /**
     * Validates the number of selected answers against explicit wording cues.
     * Conservative: returns an issue code only when the question explicitly
     * asks for one answer, for a concrete count, or for several answers.
     */
    fun selectionIssue(
        question: String,
        answerCount: Int,
        allChoiceAnswers: Boolean,
        matchingLike: Boolean
    ): String {
        if (!allChoiceAnswers || answerCount <= 0) return ""
        if (matchingLike || isMatchingOrOrderingQuestion(question)) return ""
        val q = normalizeCues(question)
        val single = hasSingleChoiceCue(q)
        val multi = hasMultiChoiceCue(q)
        val expected = requestedChoiceCount(q)
        if (single && answerCount > 1) return "single_answer_multiple"
        if (expected != null && expected >= 2 && answerCount != expected) return "answers_count_mismatch"
        if (multi && answerCount < 2) return "multi_answer_missing"
        return ""
    }

    private val SIMPLE_SIGNED_NUMBER = Regex("""^\s*([+\-−–—]?)\s*(\d+(?:[.,]\d+)?)\s*$""")

    private fun isNegativeSign(s: String): Boolean =
        s.any { it == '-' || it == '−' || it == '–' || it == '—' }

    /** True when a negation word directly precedes the declaration phrase. */
    private fun isNegatedPrefix(prefix: String): Boolean {
        val tail = prefix.lowercase()
            .replace(Regex("[’ʼ`]"), "'")
            .trimEnd(' ', ',', ':', '-', '—', '–', ';')
        if (Regex("""(?:^|[^a-zа-яіїєґ'])не$""").containsMatchIn(tail)) return true
        return Regex(
            """(?:неправильн[а-яіїєґ']*|помилков[а-яіїєґ']*|хибн[а-яіїєґ']*|невірн[а-яіїєґ']*|wrong|incorrect|distractor|not\s+the)\s*$"""
        ).containsMatchIn(tail)
    }

    private fun lastDeclaredToken(raw: String, pattern: Regex): String? {
        var lastToken: String? = null
        for (m in pattern.findAll(raw)) {
            val prefix = raw.substring(maxOf(0, m.range.first - 36), m.range.first)
            if (isNegatedPrefix(prefix)) continue
            lastToken = m.groupValues[1]
        }
        return lastToken
    }

    private fun declaredLabelFromText(
        raw: String,
        pattern: Regex,
        cyrillicContext: Boolean,
        options: List<String>,
        info: OptionLabelInfo,
        chosen: Int
    ): String {
        val token = lastDeclaredToken(raw, pattern) ?: return ""
        val label = resolveLetterToLabel(token, options, info, cyrillicContext)
        val declared = info.labels.indexOfFirst { it.equals(label, ignoreCase = true) }
        if (declared >= 0 && declared != chosen) return "solution_letter_mismatch"
        return ""
    }

    /**
     * If the solution/explanation ends with an explicit final-answer label
     * ("Відповідь: B", "Правильна відповідь — Б", "Відповідь: 2" on a
     * numbered test) that points at a different option than the chosen single
     * answer, report it. Negated phrases ("неправильна відповідь B") and
     * variable assignments ("Відповідь: a = 3") are ignored.
     */
    fun declaredAnswerIssue(
        solution: String,
        explanation: String,
        answerTexts: List<String>,
        options: List<String>,
        info: OptionLabelInfo,
        cyrillicContext: Boolean
    ): String {
        if (answerTexts.size != 1) return ""
        if (info.style != "latin" && info.style != "cyrillic" && info.style != "numeric") return ""
        val chosen = strictOptionIndex(answerTexts[0], options)
        if (chosen < 0) return ""
        val raw = "$solution $explanation".lowercase()
            .replace(Regex("[’ʼ`]"), "'")
        val base = """(?:правильна\s+відповідь|правильний\s+варіант|відповідь|correct\s+answer|answer)\s*[:\-—–]?\s*(?:варіант|option|letter|буква|number|номер)?\s*["'«»(\[]*"""
        if (info.style == "latin" || info.style == "cyrillic") {
            val re = Regex(base + """([a-zа-яіїєґ])(?![a-zа-яіїєґ])(?!\s*[=≈<>≤≥])""")
            return declaredLabelFromText(raw, re, cyrillicContext, options, info, chosen)
        }
        // Numeric labels: require the number to be standalone and not followed
        // by a word (so "Відповідь: 2 корені" is not treated as option 2).
        val re = Regex(base + """(?<!\d)(\d{1,2})(?!\d)(?!\s*[a-zа-яіїєґ]{2,})""")
        val token = lastDeclaredToken(raw, re) ?: return ""
        // A number may be the option VALUE rather than its label (e.g. options
        // "1) 3", "2) 4", "3) 5" and "Відповідь: 4"): only treat it as a label
        // when it does not match any option's numeric value.
        val tokenNorm = normalizeForMatch(token)
        if (normalizeForMatch(stripLeadingLabel(answerTexts[0])) == tokenNorm) return ""
        if (options.withIndex().any { (i, opt) ->
                i != chosen && normalizeForMatch(stripLeadingLabel(opt)) == tokenNorm
            }
        ) return ""
        val label = resolveLetterToLabel(token, options, info, cyrillicContext)
        val declared = info.labels.indexOfFirst { it.equals(label, ignoreCase = true) }
        if (declared >= 0 && declared != chosen) return "solution_letter_mismatch"
        return ""
    }

    /**
     * Catches the classic sign trap: the chosen option is a plain signed number
     * (e.g. "8,3"), the solution's final non-negated mention of the same absolute
     * value has the opposite sign ("-8,3"), and an option with that opposite
     * value exists. Earlier intermediate mentions (e.g. "3,1 + 5,2 = 8,3 ... -8,3")
     * are ignored; only the last non-negated occurrence counts.
     */
    fun numericSignIssue(
        solution: String,
        explanation: String,
        answerText: String,
        options: List<String>
    ): String {
        val chosenText = stripLeadingLabel(answerText).trim()
        val m = SIMPLE_SIGNED_NUMBER.matchEntire(chosenText) ?: return ""
        val chosenNeg = isNegativeSign(m.groupValues[1])
        val numRaw = m.groupValues[2].replace(',', '.')
        val value = numRaw.toDoubleOrNull() ?: return ""
        if (value == 0.0) return ""
        val oppositeOptionExists = options.any { opt ->
            val om = SIMPLE_SIGNED_NUMBER.matchEntire(stripLeadingLabel(opt).trim()) ?: return@any false
            val oneg = isNegativeSign(om.groupValues[1])
            val onum = om.groupValues[2].replace(',', '.').toDoubleOrNull() ?: return@any false
            oneg != chosenNeg && kotlin.math.abs(onum - value) < 1e-9
        }
        if (!oppositeOptionExists) return ""
        val src = "$solution $explanation".replace(Regex("[−–—]"), "-")
        val parts = numRaw.split(".")
        val numPattern = if (parts.size == 2) {
            Regex.escape(parts[0]) + "[.,]" + Regex.escape(parts[1])
        } else {
            Regex.escape(parts[0])
        }
        val occ = Regex("""(?<![\d.,])([+-]?)\s?$numPattern(?!\d|[.,]\d)""")
        var lastNeg: Boolean? = null
        for (om in occ.findAll(src)) {
            val before = src.substring(maxOf(0, om.range.first - 18), om.range.first).lowercase()
            if (before.contains('≠') || before.contains("!=")) continue
            if (Regex("""(?:^|\s)(?:не|ні|а\s+не|а\s+ніж|ніж|not|rather\s+than|instead\s+of)\s*$""")
                    .containsMatchIn(before)
            ) continue
            lastNeg = om.groupValues[1] == "-"
        }
        if (lastNeg == null || lastNeg == chosenNeg) return ""
        return "solution_sign_mismatch"
    }

    /** Explanation/solution vs chosen answer checks (comma-separated issue codes). */
    fun explanationIssue(
        solution: String,
        explanation: String,
        answerTexts: List<String>,
        options: List<String>,
        info: OptionLabelInfo,
        cyrillicContext: Boolean
    ): String {
        if (answerTexts.isEmpty() || options.size < 2) return ""
        val out = mutableListOf<String>()
        declaredAnswerIssue(solution, explanation, answerTexts, options, info, cyrillicContext)
            .takeIf { it.isNotBlank() }?.let { out.add(it) }
        if (answerTexts.size == 1) {
            numericSignIssue(solution, explanation, answerTexts[0], options)
                .takeIf { it.isNotBlank() }?.let { out.add(it) }
        }
        return out.joinToString(",")
    }
}
