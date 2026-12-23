package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OptionResolverTest {

    @Test
    fun detectsNumericLabelsWithParensAndDots() {
        val a = OptionResolver.inferOptionLabels(listOf("1) 3", "2) 4", "3) 5", "4) 6"))
        assertEquals("numeric", a.style)
        assertEquals(listOf("1", "2", "3", "4"), a.labels)

        val b = OptionResolver.inferOptionLabels(listOf("1. Київ", "2. Львів", "3. Одеса"))
        assertEquals("numeric", b.style)
        assertEquals(listOf("1", "2", "3"), b.labels)
    }

    @Test
    fun detectsLetterLabels() {
        val latin = OptionResolver.inferOptionLabels(listOf("A. one", "B. two", "C. three", "D. four"))
        assertEquals("latin", latin.style)
        assertEquals(listOf("A", "B", "C", "D"), latin.labels)

        val cyr = OptionResolver.inferOptionLabels(listOf("А) Київ", "Б) Львів", "В) Одеса", "Г) Харків"))
        assertEquals("cyrillic", cyr.style)
        assertEquals(listOf("А", "Б", "В", "Г"), cyr.labels)

        val spaced = OptionResolver.inferOptionLabels(listOf("A one", "B two", "C three"))
        assertEquals("latin", spaced.style)
    }

    @Test
    fun doesNotMistakeValuesForLabels() {
        val bareNumbers = OptionResolver.inferOptionLabels(listOf("1", "2", "3", "4"))
        assertEquals("none", bareNumbers.style)

        val decimals = OptionResolver.inferOptionLabels(listOf("1.5", "2.5", "3.5", "4.5"))
        assertEquals("none", decimals.style)

        val abbreviations = OptionResolver.inferOptionLabels(listOf("м. Київ", "с. Львів", "м. Одеса", "с. Суми"))
        assertEquals("none", abbreviations.style)

        val valuesWithLabels = OptionResolver.inferOptionLabels(listOf("1) 5", "2) 7", "3) 9", "4) 11"))
        assertEquals("numeric", valuesWithLabels.style)
    }

    @Test
    fun stripsLabelsForMatchingShortOptions() {
        val options = listOf("1) 5", "2) 7", "3) 9", "4) 11")
        assertEquals(listOf(1), OptionResolver.matchOptionIndexes("7", options))
        assertEquals(listOf(1), OptionResolver.matchOptionIndexes("2) 7", options))
        assertEquals(listOf(0), OptionResolver.matchOptionIndexes("5", options))
        assertEquals(listOf(3), OptionResolver.matchOptionIndexes("11", options))
    }

    @Test
    fun matchesSuperscriptsDashesAndSpaces() {
        val options = listOf("A. D = b² − 4ac", "B. D = b² + 4ac", "C. D = 4ac - b2")
        assertEquals(listOf(0), OptionResolver.matchOptionIndexes("D = b2 - 4ac", options))
        assertEquals(listOf(0), OptionResolver.matchOptionIndexes("D=b²−4ac", options))
    }

    @Test
    fun resolvesLettersAndNumbersToVisibleLabels() {
        val numeric = OptionResolver.inferOptionLabels(listOf("1) 3", "2) 4", "3) 5", "4) 6"))
        val opts = listOf("1) 3", "2) 4", "3) 5", "4) 6")
        assertEquals("2" to 1, OptionResolver.resolveAnswer("4", "B", opts, numeric, false).let { it.second to it.first })
        assertEquals("2" to 1, OptionResolver.resolveAnswer("2) 4", "B", opts, numeric, false).let { it.second to it.first })
        assertEquals("3" to 2, OptionResolver.resolveAnswer("", "C", opts, numeric, false).let { it.second to it.first })
        assertEquals("2" to 1, OptionResolver.resolveAnswer("", "2", opts, numeric, false).let { it.second to it.first })

        val cyrOpts = listOf("А. Київ", "Б. Львів", "В. Одеса", "Г. Харків")
        val cyr = OptionResolver.inferOptionLabels(cyrOpts)
        assertEquals("Б" to 1, OptionResolver.resolveAnswer("Львів", "B", cyrOpts, cyr, true).let { it.second to it.first })
        assertEquals("Б" to 1, OptionResolver.resolveAnswer("", "B", cyrOpts, cyr, true).let { it.second to it.first })
        assertEquals("В" to 2, OptionResolver.resolveAnswer("", "В", cyrOpts, cyr, true).let { it.second to it.first })
    }

    @Test
    fun parseResultHandlesNumericLabelsAndValueConfusion() {
        val raw = """
            {
              "solution": "2+2=4",
              "question": "Оберіть правильну відповідь",
              "options": ["1) 3", "2) 4", "3) 5", "4) 6"],
              "answers": [{"text": "4", "letter": "B", "input": false, "x": 10, "y": 20, "w": 100, "h": 40}],
              "explanation": "2+2=4",
              "confidence": 0.99
            }
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(1, r.answers.size)
        assertEquals("2", r.answers[0].letter)
        assertEquals("2) 4", r.answers[0].text)
    }

    @Test
    fun parseResultHandlesNumericLabelReturnedAsLetterAndTextValue() {
        val raw = """
            {"question":"Оберіть число","options":["1. 5","2. 7","3. 9","4. 11"],
             "answers":[{"text":"2. 7","letter":"2"}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals("2", r.answers[0].letter)
    }

    @Test
    fun parseResultHandlesUnknownOptionsListAndTopLevelLetter() {
        val raw = """
            {"solution":"...","question":"Столиця України?","question_box":{"x":10,"y":10,"w":300,"h":80},
             "options":["А. Київ","Б. Львів","В. Одеса"],
             "letter":"A","text":"Київ","explanation":"Київ — столиця","confidence":0.98}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(1, r.answers.size)
        assertEquals("А", r.answers[0].letter)
        assertEquals("А. Київ", r.answers[0].text)
        assertNotNull(r.questionBox)
    }

    @Test
    fun parseResultSupportsManyOptionsBeyondH() {
        val opts = (0 until 15).joinToString(",") { i -> "\"${('A' + i)}. option ${i + 1}\"" }
        val raw = """
            {"question":"Many","options":[$opts],"answers":[{"text":"M. option 13","letter":"M"}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals("M", r.answers[0].letter)
        assertEquals(15, r.options.size)
    }

    @Test
    fun parseResultSplitsPackedMultiAnswersAndMatchesShortOptions() {
        val raw = """
            {"question":"Оберіть кілька","options":["1) Так","2) Ні","3) Можливо"],
             "answers":[{"text":"Так • Можливо","letter":"","input":false}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(listOf("1", "3"), r.answers.map { it.letter })
        assertEquals(listOf("1) Так", "3) Можливо"), r.answers.map { it.text })
    }

    @Test
    fun parseResultRepairsLatexEscapesAndFences() {
        val raw = "```json\n{\"solution\":\"a \\cdot b = 6\",\"question\":\"2*3?\",\"options\":[\"5\",\"6\",\"7\"],\"answers\":[{\"text\":\"6\",\"letter\":\"B\"}],\"confidence\":0.9}\n```"
        val r = AiClient.parseResult(raw)
        assertEquals("B", r.answers[0].letter)
        assertTrue(r.options.contains("6"))
    }

    @Test
    fun parseResultMapsMatchingPairLetterToVisibleCyrillicStyle() {
        val raw = """
            {"question":"Встановіть відповідність","options":["А. Київ","Б. Львів","В. Одеса"],
             "answers":[{"text":"1 — Львів","letter":"1-B"}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertTrue(r.answers[0].letter.startsWith("1-"))
        assertTrue(r.answers[0].letter.endsWith("Б"))
        assertEquals("1 — Львів", r.answers[0].text)
    }

    @Test
    fun detectsCyrillicLabelsWithGheAndDifferentAlphabetOrder() {
        val full = OptionResolver.inferOptionLabels(listOf("А. a", "Б. b", "В. c", "Г. d", "Ґ. e", "Д. f"))
        assertEquals("cyrillic", full.style)
        assertEquals(listOf("А", "Б", "В", "Г", "Ґ", "Д"), full.labels)
        val regular = OptionResolver.inferOptionLabels(listOf("А. a", "Б. b", "В. c", "Г. d", "Д. e"))
        assertEquals("cyrillic", regular.style)
        assertEquals(listOf("А", "Б", "В", "Г", "Д"), regular.labels)
    }

    @Test
    fun matchesDecimalCommasSuperscriptsOperatorsAndHomoglyphs() {
        val opts = listOf("A. 0,5", "B. 1/2 x²", "C. 2·3", "D. 10⁻²")
        assertEquals(listOf(0), OptionResolver.matchOptionIndexes("0.5", opts))
        assertEquals(listOf(1), OptionResolver.matchOptionIndexes("1/2 x^2", opts))
        assertEquals(listOf(2), OptionResolver.matchOptionIndexes("2×3", opts))
        assertEquals(listOf(3), OptionResolver.matchOptionIndexes("10^-2", opts))
        assertEquals(listOf(0), OptionResolver.matchOptionIndexes("0,5", listOf("0.5", "1,5")))
        assertEquals(listOf(0), OptionResolver.matchOptionIndexes("H2O", listOf("H₂O", "CO₂")))
        assertEquals(listOf(1), OptionResolver.matchOptionIndexes("1/2", listOf("¼", "½", "¾")))
        assertEquals(listOf(0), OptionResolver.matchOptionIndexes("6/3", listOf("6 ÷ 3", "6 + 3")))
    }

    @Test
    fun parseResultAcceptsTopLevelIndexesOnly() {
        val raw = """
            {"solution":"...","question":"Оберіть усі парні","options":["1) 2","2) 3","3) 4","4) 5"],
             "indexes":[0,2],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(listOf("1", "3"), r.answers.map { it.letter })
        assertEquals(listOf("1) 2", "3) 4"), r.answers.map { it.text })
    }

    @Test
    fun parseResultAcceptsTopLevelIndexOnlyWithNumericLabels() {
        val raw = """
            {"solution":"...","question":"2+2?","options":["1) 3","2) 4","3) 5","4) 6"],
             "index":1,"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(1, r.answers.size)
        assertEquals("2", r.answers[0].letter)
        assertEquals("2) 4", r.answers[0].text)
    }

    @Test
    fun parseResultAcceptsAnswerStringAndPrimitiveArray() {
        val r1 = AiClient.parseResult(
            """{"question":"2+2?","options":["1) 3","2) 4","3) 5"],"answer":"4"}"""
        )
        assertEquals("2", r1.answers[0].letter)
        assertEquals("2) 4", r1.answers[0].text)

        val r2 = AiClient.parseResult(
            """{"question":"Оберіть","options":["А. Так","Б. Ні","В. Можливо"],"answers":["Так","Можливо"]}"""
        )
        assertEquals(listOf("А", "В"), r2.answers.map { it.letter })
    }

    @Test
    fun parseResultAcceptsOptionObjectsAndLettersArray() {
        val raw = """
            {"question":"Число","options":[{"text":"1) 3"},{"text":"2) 4"},{"text":"3) 5"}],
             "answers":[{"letter":["B"],"text":["4"]}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(listOf("1) 3", "2) 4", "3) 5"), r.options)
        assertEquals("2", r.answers[0].letter)
        assertEquals("2) 4", r.answers[0].text)
    }

    @Test
    fun parseResultRepairsRawNewlinesAndTrailingCommas() {
        val raw = "{\n\"solution\":\"1. First line\n2. Second line\",\n\"question\":\"2+2?\",\n\"options\":[\"1) 3\",\"2) 4\",\"3) 5\",],\n\"answers\":[{\"text\":\"4\",\"letter\":\"B\",},],\n}"
        val r = AiClient.parseResult(raw)
        assertEquals("2", r.answers[0].letter)
        assertEquals("2) 4", r.answers[0].text)
    }

    @Test
    fun parseResultSplitsPackedLetters() {
        val raw = """
            {"question":"Оберіть усі парні","options":["1) 2","2) 3","3) 4","4) 5"],
             "answers":[{"letter":"1, 3","text":""}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(listOf("1", "3"), r.answers.map { it.letter })
        assertEquals(listOf("1) 2", "3) 4"), r.answers.map { it.text })
    }

    @Test
    fun parseResultHandlesNestedAnswerObjectAndPlainText() {
        val nested = AiClient.parseResult(
            """{"question":"2+2?","options":["1) 3","2) 4","3) 5"],"answer":{"text":"4","letter":"B"}}"""
        )
        assertEquals("2", nested.answers[0].letter)
        assertEquals("2) 4", nested.answers[0].text)

        val typed = AiClient.parseResult("42")
        assertEquals("42", typed.answers[0].text)
        assertEquals("", typed.answers[0].letter)

        val letter = AiClient.parseResult("Б")
        assertEquals("Б", letter.answers[0].letter)
    }

    @Test
    fun matchesMixedHomoglyphOptionLabelsFromVisionModels() {
        val opts = listOf("A. 2; −2", "B. 2", "С. −2", "D. 0")
        assertEquals(listOf(2), OptionResolver.matchOptionIndexes("С. −2", opts))
        val info = OptionResolver.inferOptionLabels(opts)
        assertEquals("latin", info.style)
        assertEquals(listOf("A", "B", "C", "D"), info.labels)
        assertEquals(2 to "C", OptionResolver.resolveAnswer("С. −2", "С", opts, info, true))
    }

    @Test
    fun parseResultSplitsPackedTextEvenWhenLetterAlsoPacked() {
        val raw = """
            {"question":"Оберіть усі парні","options":["1) 2","2) 3","3) 4","4) 5"],
             "answers":[{"text":"2 • 4","letter":"A, C"}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(listOf("1", "3"), r.answers.map { it.letter })
        assertEquals(listOf("1) 2", "3) 4"), r.answers.map { it.text })
    }

    @Test
    fun parseResultRepairsStrayTopLevelBraceFromVisionModel() {
        val raw = """{"solution":"апостроф у слові об'єм"},"question":"У якому слові пишеться апостроф?","question_box":{"x":46,"y":95,"w":720,"h":170},"options":["А. об'єм","Б. бюджет","В. свято","Г. дебют"],"answers":[{"text":"А. об'єм","letter":"А","input":false,"x":46,"y":190,"w":948,"h":260}],"explanation":"...","confidence":1,"needs_search":false,"search_query":""}"""
        val r = AiClient.parseResult(raw)
        assertEquals(4, r.options.size)
        assertEquals(1, r.answers.size)
        assertEquals("А", r.answers[0].letter)
        assertEquals("А. об'єм", r.answers[0].text)
        assertNotNull(r.answers[0].box)
        assertNotNull(r.questionBox)
    }

    @Test
    fun parseResultCollapsesSeparateRootsIntoCombinedOption() {
        val opts = listOf("A. 7", "B. −7", "C. 7; −7", "D. 14")
        val raw = """{"question":"Розв'яжіть рівняння x² = 49 (усі корені)","options":["A. 7","B. −7","C. 7; −7","D. 14"],"answers":[{"text":"A. 7","letter":"A"},{"text":"B. −7","letter":"B"}],"confidence":0.9}"""
        val r = AiClient.parseResult(raw)
        assertEquals(1, r.answers.size)
        assertEquals("C", r.answers[0].letter)
        assertEquals("C. 7; −7", r.answers[0].text)

        // Genuine multi-select must not be collapsed even if wording has "усі".
        val multi = OptionResolver.collapseAllRootsChoice(
            listOf(0, 1), listOf("A. 7", "B. −7", "C. 7; −7"), "Оберіть усі корені"
        )
        assertEquals(listOf(0, 1), multi)
    }

    @Test
    fun parseResultRepairsDuplicateBoxKeysKeepingTopLeftPair() {
        val raw = """{"solution": "2x+3=7 => x=2", "question": "Чому дорівнює x?", "question_box": {"x": 48, "y": 104, "x": 908, "y": 161, "w": 863, "h": 70}, "options": ["1. 1", "2. 2", "3. 3", "4. 4"], "answers": [{"text": "2. 2", "letter": "2", "input": false, "x": 46, "y": 275, "x": 907, "y": 344, "w": 861, "h": 69}], "confidence": 1.0}"""
        val r = AiClient.parseResult(raw)
        val b = r.answers[0].box!!
        assertEquals(46, b.x)
        assertEquals(275, b.y)
        assertEquals(861, b.w)
        assertEquals(69, b.h)
        val qb = r.questionBox!!
        assertEquals(48, qb.x)
        assertEquals(104, qb.y)
        assertEquals(863, qb.w)
        assertEquals(70, qb.h)
    }

    @Test
    fun parseResultPreservesPackedMultiMatchingPairs() {
        val raw = """{"question":"Встановіть відповідність","options":["А. Київ","Б. Львів","В. Одеса"],"answers":[{"text":"1-В. Одеса • 2-Б. Львів","letter":"1-В, 2-Б"}],"confidence":0.9}"""
        val r = AiClient.parseResult(raw)
        assertEquals(2, r.answers.size)
        assertEquals(listOf("1-В", "2-Б"), r.answers.map { it.letter })
        assertEquals(listOf("1-В. Одеса", "2-Б. Львів"), r.answers.map { it.text })
    }

    @Test
    fun parseResultRepairsGeminiBareIdDoubleKey() {
        val raw = """{
  "solution": "2+2=4",
  "question": "Обчисліть: 2 + 2",
  "question_box": { "x": 46, "y": 105, "w": 464, "h": 32 },
  "options": [ "А. 3", "Б. 4", "В. 5", "Г. 6" ],
  "answers": [ { "text": "Б. 4", "letter": "Б", "input": false, "x": 46, "y": 239, "w": 904, "h": 69 } ],
  "explanation": "Сума чисел 2 і 2 дорівнює 4.",
  "confidence": 1.0,
  "needs_search": false,
  id: "search_query": ""
}"""
        val r = AiClient.parseResult(raw)
        assertEquals(4, r.options.size)
        assertEquals("Б", r.answers[0].letter)
        assertEquals("Б. 4", r.answers[0].text)
        assertNotNull(r.answers[0].box)
    }

    @Test
    fun parseResultRepairsUnclosedMultilineSolutionBeforeNextKey() {
        val raw = """{"solution":"1. Обчислимо: 7 × 8 = 56.\n2. Відповідь B.\nletter":"Б","text":"56","explanation":"7 × 8 = 56","confidence":0.95}"""
        val r = AiClient.parseResult(raw)
        assertEquals(1, r.answers.size)
        assertEquals("Б", r.answers[0].letter)
        assertEquals("56", r.answers[0].text)
    }

    @Test
    fun parseResultParsesArrayBoxesAndQuestionBoxArrays() {
        val raw = """{"solution":"2x+3=7","question":"Чому дорівнює x?","question_box":[40,95,800,140],"options":["1. 1","2. 2","3. 3","4. 4"],"answers":[{"text":"2. 2","letter":"2","input":false,"x":[50,280,950,340]}],"confidence":1}"""
        val r = AiClient.parseResult(raw)
        assertEquals("2", r.answers[0].letter)
        val b = r.answers[0].box!!
        assertEquals(50, b.x)
        assertEquals(280, b.y)
        assertEquals(900, b.w)
        assertEquals(60, b.h)
        val qb = r.questionBox!!
        assertEquals(40, qb.x)
        assertEquals(95, qb.y)
        assertEquals(760, qb.w)
        assertEquals(45, qb.h)
    }

    @Test
    fun migratesRetiredGeminiModelsAndDropsThemFromPresets() {
        val ids = OwnProviders.presetModels("gemini").map { it.id }
        assertEquals(listOf("gemini-3.5-flash-lite", "gemini-3.1-flash-lite"), ids)
        assertEquals("gemini-3.5-flash-lite", OwnProviders.defaultModel("gemini"))
        assertTrue(ids.none { it == "gemini-2.5-flash-lite" || it == "gemini-3.8-flash" || it == "gemini-3.6-flash" })
        assertEquals(
            "gemini-3.5-flash-lite",
            OwnProviders.migrateModelId("gemini", "gemini-2.5-flash-lite")
        )
        assertEquals(
            "gemini-3.5-flash-lite",
            OwnProviders.migrateModelId("gemini", "gemini-3.8-flash")
        )
        assertEquals(
            "gemini-3.5-flash-lite",
            OwnProviders.migrateModelId("gemini", "gemini-3.6-flash")
        )
        assertEquals("gemini-3.8-flash", OwnProviders.migrateModelId("custom", "gemini-3.8-flash"))
        assertEquals("gemini-2.5-flash-lite", OwnProviders.migrateModelId("custom", "gemini-2.5-flash-lite"))
    }

    @Test
    fun migratesRetiredOpenRouterGemmaModelsAndDropsThemFromPresets() {
        val ids = OwnProviders.presetModels("openrouter").map { it.id }
        assertEquals(listOf("openrouter/free", "nvidia/nemotron-3.5-super-vl:free"), ids)
        assertEquals("openrouter/free", OwnProviders.defaultModel("openrouter"))
        assertTrue(
            ids.none {
                it == "google/gemma-4-31b-it:free" || it == "google/gemma-4-26b-a4b-it:free"
            }
        )
        assertEquals(
            "openrouter/free",
            OwnProviders.migrateModelId("openrouter", "google/gemma-4-31b-it:free")
        )
        assertEquals(
            "openrouter/free",
            OwnProviders.migrateModelId("openrouter", "google/gemma-4-26b-a4b-it:free")
        )
        assertEquals(
            "google/gemma-4-31b-it:free",
            OwnProviders.migrateModelId("custom", "google/gemma-4-31b-it:free")
        )
        val nemotron = OwnProviders.presetModels("openrouter")
            .first { it.id == "nvidia/nemotron-3.5-super-vl:free" }
        assertTrue(nemotron.speed.contains("10–25"))
        assertTrue(nemotron.note.contains("думає довго"))
    }

    @Test
    fun normalizesCustomProviderBaseUrlsWithFullChatEndpoint() {
        assertEquals(
            "https://api.example.com/v1",
            OwnProviders.normalizeCustomBaseUrl("https://api.example.com/v1/chat/completions")
        )
        assertEquals(
            "https://api.example.com/v1",
            OwnProviders.normalizeCustomBaseUrl("  https://api.example.com/v1/chat/completions/  ")
        )
        assertEquals(
            "https://api.example.com/v1",
            OwnProviders.normalizeCustomBaseUrl("https://api.example.com/v1/")
        )
        assertEquals(
            "https://api.example.com/v1",
            OwnProviders.normalizeCustomBaseUrl("https://api.example.com/v1")
        )
    }

    @Test
    fun detectsShuffledVisibleLabelsInsteadOfFallingBackToPositions() {
        // Real tests print labels out of order ("в) ...", "д) ...", "а) ...").
        val cyr = OptionResolver.inferOptionLabels(
            listOf("в) Марокко", "д) ЦАР", "а) Алжир", "б) Єгипет", "г) ПАР")
        )
        assertEquals("cyrillic", cyr.style)
        assertEquals(listOf("В", "Д", "А", "Б", "Г"), cyr.labels)

        val two = OptionResolver.inferOptionLabels(listOf("б) республіки", "а) монархії"))
        assertEquals("cyrillic", two.style)
        assertEquals(listOf("Б", "А"), two.labels)

        val latin = OptionResolver.inferOptionLabels(listOf("C. three", "A. one", "B. two"))
        assertEquals("latin", latin.style)
        assertEquals(listOf("C", "A", "B"), latin.labels)

        val numeric = OptionResolver.inferOptionLabels(listOf("2) 4", "1) 3", "3) 5"))
        assertEquals("numeric", numeric.style)
        assertEquals(listOf("2", "1", "3"), numeric.labels)
    }

    @Test
    fun shuffledLabelsDoNotTurnIntoPositionLetters() {
        val opts = listOf("в) Марокко", "д) ЦАР", "а) Алжир", "б) Єгипет", "г) ПАР")
        val info = OptionResolver.inferOptionLabels(opts)
        // The chosen option is "г) ПАР" (index 4) whose visible label is "Г".
        val (idx, label) = OptionResolver.resolveAnswer(
            text = "г) ПАР", rawLetter = "Г", options = opts, info = info, cyrillicContext = true
        )
        assertEquals(4, idx)
        assertEquals("Г", label)
    }

    @Test
    fun stillRejectsAmbiguousLabelSubsets() {
        // Only some options carry labels: cannot tell a real label from text.
        val partial = OptionResolver.inferOptionLabels(
            listOf("1. Цукрові буряки", "2. Картопля", "А. Крим, Придністров'я"))
        assertEquals("none", partial.style)
        // Duplicated labels are not a permutation either.
        val dup = OptionResolver.inferOptionLabels(listOf("А. a", "А. b", "В. c"))
        assertEquals("none", dup.style)
    }

    @Test
    fun consistencyIssueFlagsLetterTextMismatch() {
        val opts = listOf("A 11", "B 3", "C -9", "D -3")
        val info = OptionResolver.inferOptionLabels(opts)
        // Letter B points at "B 3" but the text says "D -3".
        assertEquals(
            "letter_text_mismatch",
            OptionResolver.consistencyIssue("D -3", "B", opts, info)
        )
        assertEquals("", OptionResolver.consistencyIssue("B 3", "B", opts, info))
        // Text that names no option at all.
        assertEquals(
            "text_no_option",
            OptionResolver.consistencyIssue("щось зовсім інше", "B", opts, info)
        )
        // Multi-answer / matching answers are skipped.
        assertEquals("", OptionResolver.consistencyIssue("B 3 • D -3", "B, D", opts, info))
    }

    @Test
    fun parseResultReportsIssueOnRawModelAnswer() {
        val raw = """
            {"question":"Виконай дії 4 - 8 =","options":["A 4","B -4","C 12","D 0"],
             "answers":[{"text":"A 4","letter":"B"}],"confidence":1}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals("letter_text_mismatch", r.answerIssue)

        val ok = """
            {"question":"Виконай дії 4 - 8 =","options":["A 4","B -4","C 12","D 0"],
             "answers":[{"text":"B -4","letter":"B"}],"confidence":1}
        """.trimIndent()
        assertEquals("", AiClient.parseResult(ok).answerIssue)
    }

    @Test
    fun parseResultNumericValuesWithoutLabelsUsesOrderLetter() {
        val raw = """
            {"question":"Яке число є простим?","options":["9","11","15","21"],
             "answers":[{"text":"11","letter":"Б"}],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(1, r.answers.size)
        assertEquals("11", r.answers[0].text)
        assertEquals("Б", r.answers[0].letter)
    }

    @Test
    fun parseResultRepairsUnescapedQuotesInsideStringValues() {
        val raw = """{
  "solution": "1. Перевіримо слова в рядку А: «осв\"ячений» має бути написане з апострофом. 2. У рядку В усі слова написані правильно: «чіпси», «купюра», «таксист» (в інших рядках скрізь замість апострофа використано лапки «"», що є грубою орфографічною помилкою). Тому рядок В є правильним.",
  "question": "У якому рядку правильно написано всі слова?",
  "question_box": { "x": 65, "y": 74, "w": 757, "h": 121 },
  "options": [
    "А осв\"ячений, ілюмінатор, бюджет",
    "Б мюзикл, рив\"єра, радіус",
    "В чіпси, купюра, таксист",
    "Г ательє, діплом, прем\"єра"
  ],
  "answers": [
    { "text": "В чіпси, купюра, таксист", "letter": "В", "input": false, "x": 65, "y": 240, "w": 506, "h": 32 }
  ],
  "explanation": "У рядку В немає помилок (у решті варіантів використано лапки замість апострофа).",
  "confidence": 1,
  "needs_search": false,
  "search_query": ""
}"""
        val r = AiClient.parseResult(raw)
        assertEquals(4, r.options.size)
        assertEquals(1, r.answers.size)
        assertEquals("В", r.answers[0].letter)
        assertEquals("В чіпси, купюра, таксист", r.answers[0].text)
        assertEquals("", r.answerIssue)
    }

    @Test
    fun parseResultKeepsMatchingPairsWithoutInventedLetters() {
        val raw = """
            {"solution":"2x → x² + C, cos x → sin x + C, 1/x → ln x + C, e^x → e^x + C",
             "question":"Установіть відповідність між функцією та її первісною.",
             "options":["2x","cos x","1/x, x > 0","e^x","sin x + C","x² + C","e^x + C","ln x + C"],
             "answers":[
               {"text":"2x — x² + C","letter":"Е"},
               {"text":"cos x — sin x + C","letter":"Д"},
               {"text":"1/x, x > 0 — ln x + C","letter":"В"},
               {"text":"e^x — e^x + C","letter":"Є"}
             ],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(4, r.answers.size)
        assertEquals(
            listOf("2x — x² + C", "cos x — sin x + C", "1/x, x > 0 — ln x + C", "e^x — e^x + C"),
            r.answers.map { it.text }
        )
        assertTrue(r.answers.all { it.letter.isEmpty() })
        assertEquals("", r.answerIssue)
    }

    @Test
    fun parseResultKeepsTrueFalseRowsWithStatementText() {
        val raw = """
            {"solution":"1 — так, 2 — так, 3 — так, 4 — ні",
             "question":"Позначте правдиві твердження про первісну та визначений інтеграл.",
             "options":["Якщо F′(x) = f(x), то F(x) + 7 також є первісною функції f(x).","Похідна функції x³ дорівнює 3x².","Якщо f(x) ≥ 0 на [a; b], то площа під графіком y = f(x) дорівнює ∫ від a до b f(x) dx.","Визначений інтеграл функції, що є від’ємною на всьому відрізку, обов’язково додатний."],
             "answers":[
               {"text":"1. F(x) + 7 — Правда","letter":""},
               {"text":"2. Похідна x³ — Правда","letter":""},
               {"text":"3. Площа під графіком — Правда","letter":""},
               {"text":"4. Від’ємна функція — Неправда","letter":""}
             ],"confidence":0.9}
        """.trimIndent()
        val r = AiClient.parseResult(raw)
        assertEquals(4, r.answers.size)
        assertEquals(listOf("1. Правда", "2. Правда", "3. Правда", "4. Неправда"), r.answers.map { it.text })
        assertTrue(r.answers.all { it.letter.isEmpty() })
        assertEquals("", r.answerIssue)
    }

    @Test
    fun parseResultShortensTrueFalseAnswersToWordsOnly() {
        val bare = """
            {"question":"Позначте правдиві твердження","options":["Твердження 1","Твердження 2","Твердження 3","Твердження 4"],
             "answers":[{"text":"Правда","letter":""},{"text":"Правда","letter":""},{"text":"Неправда","letter":""},{"text":"Правда","letter":""}],
             "confidence":0.9}
        """.trimIndent()
        val r1 = AiClient.parseResult(bare)
        assertEquals(listOf("1. Правда", "2. Правда", "3. Неправда", "4. Правда"), r1.answers.map { it.text })
        assertTrue(r1.answers.all { it.letter.isEmpty() })

        val inLetter = """
            {"question":"Позначте правдиві твердження","options":["Твердження 1","Твердження 2"],
             "answers":[{"text":"1. Твердження 1","letter":"Правда"},{"text":"2. Твердження 2","letter":"Неправда"}],
             "confidence":0.9}
        """.trimIndent()
        val r2 = AiClient.parseResult(inLetter)
        assertEquals(listOf("1. Правда", "2. Неправда"), r2.answers.map { it.text })
        assertTrue(r2.answers.all { it.letter.isEmpty() })
    }

    @Test
    fun resolveAnswerKeepsExactOptionWithDashAndSkipsPairText() {
        val opts = listOf("А. Київ — столиця України", "Б. Львів — місто", "В. Одеса — порт")
        val info = OptionResolver.inferOptionLabels(opts)
        val (idx, label) = OptionResolver.resolveAnswer("Київ — столиця України", "А", opts, info, true)
        assertEquals(0, idx)
        assertEquals("А", label)

        val cards = listOf("2x", "cos x", "1/x, x > 0", "e^x", "sin x + C", "x² + C", "e^x + C", "ln x + C")
        val cardInfo = OptionResolver.inferOptionLabels(cards)
        val (pairIdx, pairLabel) = OptionResolver.resolveAnswer("2x — x² + C", "Е", cards, cardInfo, true)
        assertEquals(-1, pairIdx)
        assertEquals("", pairLabel)
        assertEquals("", OptionResolver.consistencyIssue("2x — x² + C", "Е", cards, cardInfo))
    }
}
