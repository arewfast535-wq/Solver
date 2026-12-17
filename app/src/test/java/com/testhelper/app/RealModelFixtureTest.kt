package com.testhelper.app

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Optional real-model fixture check (enabled only when SOLVER_BENCH_FIXTURE is
 * set). It parses saved provider answers through the same Android parser used
 * by the app, so prompt/parser regressions are caught against real models.
 */
class RealModelFixtureTest {

    @Test
    fun androidScreenshotResponsesMatchExpectedAnswers() {
        val path = System.getenv("SOLVER_BENCH_FIXTURE")?.trim().orEmpty()
        if (path.isBlank() || !File(path).exists()) return
        val report = JSONObject(File(path).readText())
        val problems = mutableListOf<String>()
        var total = 0
        var passed = 0
        var nonJsonModelOutputs = 0
        var httpErrors = 0
        report.keys().forEach { modelName ->
            val rows = report.optJSONArray(modelName) ?: return@forEach
            for (i in 0 until rows.length()) {
                val row = rows.optJSONObject(i) ?: continue
                val id = row.optString("id", "?")
                val expected = row.optJSONObject("expected") ?: continue
                if (row.has("httpError")) {
                    httpErrors++
                    continue
                }
                val raw = row.optString("raw", "")
                if (!raw.contains('{')) {
                    // Model ignored the JSON instruction entirely (prose / truncated
                    // chain of thought). The app rejects it and falls back to the
                    // next model; this is not a parser bug.
                    nonJsonModelOutputs++
                    continue
                }
                total++
                val result = try {
                    AiClient.parseResult(raw)
                } catch (e: Exception) {
                    problems.add("$modelName/$id: parse failed ${e.message} raw=${raw.take(160)}")
                    continue
                }
                if (expected.optBoolean("typed", false)) {
                    val combinedText = result.answers.joinToString(" ") { it.text }
                    val ok = combinedText.contains(expected.optString("text", ""))
                    if (ok) passed++ else problems.add("$modelName/$id: typed got='$combinedText' raw=${raw.take(160)}")
                    continue
                }
                val expIdx = expected.optJSONArray("idx") ?: JSONArray()
                val expectedIdx = (0 until expIdx.length()).map { expIdx.optInt(it) }.sorted()
                val labelInfo = OptionResolver.inferOptionLabels(result.options)
                val cyr = labelInfo.style == "cyrillic" ||
                    (labelInfo.style == "none" && result.question.any { it in '\u0400'..'\u04FF' })
                val gotIdx = result.answers.map { ans ->
                    OptionResolver.matchOptionIndexes(ans.text, result.options).firstOrNull()
                        ?: OptionResolver.resolveLetterToLabel(ans.letter, result.options, labelInfo, cyr)
                            .let { lbl -> result.options.indices.firstOrNull { OptionResolver.labelForIndex(it, labelInfo, cyr) == lbl } ?: -1 }
                }.filter { it >= 0 }.sorted()
                val expectedLabel = expected.optString("label", "")
                val altLabels = expected.optJSONArray("altLabels")
                    ?.let { arr -> (0 until arr.length()).map { arr.optString(it) } }.orEmpty()
                val gotLabels = result.answers.joinToString(", ") { it.letter }
                val expectedText = expected.optString("text", "")
                val gotTexts = result.answers.joinToString(" • ") { it.text }
                val labelsOk = expectedLabel.isBlank() || gotLabels == expectedLabel || altLabels.contains(gotLabels)
                val textOk = expectedText.isBlank() ||
                    OptionResolver.normalizeForMatch(gotTexts).contains(OptionResolver.normalizeForMatch(expectedText))
                val boxesOk = expected.optBoolean("typed", false) || result.answers.all { it.box != null }
                if (gotIdx == expectedIdx && labelsOk && textOk && boxesOk) {
                    passed++
                } else {
                    problems.add(
                        "$modelName/$id: idx=$gotIdx expected=$expectedIdx labels='$gotLabels' expectedLabel='$expectedLabel' boxesOk=$boxesOk text='${gotTexts.take(80)}' raw=${raw.replace(Regex("\\s+"), " ").take(200)}"
                    )
                }
            }
        }
        println("REAL MODEL FIXTURE: $passed/$total passed (non-JSON model outputs skipped: $nonJsonModelOutputs, HTTP/rate-limit rows skipped: $httpErrors)")
        if (problems.isNotEmpty()) {
            println(problems.joinToString("\n"))
        }
        assertEquals("Real-model failures:\n" + problems.joinToString("\n"), total, passed)
        assertTrue(total > 0)
    }

    @Test
    fun androidTextModeResponsesMatchExpectedAnswers() {
        val path = System.getenv("SOLVER_BENCH_PREP_FIXTURE")?.trim().orEmpty()
        if (path.isBlank() || !File(path).exists()) return
        val report = JSONObject(File(path).readText())
        val problems = mutableListOf<String>()
        var total = 0
        var passed = 0
        var modelWrongAnswers = 0
        var nonJsonModelOutputs = 0
        report.keys().forEach { modelName ->
            val obj = report.optJSONObject(modelName) ?: return@forEach
            val rows = obj.optJSONArray("rows") ?: return@forEach
            for (i in 0 until rows.length()) {
                val row = rows.optJSONObject(i) ?: continue
                val id = row.optString("case", "?")
                val question = row.optString("question", "")
                val expected = row.optJSONObject("expected") ?: continue
                val raw = row.optString("raw", "")
                if (row.has("httpError") || !raw.contains('{')) {
                    nonJsonModelOutputs++
                    continue
                }
                total++
                val result = AiClient.parseTextQuestionResult(raw, question)
                if (result == null) {
                    problems.add("$modelName/$id: parse failed raw=${raw.replace(Regex("\\s+"), " ").take(200)}")
                    continue
                }
                val expText = expected.optString("text", "")
                val normText = OptionResolver.normalizeForMatch(result.text)
                val expNorm = OptionResolver.normalizeForMatch(expText)
                if (expected.optBoolean("typed", false)) {
                    if (expNorm.isBlank() || normText.contains(expNorm)) {
                        if (result.letter.isBlank()) passed++ else problems.add("$modelName/$id: typed got letter='${result.letter}' text='${result.text}'")
                    } else {
                        problems.add("$modelName/$id: typed got text='${result.text}' expected '$expText'")
                    }
                    continue
                }
                if (expected.optBoolean("multi", false)) {
                    val expLetters = expected.optJSONArray("letters")?.let { arr -> (0 until arr.length()).map { arr.optString(it) } }.orEmpty()
                    val expTexts = expected.optJSONArray("texts")?.let { arr -> (0 until arr.length()).map { arr.optString(it) } }.orEmpty()
                    val gotLetters = result.letter.split(Regex("[,;\\s]+")).map { it.trim() }.filter { it.isNotBlank() }.toSet()
                    val lettersOk = expLetters.all { it in gotLetters }
                    val textsOk = expTexts.all { normText.contains(OptionResolver.normalizeForMatch(it)) }
                    if (lettersOk && textsOk) passed++ else problems.add(
                        "$modelName/$id: multi got letter='${result.letter}' text='${result.text}' expected letters=$expLetters texts=$expTexts"
                    )
                    continue
                }
                val expLetter = expected.optString("letter", "")
                val alt = expected.optJSONArray("altLetter")?.let { arr -> (0 until arr.length()).map { arr.optString(it) } }.orEmpty()
                val labelOk = expLetter.isBlank() || result.letter == expLetter || alt.contains(result.letter)
                val textOk = expNorm.isBlank() || normText.contains(expNorm)
                if (labelOk && textOk) {
                    passed++
                } else {
                    // A coherent answer pointing to one real option (letter and
                    // text agree) that differs from the expected choice is a
                    // model accuracy miss, not a parser bug.
                    val qNorm = OptionResolver.normalizeForMatch(question)
                    val textInQuestion = normText.isNotBlank() && qNorm.contains(normText)
                    val letterInQuestion = result.letter.isNotBlank() &&
                        result.letter.split(Regex("[,;\\s]+")).filter { it.isNotBlank() }
                            .all { question.contains(it, ignoreCase = true) }
                    if (textInQuestion && letterInQuestion) {
                        modelWrongAnswers++
                    } else {
                        problems.add(
                            "$modelName/$id: got letter='${result.letter}' text='${result.text}' expected letter='$expLetter' text='$expText' raw=${raw.replace(Regex("\\s+"), " ").take(160)}"
                        )
                    }
                }
            }
        }
        println("REAL PREP FIXTURE: $passed/$total passed, $modelWrongAnswers coherent model-wrong answers (non-JSON model outputs skipped: $nonJsonModelOutputs)")
        if (problems.isNotEmpty()) println(problems.joinToString("\n"))
        assertEquals("Prep real-model parser failures:\n" + problems.joinToString("\n"), 0, problems.size)
        assertTrue(total > 0)
    }
}
