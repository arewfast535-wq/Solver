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

}
