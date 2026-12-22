package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Deterministic answer verification checks added for accuracy (Package 1). */
class AnswerConsistencyTest {

    @Test
    fun detectsSingleChoiceQuestionWithSeveralAnswers() {
        assertEquals(
            "single_answer_multiple",
            OptionResolver.selectionIssue(
                question = "Оберіть одну правильну відповідь",
                answerCount = 2,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
        assertEquals(
            "single_answer_multiple",
            OptionResolver.selectionIssue(
                question = "Позначте правильну відповідь",
                answerCount = 2,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
        assertEquals(
            "single_answer_multiple",
            OptionResolver.selectionIssue(
                question = "Оберіть єдину правильну відповідь",
                answerCount = 2,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
        assertEquals(
            "",
            OptionResolver.selectionIssue(
                question = "Оберіть одну правильну відповідь",
                answerCount = 1,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
    }

    @Test
    fun detectsMultiChoiceQuestionWithWrongAnswerCount() {
        assertEquals(
            "multi_answer_missing",
            OptionResolver.selectionIssue(
                question = "Оберіть усі правильні твердження",
                answerCount = 1,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
        assertEquals(
            "answers_count_mismatch",
            OptionResolver.selectionIssue(
                question = "Оберіть дві правильні відповіді",
                answerCount = 1,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
        assertEquals(
            "",
            OptionResolver.selectionIssue(
                question = "Оберіть дві правильні відповіді",
                answerCount = 2,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
    }

    @Test
    fun allRootsAndMatchingTasksAreNotFlaggedAsMultiSelect() {
        // "усі корені" means one option listing all roots, not multi-select.
        assertFalse(OptionResolver.hasMultiChoiceCue("Розв'яжіть рівняння (усі корені)"))
        assertEquals(
            "",
            OptionResolver.selectionIssue(
                question = "Розв'яжіть рівняння x² = 49 (усі корені)",
                answerCount = 1,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
        // "відповідно" is an adverb, not a matching task.
        assertFalse(OptionResolver.isMatchingOrOrderingQuestion("Оберіть варіант відповідно до тексту"))
        assertTrue(OptionResolver.isMatchingOrOrderingQuestion("Встановіть відповідність між рядками"))
        assertEquals(
            "",
            OptionResolver.selectionIssue(
                question = "Встановіть відповідність",
                answerCount = 1,
                allChoiceAnswers = true,
                matchingLike = false
            )
        )
    }

    @Test
    fun detectsPluralStatementQuestionsAsMultiSelect() {
        val pluralEquations = "Які з рівностей є тотожностями для всіх допустимих значень змінних?"
        assertTrue(OptionResolver.hasMultiChoiceCue(pluralEquations))
        assertEquals(
            "multi_answer_missing",
            OptionResolver.selectionIssue(pluralEquations, answerCount = 1, allChoiceAnswers = true, matchingLike = false)
        )
        assertEquals(
            "",
            OptionResolver.selectionIssue(pluralEquations, answerCount = 2, allChoiceAnswers = true, matchingLike = false)
        )
        assertTrue(OptionResolver.hasMultiChoiceCue("Які твердження про степінь є правильними?"))
        assertTrue(OptionResolver.hasMultiChoiceCue("Які з наведених формул задають функцію?"))
        // Value/root questions may have one option listing all values ("±3").
        assertFalse(OptionResolver.hasMultiChoiceCue("Які значення змінної x входять до ОДЗ?"))
        assertFalse(OptionResolver.hasMultiChoiceCue("Які з наведених чисел є коренями рівняння?"))
    }

    @Test
    fun detectsSingularQuestionWithSeveralAnswers() {
        val singular = "У якому слові на місці пропуску пишеться м'який знак?"
        assertEquals(
            "single_answer_multiple",
            OptionResolver.selectionIssue(singular, answerCount = 2, allChoiceAnswers = true, matchingLike = false)
        )
        assertEquals(
            "",
            OptionResolver.selectionIssue(singular, answerCount = 1, allChoiceAnswers = true, matchingLike = false)
        )
        assertEquals(
            "single_answer_multiple",
            OptionResolver.selectionIssue("Який запис є стандартним виглядом числа?", answerCount = 2, allChoiceAnswers = true, matchingLike = false)
        )
    }

    @Test
    fun parseResultFlagsPluralAndSingularSelectionMismatches() {
        val plural = """
            {"question":"Які з рівностей є тотожностями?",
             "options":["А. a(b+c)=ab+ac","Б. (a+b)²=a²+b²","В. a⁻ⁿ=1/aⁿ"],
             "answers":[{"text":"А. a(b+c)=ab+ac","letter":"А"}],"confidence":0.99}
        """.trimIndent()
        assertTrue(AiClient.parseResult(plural).answerIssue.contains("multi_answer_missing"))

        val singular = """
            {"question":"У якому слові пишеться м'який знак?",
             "options":["А. н..анс","Б. біл..ярд","В. прем..єра"],
             "answers":[{"text":"А. н..анс","letter":"А"},{"text":"Б. біл..ярд","letter":"Б"}],"confidence":0.95}
        """.trimIndent()
        assertTrue(AiClient.parseResult(singular).answerIssue.contains("single_answer_multiple"))
    }

    @Test
    fun detectsDeclarationContradictingChosenLetter() {
        val opts = listOf("А. Київ", "Б. Львів", "В. Одеса")
        val info = OptionResolver.inferOptionLabels(opts)
        assertEquals(
            "solution_letter_mismatch",
            OptionResolver.declaredAnswerIssue(
                solution = "1. Столиця — Київ.\n2. Отже, правильна відповідь: В.",
                explanation = "",
                answerTexts = listOf("А. Київ"),
                options = opts,
                info = info,
                cyrillicContext = true
            )
        )
        // Same declaration as the chosen option is fine.
        assertEquals(
            "",
            OptionResolver.declaredAnswerIssue(
                solution = "Отже, правильна відповідь: А.",
                explanation = "",
                answerTexts = listOf("А. Київ"),
                options = opts,
                info = info,
                cyrillicContext = true
            )
        )
    }

    @Test
    fun ignoresNegatedDeclarationsAndVariableAssignments() {
        val opts = listOf("А. Київ", "Б. Львів", "В. Одеса")
        val info = OptionResolver.inferOptionLabels(opts)
        // "Варіант Б неправильний, тому правильна відповідь В" must not be
        // rejected just because the word "неправильний" appears nearby.
        assertEquals(
            "",
            OptionResolver.declaredAnswerIssue(
                solution = "Варіант Б неправильний, тому правильна відповідь: В.",
                explanation = "",
                answerTexts = listOf("В. Одеса"),
                options = opts,
                info = info,
                cyrillicContext = true
            )
        )
        // "неправильна відповідь B" is negation, not a declaration of B.
        val latin = listOf("A) 2", "B) 3", "C) 4")
        val latinInfo = OptionResolver.inferOptionLabels(latin)
        assertEquals(
            "",
            OptionResolver.declaredAnswerIssue(
                solution = "Відповідь: A. Неправильна відповідь B.",
                explanation = "",
                answerTexts = listOf("A) 2"),
                options = latin,
                info = latinInfo,
                cyrillicContext = false
            )
        )
        // "Відповідь: a = 3" is a math assignment, not option A.
        assertEquals(
            "",
            OptionResolver.declaredAnswerIssue(
                solution = "Відповідь: a = 3",
                explanation = "",
                answerTexts = listOf("B) 3"),
                options = latin,
                info = latinInfo,
                cyrillicContext = false
            )
        )
    }

    @Test
    fun detectsNumericDeclarationsOnlyWhenStandalone() {
        val opts = listOf("1) 3", "2) 4", "3) 5")
        val info = OptionResolver.inferOptionLabels(opts)
        assertEquals(
            "solution_letter_mismatch",
            OptionResolver.declaredAnswerIssue(
                solution = "Отже, відповідь: 2.",
                explanation = "",
                answerTexts = listOf("3) 5"),
                options = opts,
                info = info,
                cyrillicContext = false
            )
        )
        // "2 корені" is a count, not option 2.
        assertEquals(
            "",
            OptionResolver.declaredAnswerIssue(
                solution = "Відповідь: 2 корені.",
                explanation = "",
                answerTexts = listOf("3) 5"),
                options = opts,
                info = info,
                cyrillicContext = false
            )
        )
    }

    @Test
    fun detectsNumericSignContradictionInSolution() {
        val opts = listOf("А) 8,3", "Б) -8,3", "В) 3,1", "Г) -3,1")
        // Classic bug: model computes -3,1 + (-5,2) = -8,3 but picks +8,3.
        assertEquals(
            "solution_sign_mismatch",
            OptionResolver.numericSignIssue(
                solution = "1. -3,1 + (-5,2) = -8,3.\n2. Отже, результат -8,3.",
                explanation = "Сума дорівнює -8,3.",
                answerText = "А) 8,3",
                options = opts
            )
        )
        // Correct negative option is not flagged.
        assertEquals(
            "",
            OptionResolver.numericSignIssue(
                solution = "1. -3,1 + (-5,2) = -8,3.",
                explanation = "Сума дорівнює -8,3.",
                answerText = "Б) -8,3",
                options = opts
            )
        )
        // Intermediate negative mention followed by the final positive answer
        // (matching the chosen positive option) is not flagged.
        assertEquals(
            "",
            OptionResolver.numericSignIssue(
                solution = "1. Проміжне значення -8,3.\n2. Після перевірки відповідь 8,3.",
                explanation = "",
                answerText = "А) 8,3",
                options = opts
            )
        )
    }

    @Test
    fun parseResultFlagsSelectionIssueEvenAtHighConfidence() {
        val single = """
            {"question":"Оберіть одну правильну відповідь",
             "options":["А. Київ","Б. Львів","В. Одеса"],
             "answers":[{"text":"А. Київ","letter":"А"},{"text":"Б. Львів","letter":"Б"}],
             "confidence":1}
        """.trimIndent()
        assertTrue(AiClient.parseResult(single).answerIssue.contains("single_answer_multiple"))

        val multi = """
            {"question":"Оберіть усі правильні твердження",
             "options":["А. Київ","Б. Львів","В. Одеса"],
             "answers":[{"text":"А. Київ","letter":"А"}],
             "confidence":1}
        """.trimIndent()
        assertTrue(AiClient.parseResult(multi).answerIssue.contains("multi_answer_missing"))

        val okMulti = """
            {"question":"Оберіть усі правильні твердження",
             "options":["А. Київ","Б. Львів","В. Одеса"],
             "answers":[{"text":"А. Київ","letter":"А"},{"text":"В. Одеса","letter":"В"}],
             "confidence":1}
        """.trimIndent()
        assertEquals("", AiClient.parseResult(okMulti).answerIssue)
    }

    @Test
    fun parseResultFlagsExplanationContradiction() {
        val opts = """["А) 8,3","Б) -8,3","В) 3,1","Г) -3,1"]"""
        val raw = """
            {"solution":"1. -3,1 + (-5,2) = -8,3.","question":"Обчисліть -3,1 + (-5,2)",
             "options":$opts,
             "answers":[{"text":"А) 8,3","letter":"А"}],
             "explanation":"Сума дорівнює -8,3.","confidence":1}
        """.trimIndent()
        assertTrue(AiClient.parseResult(raw).answerIssue.contains("solution_sign_mismatch"))

        val letterRaw = """
            {"solution":"Столиця України — Київ. Відповідь: Б.","question":"Столиця України?",
             "options":["А. Київ","Б. Львів","В. Одеса"],
             "answers":[{"text":"А. Київ","letter":"А"}],"confidence":1}
        """.trimIndent()
        assertTrue(AiClient.parseResult(letterRaw).answerIssue.contains("solution_letter_mismatch"))

        val clean = """
            {"solution":"Столиця України — Київ. Відповідь: А.","question":"Столиця України?",
             "options":["А. Київ","Б. Львів","В. Одеса"],
             "answers":[{"text":"А. Київ","letter":"А"}],"confidence":1}
        """.trimIndent()
        assertEquals("", AiClient.parseResult(clean).answerIssue)
    }

    @Test
    fun parseResultCombinesIssueCodes() {
        // Letter/text mismatch and a contradictory solution declaration together.
        val raw = """
            {"solution":"Отже, правильна відповідь: В.","question":"2+2?",
             "options":["А) 3","Б) 4","В) 5"],
             "answers":[{"text":"Б) 4","letter":"В"}],"confidence":1}
        """.trimIndent()
        val issue = AiClient.parseResult(raw).answerIssue
        assertTrue(issue.contains("letter_text_mismatch"))
        assertTrue(issue.contains("solution_letter_mismatch"))
    }
}
