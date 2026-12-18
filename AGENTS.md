# AGENTS.md

Guidance for coding agents working in this repository.

Before starting work, read `docs/STATE.md` (current state, open tasks, handoff notes) and `docs/DECISIONS.md` (why things are the way they are). At the end of a session, update `docs/STATE.md` with what changed, how it was verified, and what is next; commit the docs with your code.

## Project overview

Solver is a test-assistant app. The Android app shows a floating overlay bubble over other apps; tapping it captures the screen, sends the question directly to the provider the user connected with their own API key (BYOK), and displays the answer letter/text so the user can pick it on the test. A companion Cloudflare Worker + Safari userscript does the same directly inside iOS Safari (and highlights the correct option on the page); iOS answers also go straight to the user's provider. There is no shared server model pool.

Main components:

| Path | What it is |
|---|---|
| `app/` | Android app: Kotlin, Jetpack Compose, Material 3, package `com.testhelper.app` |
| `worker/worker.js` | Small Cloudflare Worker for the iOS userscript: anonymous stats (`POST /event`) and gate config (`GET /config`); no model calls |
| `userscript/solver-ios.user.js` | Userscript for Safari (Userscripts app), matches `naurok.com.ua`, `naurok.ua`, `vseosvita.ua`; calls the provider directly with the user's key |
| `stats-worker/` | Cloudflare Worker + D1 analytics backend, admin dashboard (`/admin`), gate config (`/api/config`), telemetry endpoint (`POST /event`); public model endpoints are closed |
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
- `app/build.gradle.kts` reads `.env` at Gradle configuration time and injects only infrastructure values into `BuildConfig` (`STATS_URL`, `STATS_TOKEN`, `UPDATE_URL`, `UPDATE_APK_URL`, `TG_CHANNEL_URL`). Add new variables to both `app/build.gradle.kts` and `.env.example`.
- **No provider or model API keys are bundled in the APK.** Solver is BYOK-only: the user adds a Gemini / Groq / OpenRouter / custom key in «Свій API-ключ», and answers go straight from the device to that provider. Never put the owner's provider keys (or a Telegram bot token) into `.env`, `BuildConfig`, tracked files, logs or public artifacts. The owner's old keys stay only in server-side D1 `llm_keys` and are not used by public endpoints.
- `public` build type inherits `release`, uses the debug signing config for in-place sideloading updates (do not switch to a custom release key without a migration plan — existing installs would fail signature verification), and sets `BuildConfig.VIDEO_SECTION = false`. That flag hides the filming/video UI and disables the scripted answers in `PresetAnswers.filming8`. `public` enables R8 minification + resource shrinking (`isMinifyEnabled = true`, `isShrinkResources = true`, `isDebuggable = false`) to strip dead filming code/resources and reduce heuristic antivirus flags; always smoke-test the resulting APK on an emulator (launch + settings). `release` has `isMinifyEnabled = false`.
- Worker secrets live in Cloudflare, not in the repo:
  - `worker/worker.js`: `SOLVER_TOKEN` (optional), optional `STATS_GATEWAY` service binding / `STATS_GATEWAY_URL`, D1 binding `DB`. No provider keys.
  - `stats-worker/worker.js`: `ADMIN_TOKEN`, `STATS_TOKEN`, `SITE_PASSWORD` (optional), `TG_BOT_TOKEN`, `TG_CHAT_ID`, `GITHUB_TOKEN` (optional mirror), `GITHUB_REPO` (optional); D1 binding must be named `DB`. Provider keys in D1 are archived for the owner only; public model endpoints are closed.
- Some READMEs describe older env var names (e.g. `DEEPSEEK_KEYS`). Trust the code as the source of truth.

## Android app

- `AssistantApplication` initializes `SettingsStore` and sends the launch telemetry event.
- `MainActivity.kt` (~100 KB, Compose UI) contains home/settings/history/prep ("Перевір себе") screens, permission flows (overlay, MediaProjection), settings writes, icon switching, update dialog, and Telegram channel link. Launcher icon aliases in `AndroidManifest.xml` must keep exactly one alias enabled.
- `AssistantService.kt` (~53 KB) is the foreground service (`mediaProjection|specialUse`). It owns the overlay bubble/card through `WindowManager`, captures with `ScreenCapturer`, and coordinates answers through `AiClient`. Check `GateChecker` before producing answers. Filming/video paths are gated by `BuildConfig.VIDEO_SECTION`.
- `AiClient.kt` handles all model calls, prompt construction and JSON parsing; `OptionResolver.kt` is the pure helper for option-label detection and answer matching (Latin/Ukrainian/numeric labels, no labels, homoglyphs, short numeric answers vs labels, multiple answers, matching pairs). There is **no server provider pool**: every answer goes directly to the user's chosen providers with the user's keys. Within the user's own keys/models/providers there is a silent fallback chain (see below); provider/limit errors are hidden until nothing can answer. Provider responses are parsed leniently: content arrays, `reasoning`/`reasoning_content` fields when content is empty (unless `finish_reason=length`), fences, raw newlines/control chars, trailing commas, LaTeX escapes, stray braces, unquoted keys, and common malformed key patterns are repaired; box fields accept `{x,y,w,h}`, `[x1,y1,x2,y2]`, `[x,y,w,h]`, `x1/y1/x2/y2` and nested `box/bbox`. `lastProviderCode` values are used by telemetry: `70` own Gemini, `71` own Groq, `72` own OpenRouter, `73` legacy own DeepSeek (old installs only), `74` own custom OpenAI-compatible API, `90`–`103` historical server-pool codes, `-1` unknown/scripted. Historical provider codes stay in raw `events` rows (archived export); the v2 dashboard intentionally does not show provider/key breakdowns.
- Own API keys (BYOK): `OwnProvider.kt` defines the ready presets Gemini, Groq, OpenRouter and «Інший» (custom); each preset ships free models with short notes, detailed descriptions, vision/speed info, approximate daily limits and reset rules (Gemini quota day: midnight Pacific; Groq/OpenRouter: midnight UTC; displayed times are always converted to Kyiv time). `SettingsStore` stores the selected provider, model, base URL, the ordered per-provider key list (`own_keys_<provider>`, migrating the old single `own_key_<provider>`), per-model daily usage counters (`quota_<provider>_<modelHash>`) that follow the provider's quota day, per-key/model 429 pauses (`model_paused_*`, `key_paused_*`) and OpenRouter live quota summed over keys (`live_quota_*`). Old `server`/DeepSeek values are migrated on init. Retired preset models are migrated on read: saved `gemini-2.5-flash-lite` (Google 404 for new keys) and `gemini-3.8-flash`/`gemini-3.6-flash` (hang/503 20+ s) become `gemini-3.5-flash-lite` (the default Gemini model), and saved `google/gemma-4-31b-it:free`/`google/gemma-4-26b-a4b-it:free` (OpenRouter upstream 429) become `openrouter/free` (the default OpenRouter model); custom base URLs may be entered as `…/v1` or full `…/v1/chat/completions` (suffix/trailing slashes are normalized on both platforms). Requests go directly from the device to the provider; keys are never sent to the stats worker or included in telemetry/logs.
- Silent fallback (`AiClient.postChain`): tries the selected provider/model with all its keys first; fallback models/providers (other models of the provider, other configured providers' default + other models, custom included) are interleaved round-robin by key index so many rate-limited keys on one model cannot starve the rest; max 36 attempts / 90 s, and the 90 s budget also caps the in-flight OkHttp call (iOS AbortController gets `min(75 s, remaining budget)`). 401/403 pause the key 10 min, 429/402 pause key+model until reset, 400/404 pause key+model 5 min, 5xx pause 1 min; paused pairs are skipped. 429 pause honors `Retry-After` (seconds/date), `X-RateLimit-Reset` (epoch seconds or ms), `retryDelay`/`retry in Ns`/Groq `try again in 11m10s`; temporary upstream 429 without hints pauses 60 s, daily-quota hints pause until the provider reset. An error is shown only when no model answered (calm generic message) or all are parked on pause. `testOwnProvider` checks every key of the provider and returns per-key lines; UI keys are always masked (`OwnProviders.maskKey`). Text mode («Перевір себе», `parseTextQuestionResult`) normalizes model choice letters to the visible option labels present in the question (Latin/Ukrainian/numeric) and drops hallucinated choice letters on typed/open questions.
- Model settings UI (`OwnKeyScreen` in `MainActivity.kt`, and the model list in the iOS userscript): each model row has a one-line `note` always visible, a «Детальніше» toggle that expands `details` + vision/speed/limit/reset text, and a «Ліміти й залишок» card with local today's requests, approximate remaining (multiplied by the number of keys), reset countdown in Kyiv time (ticks every 30 s), per-key pause status and — for OpenRouter — the exact remaining free requests from `GET /api/v1/key` (`free_model_daily_requests`) summed over keys. Groq/Gemini don't expose remaining quota over API, so their numbers are explicitly labelled approximate/local. Keys list supports adding several keys at once (Android: newlines/commas/semicolons, iOS: commas or one-by-one with «Зберегти») and deleting each key.
- Provider failures are shown with actionable Ukrainian text (bad key, no access to model, quota/limit, model not found, no connection) because there is no server fallback that could hide them. Never attach the key or raw provider body to those messages.
- `SettingsStore.kt` is a SharedPreferences-backed `object`. Call `SettingsStore.init(context)` before use (already done by `AssistantApplication`, `MainActivity`, and `AssistantService`). Setters queue setting-change events via `recordSettingChange()` for telemetry.
- `Telemetry.kt` posts events to `${STATS_URL}/event` with `X-Stats-Token`; it must stay fire-and-forget and fail silently. When `STATS_URL` is blank, tracking is a no-op. Do not let telemetry failures affect solving.
- `GateChecker.kt` is **fail-open**: remote kill switch, per-install bans, minimum version, and daily answer limit come from `${STATS_URL}/api/config?installId=...&vc=...`. A backend outage must never brick the app; cached decisions are used when offline.
- `UpdateChecker.kt` asks the owner's stats backend first at `${STATS_URL}/api/update?platform=android&vc=...&vn=...` (cached 2 h, re-checked on `ON_RESUME`, dismiss snoozes 48 h); when STATS_URL is blank or the endpoint fails, it falls back to the latest GitHub release of `arewfast535-wq/Solver` (asset named `Solver.apk`). The server response can control `title`, `notes`, `showLater`, `showTelegram`, `telegramUrl`, `showBanner`, `sha256`, `apkUrl`. Bump `versionCode` and `versionName` together in `app/build.gradle.kts` (or run `.\release.ps1 -Version <x.y.z>` to bump, build `assemblePublic`, and optionally publish with explicit owner-approved `-NotesFile`). In-app updates use `UpdateInstaller.kt` (download to `filesDir/updates`, verify optional SHA-256, package/versionCode/signature, open the system installer via `FileProvider` `${applicationId}.fileprovider`, `res/xml/file_paths.xml`) and `UpdateDialog.kt` (custom title/notes, optional «Пізніше»/Telegram buttons). The system installer always asks for one confirmation; `REQUEST_INSTALL_PACKAGES` is declared, and `app/src/debug/AndroidManifest.xml` enables cleartext only for debug download tests (public/release keep `usesCleartextTraffic=false`).
- `Presets.kt`, `Models.kt`, `OverlayViews.kt`, `ScreenCapturer.kt`, `AssistantTileService.kt` hold the remaining UI/data helpers.
- User-facing app copy is Ukrainian. Code comments are mostly English. Match existing style in the file you edit; these are large single-file modules, so prefer targeted edits over refactors.

## iOS userscript and worker

- `userscript/solver-ios.user.js` is a single plain-JS file with Userscripts metadata (`@version`, `@match`, `@updateURL`/`@downloadURL` pointing at raw `main`). `WORKER_URL`, `SOLVER_TOKEN` and `SCRIPT_VERSION` are hardcoded near the top; keep `@version` and `SCRIPT_VERSION` equal. Answers go **directly from Safari to the user's provider**: presets Gemini / Groq / OpenRouter (with free models) plus «Інший» (custom base URL + model + key). Each provider stores an ordered list of keys in `solver_keys` (strings from older versions are migrated to one-element lists; custom key mirrored to `solver_custom_key`); keys are masked in UI. Silent fallback tries the selected model with every key, then other models of the provider and other configured providers' models round-robin by key index (max 60 candidates, 36 attempts / 90 s, with a 75 s per-request abort timeout), pausing bad key/model pairs in `solver_limit_pause` (keyed by `prov|hash(key)|model`, `model='*'` = whole key; 429 pause uses the same Retry-After/reset/duration/Groq hints and temporary-upstream 60 s fallback as Android). Option labels (letters Latin/Ukrainian, digits 1..N, bare numeric values, no labels, homoglyphs), multi-select/matching/typed answers and malformed model JSON (raw newlines, trailing commas, stray braces, unquoted keys, unclosed `solution`, fences, reasoning fields) are handled by `normalizeAnswer`/`parseModelJson`; OpenRouter requests ask for `response_format: json_object`. Each model has a short note, a «Детальніше» toggle, and there is a «Ліміти й залишок» block (local `solver_usage` counters, reset countdown shown in Kyiv time, OpenRouter live quota summed over keys from `/api/v1/key` cached in `solver_or_quota`). Keys stay in `localStorage` and are never sent to the worker. The script sends `version: SCRIPT_VERSION` in `/event`, gets gate decisions from `/config`, and sends install/daily-open pings. Deploy `stats-worker` + `worker` before pushing a userscript version to `main`, otherwise new versions are still treated as `ios-script`. Version blocks in `control.blocked_versions` carry `platform: ios|android`; the admin dashboard shows `iOS-скрипт (старі версії)` for `ios-script` and `iOS-скрипт vX` rows for newer scripts.
- `worker/worker.js` is a deliberately small Cloudflare Worker default-export module: CORS, optional `X-Solver-Token` auth, in-memory rate limits (120/minute per IP, 20/minute per installId), `/event` stats pings into D1 `DB`, and `/config` gate proxy to `stats-worker` (`STATS_GATEWAY` binding or `STATS_GATEWAY_URL`, fail-open). It holds **no provider keys and no model chain**; `/solve` returns `410 own_key_required` so old scripts update instead of silently using a pool.
- Version block entries in `control.blocked_versions` store `platform: ios|android`, `reason` (the **full custom user-facing block text**; empty falls back to the default), plus optional `title`, `showTelegram`, `allowLater`, `telegramUrl`, `enabled`. `/api/config` returns `message` with `reason: ''` (old Android APKs don't append a duplicate «Причина:») and additive `title`, `showTelegram`, `allowLater`. `/api/config?platform=ios&vn=<version>` returns iOS blocks; the iOS notice honors `showTelegram`/`allowLater`/`title` and its "Потім" button snoozes for 60 minutes in `localStorage`. When blocked, the script still refuses to solve (no server-side enforcement anymore).

## Stats worker and D1

- `stats-worker/worker.js` (v2, 2026-12-18) serves `POST /event`, `GET /api/config` (Android and `platform=ios`), `GET /api/update` + `GET /api/update/apk/:id` (in-app APK distribution from D1 chunks), new `/admin` SPA with `/api/summary` / `/api/admin/*` APIs, `/api/export`, and a `scheduled` handler for the daily Telegram report. Public model endpoints `/api/llm`, `/api/search` and `/api/gateway/*` remain closed (`410 own_key_required`). The old key pool manager is gone from the UI; `llm_keys` is preserved and copied to `archived_llm_keys` (migration5) and only shown as history totals (requests/tokens) plus archived export. New tables: `releases`, `release_apk_chunks`, `presets`, `archive_snapshots`, `archive_chunks`, `archived_llm_keys`, `archived_control`, `archived_user_access`, `admin_actions`. Release uploads parse APK `AndroidManifest.xml` server-side (`parseApkMetadata`, exported named function) and store APK bytes as base64 chunks in D1 (row limit ~2 MB). Only one active release per platform; publishing activates it and deactivates others. `presets` kinds: `release`, `block`, `gate`, `ban`; `/api/admin/control` supports `save_block`/`toggle_block`/`delete_block`, `set_gate_settings`, `save_preset`/`delete_preset` in addition to legacy actions. `site_password` login accepts `SITE_PASSWORD`, `control.site_password`, or `ADMIN_TOKEN` when no site password is set.
- Fresh D1 databases use `stats-worker/schema.sql`. Existing databases use `migration.sql`, `migration2.sql`, `migration3.sql`, `migration4.sql`, then `migration5.sql` in order. Run migrations **before** deploying a worker that expects the new columns/tables (see comments in the SQL files). `migration5.sql` copies old pool/access rows into `archived_*` and creates the release/preset/archive tables; it deletes nothing.
- When changing the schema, update both `schema.sql` (fresh installs) and add the next numbered `migrationN.sql` (existing installs). Keep `EVENT_COLUMNS` / `EVENT_LEGACY_COLUMNS` and `insertEvent()` in `stats-worker/worker.js` aligned with the table columns.
- Local D1 backups/exports must stay in the gitignored `stats-worker/backups/` (they can contain old keys/user data). The pre-v2 production export is there; do not commit it.
- The stats worker is deployed by pasting into the Cloudflare dashboard or via wrangler if configured; there is no checked-in `wrangler.toml`. Follow `stats-worker/README.md` for the manual setup. Optional `GITHUB_TOKEN`/`GITHUB_REPO` mirror published releases to GitHub for old APK builds that still check the GitHub API.

## Update notices and release texts (strict approval rule)

Solver can show update notices in these ways:

- Stats site release (`/api/update`): the owner uploads the APK in `/admin` → «Оновлення», sets title/notes/presets and button toggles, and publishes it; `UpdateChecker.kt` reads it and `UpdateDialog.kt` shows it. Notes/title can also be mirrored to GitHub when `GITHUB_TOKEN` is configured.
- GitHub latest release of `arewfast535-wq/Solver` (fallback and old builds): `UpdateChecker.kt` reads `tag_name`, release `name`, and release `body` (notes).
- Remote gate/version-block messages: stored in D1 `control` (`gate_message`, `kill_message`, `outdated_message`, `blocked_versions`), returned by `/api/config`, shown by `GateChecker` / the iOS notice.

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
