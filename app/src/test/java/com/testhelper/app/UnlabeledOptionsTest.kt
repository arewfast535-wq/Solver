package com.testhelper.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Regression tests for sites that show answer options without visible labels
 * (e.g. vseosvita: plain radio rows). The model is instructed to use order
 * letters (А/Б/В or A/B/C) in that case, so a letter-only answer must still
 * resolve to the right option and copy its text.
 */
class UnlabeledOptionsTest {

    private val ukrainianQuiz = """
        {
          "solution": "Ведмідь впадає в зимову сплячку.",
          "question": "Яка з цих тварин впадає в зимову сплячку?",
          "options": ["Заєць", "Ведмідь", "Лисиця", "Вовк"],
          "answers": [{"text": "Ведмідь", "letter": "Б", "input": false}],
          "explanation": "Ведмідь узимку спить.",
          "confidence": 0.99
        }
    """.trimIndent()

    private val englishTest = """
        {
          "question": "Edinburgh is the capital of ...",
          "options": ["Egypt", "India", "Scotland"],
          "answers": [{"text": "Scotland", "letter": "C", "input": false}],
          "confidence": 0.9
        }
    """.trimIndent()

    @Test
    fun textAnswerWithOrderLetterKeepsVisibleOrderLabel() {
        val result = AiClient.parseResult(ukrainianQuiz)
        assertEquals(1, result.answers.size)
        assertEquals("Б", result.answers[0].letter)
        assertEquals("Ведмідь", result.answers[0].text)
        assertEquals(false, result.labelsVisible)
        assertFalse(result.answers[0].textInferred)
    }

    @Test
    fun visibleLetterLabelsAreReportedAsVisible() {
        val raw = """
            {
              "question": "Оберіть правильний варіант",
              "options": ["А. Київ", "Б. Львів", "В. Одеса"],
              "answers": [{"text": "Б. Львів", "letter": "Б", "input": false}],
              "confidence": 0.9
            }
        """.trimIndent()
        val result = AiClient.parseResult(raw)
        assertEquals(1, result.answers.size)
        assertEquals("Б", result.answers[0].letter)
        assertEquals(true, result.labelsVisible)
    }

    @Test
    fun latinOrderLetterOnUkrainianOptionsMapsToCyrillicLabel() {
        val raw = """
            {
              "question": "Яка з цих тварин впадає в зимову сплячку?",
              "options": ["Заєць", "Ведмідь", "Лисиця", "Вовк"],
              "answers": [{"text": "Ведмідь", "letter": "B", "input": false}],
              "confidence": 0.9
            }
        """.trimIndent()
        val result = AiClient.parseResult(raw)
        assertEquals(1, result.answers.size)
        assertEquals("Б", result.answers[0].letter)
        assertEquals("Ведмідь", result.answers[0].text)
    }

    @Test
    fun letterOnlyAnswerResolvesByPositionWhenOptionsHaveNoLabels() {
        val raw = """
            {
              "question": "Яка з цих тварин впадає в зимову сплячку?",
              "options": ["Заєць", "Ведмідь", "Лисиця", "Вовк"],
              "answers": [{"text": "", "letter": "Б", "input": false}],
              "confidence": 0.9
            }
        """.trimIndent()
        val result = AiClient.parseResult(raw)
        assertEquals(1, result.answers.size)
        assertEquals("Б", result.answers[0].letter)
        assertEquals("Ведмідь", result.answers[0].text)
        assertTrue(result.answers[0].textInferred)
    }

    @Test
    fun letterOnlyLatinAnswerResolvesByPositionWhenOptionsHaveNoLabels() {
        val raw = """
            {
              "question": "Edinburgh is the capital of ...",
              "options": ["Egypt", "India", "Scotland"],
              "answers": [{"text": "", "letter": "C", "input": false}],
              "confidence": 0.9
            }
        """.trimIndent()
        val result = AiClient.parseResult(raw)
        assertEquals(1, result.answers.size)
        assertEquals("C", result.answers[0].letter)
        assertEquals("Scotland", result.answers[0].text)
    }

    @Test
    fun longSentenceOptionsWithoutLabelsKeepTheirPosition() {
        val raw = """
            {
              "question": "Укажіть речення з відокремленою обставиною",
              "options": [
                "Оленка підготувалася до всіх предметів, окрім математики.",
                "Ліс, осінній бунтар, розкидає червоні листівки.",
                "Дівчина, стрепенувшись, підняла голову.",
                "В небі, чистім і прозорім, сонце сяє."
              ],
              "answers": [{"text": "Дівчина, стрепенувшись, підняла голову.", "letter": "В", "input": false}],
              "confidence": 0.98
            }
        """.trimIndent()
        val result = AiClient.parseResult(raw)
        assertEquals(1, result.answers.size)
        assertEquals("В", result.answers[0].letter)
        assertEquals("Дівчина, стрепенувшись, підняла голову.", result.answers[0].text)
    }

    @Test
    fun catalogKnowsWhichFallbackModelsCannotSeeScreenshots() {
        assertEquals(false, OwnProviders.modelVision("groq", "openai/gpt-oss-120b"))
        assertEquals(true, OwnProviders.modelVision("groq", "qwen/qwen3.8-27b"))
        assertEquals(true, OwnProviders.modelVision("gemini", "gemini-3.5-flash-lite"))
        assertNull(OwnProviders.modelVision("custom", "any-model"))
        // GPT-OSS 20B was the weakest preset in the benchmark and was removed.
        assertNull(OwnProviders.modelVision("groq", "openai/gpt-oss-20b"))
    }

    @Test
    fun removedGptOss20bMigratesTo120b() {
        assertEquals(
            "openai/gpt-oss-120b",
            OwnProviders.migrateModelId("groq", "openai/gpt-oss-20b")
        )
        assertEquals(
            "openai/gpt-oss-20b",
            OwnProviders.migrateModelId("custom", "openai/gpt-oss-20b")
        )
    }

    @Test
    fun numericLetterOnlyAnswerResolvesByPosition() {
        val raw = """
            {
              "question": "Яка з цих тварин впадає в зимову сплячку?",
              "options": ["Заєць", "Ведмідь", "Лисиця", "Вовк"],
              "answers": [{"text": "", "letter": "2", "input": false}],
              "confidence": 0.9
            }
        """.trimIndent()
        val result = AiClient.parseResult(raw)
        assertEquals(1, result.answers.size)
        assertEquals("Ведмідь", result.answers[0].text)
    }
}
