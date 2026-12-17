# AGENTS.md

Guidance for coding agents working in this repository.

Before starting work, read `docs/STATE.md` (current state, open tasks, handoff notes) and `docs/DECISIONS.md` (why things are the way they are). At the end of a session, update `docs/STATE.md` with what changed, how it was verified, and what is next; commit the docs with your code.

## Project overview

Solver is a test-assistant app. The Android app shows a floating overlay bubble over other apps; tapping it captures the screen, sends the question to an LLM provider chain, and displays the answer letter/text so the user can pick it on the test. A companion Cloudflare Worker + Safari userscript does the same directly inside iOS Safari (and highlights the correct option on the page).

Main components:

| Path | What it is |
|---|---|
| `app/` | Android app: Kotlin, Jetpack Compose, Material 3, package `com.testhelper.app` |
| `worker/worker.js` | Cloudflare Worker backend for the iOS userscript (`POST /solve`, `/event`) |
| `userscript/solver-ios.user.js` | Userscript for Safari (Userscripts app), matches `naurok.com.ua`, `naurok.ua`, `vseosvita.ua` |
| `stats-worker/` | Cloudflare Worker + D1 analytics backend, admin dashboard (`/admin`), gate config (`/api/config`), telemetry endpoint (`POST /event`) |
| `docs/` | Project state (`STATE.md`) and decision log (`DECISIONS.md`); no screenshots are tracked |

## Build and verify

Requirements: JDK 17, Android SDK 35 (`local.properties`), Node.js for JS syntax checks. Gradle wrapper 8.9, AGP 8.7.3, Kotlin 2.0.21, `minSdk = 26`, `compileSdk = 35`.

From the repo root in PowerShell:

```powershell
.\gradlew.bat assembleDebug      # debug APK
.\gradlew.bat assemblePublic     # public download build (debug-signed, VIDEO_SECTION=false)
.\gradlew.bat assembleRelease    # release variant
.\gradlew.bat test
```

- There are currently no unit or instrumented test sources (`app/src/test`, `app/src/androidTest` are absent); JUnit is declared as a `testImplementation`, so `test` may be a no-op until tests are added. Gradle compilation is the main verification for Android changes.
- Build outputs are under `app/build/outputs/apk/`. `*.apk`, `*.mp4`, `.env`, `API.txt`, `For models.txt`, `local.properties` are gitignored — do not commit build artifacts or secrets.
- JavaScript has no test runner or `package.json`. Use syntax checks and ad-hoc Node scripts:

```powershell
node --check worker/worker.js
node --check stats-worker/worker.js
node --check userscript/solver-ios.user.js
```

- `stats-worker/worker.js` uses an in-memory fallback when no D1 binding (`env.DB`) is provided, so it can be imported as an ES module in Node and exercised with fake requests/events. `worker/worker.js` likewise skips D1 stats writes when `env.DB` is absent.

## Testing without polluting production statistics (read before any test)

- **Never send synthetic `/event` requests, fake installs, or manually insert test rows into the production D1 `solver-stats-db`.** The site is for real users only; test data must not appear in `/admin`, `/api/summary`, `/api/export`, or Telegram reports.
- Test devices are filtered twice: the server ignores events at ingestion when `manufacturer + model` matches `INTERNAL_DEVICE_RE` in `stats-worker/worker.js` and `worker/worker.js`, and old rows are filtered out of summaries/exports. The regex covers the owner phone `24116RACCG`, emulators (`sdk_gphone`, `emulator`, `Android SDK built for`, `Android-x86_64`, `generic_x86`, `vbox86`, `goldfish`, `ranchu`, `AOSP on IA`), and desktop/browser test traffic (`Web (Safari)`, `Android (browser)`). **Do not remove these patterns.**
- If you test with another real physical test device or a new emulator UA, add its model pattern to `INTERNAL_DEVICE_RE` in **both** `stats-worker/worker.js` and `worker/worker.js` before testing, or test against a local/mocked worker (see `stats-worker/README.md` — without a D1 binding the worker uses in-memory storage).
- When testing the dashboard with realistic data, copy/export events locally or use a fake DB; do not seed them into production D1.
- Devices that only have automatic launch events (`install`, `app_open`, `settings_snapshot`) are hidden from all site statistics until they perform a real action (run assistant, answer, `prep_used`, settings change, etc.). That is intentional; do not “fix” it by counting launch-only installs.

## Test devices and emulator

- The owner's personal phone is a Xiaomi `24116RACCG` (device codename `obsidian`), usually connected over `adb`. It is the owner's device: never treat it as a regular user device, and keep it matching `INTERNAL_DEVICE_RE` in both `stats-worker/worker.js` and `worker/worker.js` so its events never enter site statistics at all (the old separate internal filter was removed).
- An Android emulator is available for testing: AVD `Medium_Phone_API_37.0`. `adb` and `emulator` are not on `PATH`; use the Android SDK under `%LOCALAPPDATA%\Android\Sdk`:
  - `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe devices -l`
  - `%LOCALAPPDATA%\Android\Sdk\emulator\emulator.exe -avd Medium_Phone_API_37.0`
  - `adb install -r app\build\outputs\apk\debug\app-debug.apk`
- Emulator models (`sdk_gphone*`, `emulator`, `Android SDK built for*`, etc.) and browser test traffic are also classified as internal in `stats-worker/worker.js` and `worker/worker.js`; their events are dropped at ingestion and excluded from all statistics; do not remove them from `INTERNAL_DEVICE_RE`.

## Secrets and builds

- `.env` in the repo root is local-only and gitignored. Never commit it, print its values, or copy real keys into tracked files, logs, or public artifacts.
- `app/build.gradle.kts` reads `.env` at Gradle configuration time and injects values into `BuildConfig` (`SEARCH_KEY_FROM_BUILD`, `TG_BOT_TOKEN`, `TG_CHAT_ID`, `OPENROUTER_API_KEY`, `DL_API_KEY`, `VAAYA_API_KEY`, `PACKET_API_KEY`, `KADO_API_KEYS`, `STATS_URL`, `STATS_TOKEN`, `UPDATE_URL`, `UPDATE_APK_URL`, `TG_CHANNEL_URL`). Add new variables to both `app/build.gradle.kts` and `.env.example`.
- **Important:** `env` values are applied to every build type, including `public`. The keys in `.env` are dedicated **public** provider keys (created with large limits) that are intentionally bundled into the `public` APK so users get answers out of the box — the shared server is the default, and the optional «Свій API-ключ» screen exists only for a user's own provider key (never the owner's). A public build without the server keys cannot answer by default. Keep only those public keys in `.env`; never the owner's personal primary keys, because anything inside a published APK can be extracted.
- `public` build type inherits `release`, uses the debug signing config for in-place sideloading updates (do not switch to a custom release key without a migration plan — existing installs would fail signature verification), and sets `BuildConfig.VIDEO_SECTION = false`. That flag hides the filming/video UI and disables the scripted answers in `PresetAnswers.filming8`. `public` enables R8 minification + resource shrinking (`isMinifyEnabled = true`, `isShrinkResources = true`, `isDebuggable = false`) to strip dead filming code/resources and reduce heuristic antivirus flags; always smoke-test the resulting APK on an emulator (launch + settings). `release` has `isMinifyEnabled = false`.
- Worker secrets live in Cloudflare, not in the repo:
  - `worker/worker.js`: `SOLVER_TOKEN`, `OPENROUTER_API_KEY`, `KADO_KEYS` / `KADO_API_KEY`, `PACKET_API_KEY`, `VAAYA_API_KEY`, `EXA_API_KEY`; optional D1 binding `DB`.
  - `stats-worker/worker.js`: `ADMIN_TOKEN`, `STATS_TOKEN`, `TG_BOT_TOKEN`, `TG_CHAT_ID`, `OPENROUTER_API_KEY`; D1 binding must be named `DB`.
- Some READMEs describe older env var names (e.g. `DEEPSEEK_KEYS`). Trust the code as the source of truth.

## Android app

- `AssistantApplication` initializes `SettingsStore` and sends the launch telemetry event.
- `MainActivity.kt` (~100 KB, Compose UI) contains home/settings/history/prep ("Перевір себе") screens, permission flows (overlay, MediaProjection), settings writes, icon switching, update dialog, and Telegram channel link. Launcher icon aliases in `AndroidManifest.xml` must keep exactly one alias enabled.
- `AssistantService.kt` (~53 KB) is the foreground service (`mediaProjection|specialUse`). It owns the overlay bubble/card through `WindowManager`, captures with `ScreenCapturer`, and coordinates answers through `AiClient`. Check `GateChecker` before producing answers. Filming/video paths are gated by `BuildConfig.VIDEO_SECTION`.
- `AiClient.kt` handles all model calls, prompt construction, JSON parsing, provider fallback chain, and Exa web search. Server provider names and keys are internal only — nothing there is shown in the UI. `lastProviderCode` values are used by telemetry: `70` own Gemini, `71` own Groq, `72` own OpenRouter, `73` own DeepSeek, `74` own custom OpenAI-compatible API, `90` packet, `91` vaaya, `92` kado, `93` old OpenRouter Muse, `94` vaaya gpt-oss, `95` dl.new, `96` gemini, `97` groq, `98` NVIDIA NIM, `99` OpenRouter, `-1` unknown/scripted. If you change them, update `providerGroup()` in `stats-worker/worker.js` too.
- Own API keys (BYOK): `OwnProvider.kt` defines the Gemini/Groq/OpenRouter/DeepSeek/custom presets; `SettingsStore` stores the selected provider, model, base URL and per-provider key only in local SharedPreferences (`own_provider`, `own_key_<provider>`, `own_model_<provider>`, `own_base_<provider>`). Own-key requests go directly from the device to the provider and silently fall back to the shared gateway on any failure; never send these keys to the stats worker or include them in telemetry/logs.
- Provider/limit/model failures must stay hidden from users: `/api/llm` and `/api/gateway/*` return a calm generic message if every model fails, and `worker/worker.js` must not forward raw upstream errors. Content/user errors (missing question, empty messages, screenshot capture failure) must still be shown to the user.
- Server-side provider keys (Gemini, Groq, DL.new, Vaaya, Exa, NVIDIA NIM, OpenRouter) live in D1 `llm_keys` and are managed from `/admin`; never commit or print key values. Pool model selection: OpenRouter `qwen/qwen4-35b-a3b` primary + `deepseek/deepseek-v4.1-flash-1214` fallback; NVIDIA `qwen/qwen4-35b-a3b` non-thinking (see `docs/DECISIONS.md` for benchmark rationale).
- `SettingsStore.kt` is a SharedPreferences-backed `object`. Call `SettingsStore.init(context)` before use (already done by `AssistantApplication`, `MainActivity`, and `AssistantService`). Setters queue setting-change events via `recordSettingChange()` for telemetry.
- `Telemetry.kt` posts events to `${STATS_URL}/event` with `X-Stats-Token`; it must stay fire-and-forget and fail silently. When `STATS_URL` is blank, tracking is a no-op. Do not let telemetry failures affect solving.
- `GateChecker.kt` is **fail-open**: remote kill switch, per-install bans, minimum version, and daily answer limit come from `${STATS_URL}/api/config?installId=...&vc=...`. A backend outage must never brick the app; cached decisions are used when offline.
- `UpdateChecker.kt` checks the latest GitHub release of `arewfast535-wq/Solver` (cached 12 h, dismiss snoozes 48 h). The release tag supplies the version and the asset must be named exactly `Solver.apk`. Bump `versionCode` and `versionName` together in `app/build.gradle.kts`.
- `Presets.kt`, `Models.kt`, `OverlayViews.kt`, `ScreenCapturer.kt`, `AssistantTileService.kt` hold the remaining UI/data helpers.
- User-facing app copy is Ukrainian. Code comments are mostly English. Match existing style in the file you edit; these are large single-file modules, so prefer targeted edits over refactors.

## iOS userscript and worker

- `userscript/solver-ios.user.js` is a single plain-JS file with Userscripts metadata (`@version`, `@match`, `@updateURL`/`@downloadURL` pointing at raw `main`). `WORKER_URL`, `SOLVER_TOKEN` and `SCRIPT_VERSION` are hardcoded near the top; keep `@version` and `SCRIPT_VERSION` equal. It sends `version: SCRIPT_VERSION` in `/solve` and `/event`; `worker/worker.js` canonicalizes it to `ios-<version>` (`ios-script` when a legacy script sends no version). It reads question/options from the page, calls the worker, shows the letter, highlights the answer, optionally supports user-supplied providers/keys kept in `localStorage`, and sends install/daily-open pings to `/event`. Deploy `stats-worker` + `worker` before pushing a userscript version to `main`, otherwise new versions are still treated as `ios-script`. Version blocks in `control.blocked_versions` carry `platform: ios|android`; the admin dashboard shows `iOS-скрипт (старі версії)` for `ios-script` and `iOS-скрипт vX` rows for newer scripts.
- `worker/worker.js` is a Cloudflare Worker default-export module. It handles CORS, optional `X-Solver-Token` auth, in-memory rate limits (120 requests/minute per IP and 20/minute per installId — a whole class behind school NAT must fit), free-provider fallback chain (`callModel`), optional Exa search refinement when confidence is low, multi-answer/matching JSON output, and writes `answer_success` / `answer_error`/ping rows to D1 `DB` when bound. Stats failures must never break solving.
- Version block entries in `control.blocked_versions` store optional `platform: ios|android` and `reason`: `reason` is the **full custom user-facing block text** (not a "Причина:" suffix); empty `reason` falls back to the default message. `/api/config` returns it in `message` with `reason: ''` so old Android APKs don't append a duplicate «Причина:». The iOS block notice has a "Потім" button that snoozes the notice for 60 minutes in `localStorage` without disabling solve attempts.

## Stats worker and D1

- `stats-worker/worker.js` serves `POST /event`, `GET /api/config`, `GET /admin` (owner dashboard), `GET /api/summary` (JSON), `/api/export`, and admin control actions, plus a `scheduled` handler for the daily Telegram report.
- Fresh D1 databases use `stats-worker/schema.sql`. Existing databases use `migration.sql`, then `migration2.sql`, then `migration3.sql` in order. Run migrations **before** deploying a worker that expects the new columns/tables (see comments in the SQL files).
- When changing the schema, update both `schema.sql` (fresh installs) and add the next numbered `migrationN.sql` (existing installs). Keep `EVENT_COLUMNS` / `EVENT_LEGACY_COLUMNS` and `insertEvent()` in `stats-worker/worker.js` aligned with the table columns.
- The stats worker is deployed by pasting into the Cloudflare dashboard or via wrangler if configured; there is no checked-in `wrangler.toml`. Follow `stats-worker/README.md` for the manual setup.

## Update notices and release texts (strict approval rule)

Solver can show update notices in two ways:

- GitHub latest release of `arewfast535-wq/Solver`: `UpdateChecker.kt` reads `tag_name`, release `name`, and release `body` (notes) and `MainActivity.kt` shows the notes in the in-app update dialog.
- Remote gate message: `gate_message` stored in D1 `control`, returned by `/api/config`, and shown by `GateChecker`.

The model must never create, edit, publish, or schedule any update notice text on its own — including GitHub release title/notes, in-app update dialog text, `gate_message`, or Telegram posts. Before ANY of these is set or published, show the exact draft text to the user and wait for explicit approval. Bumping `versionCode`/`versionName`, building an APK, or preparing a release is not approval of the update text. After approval, use exactly the approved text.

## Releasing to users (strict approval rule)

The owner decides when a release happens. Implementing a feature, fixing a bug, running builds, bumping the version, committing, or preparing an APK is **not** permission to release — it only means the change is ready and waiting.

- Do not publish or distribute anything until the owner explicitly says to release it in the current conversation (e.g. "випускай", "публікуй", "відправ у відкритий доступ"). A previous release, an earlier "yes" for another change, or a general "make this feature" request is not permission.
- "Publishing" includes, at minimum: creating a GitHub release or uploading the APK anywhere; `git push` to `main` when it changes the userscript (`@updateURL` makes installed copies auto-update); deploying `worker/` or `stats-worker/` to Cloudflare; changing remote gate config (`gate_message`, bans, limits); posting to the Telegram channel.
- After finishing the work, stop at "built, verified, committed" and tell the owner what is ready. When in doubt whether an action reaches users, ask first.

## Working agreements

- Do not reformat or refactor unrelated code. Keep changes focused and consistent with surrounding code.
- Avoid adding new dependencies or build tooling unless the task requires it; the Android app uses a minimal stack (Compose, coroutines, OkHttp, org.json) and the workers/userscript are dependency-free single files.
- Preserve privacy/robustness behavior: telemetry is best-effort/silent, `GateChecker` stays fail-open, and secrets are never exposed in the UI.
- When touching user-facing flows, keep text in Ukrainian and use existing terminology (`Перевір себе`, `Поверх вікон`, etc.).
- Release/update texts: strictly follow the approval rule above — never set or publish update notices without the user's explicit approval of the exact text.
- **Releases are owner-triggered.** Build, verify and commit, then wait. Never create releases, upload APKs, deploy workers, push userscript changes to `main`, or post to Telegram until the owner explicitly says to release that specific change.
- Terminology for user-facing text and replies: refer to the floating overlay control simply as "кнопка" (the button); do not use diminutive or cutesy names for it.
- **Test user-facing changes on the build users will receive.** Use the `public` variant (`.\gradlew.bat assemblePublic`, install `app\build\outputs\apk\public\app-public.apk`) rather than the owner's debug/personal build. The owner's phone carries settings, keys and history that a regular user never has, and `public` hides the filming/video section, so a change that works on the debug build can still be broken for users.
- Public release APK asset must be named `Solver.apk`; publish only the `public` build, never the owner's personal/debug APK.
