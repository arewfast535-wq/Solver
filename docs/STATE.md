# Solver — стан проєкту (передача між сесіями)

> Оновлюй цей файл у кінці кожної сесії. На початку сесії читай його разом із `AGENTS.md` та `docs/DECISIONS.md`, а також перевіряй `git status` і `git log --oneline -5`.

## Поточний стан (2026-12-15)

- **Версія:** `1.3.1` (`versionCode = 7`) у `app/build.gradle.kts`.
- **Останній відомий кодовий коміт:** `b6afb9b` — "Stable reinstall IDs and exclude owner/emulator devices from statistics".
- **Робоче дерево:** після коміту документації — чисте, крім нетрекнутих маркетингових матеріалів (див. нижче).
- **Залежності/тулінг:** без змін; як і раніше, немає unit/instrumented тестів (`app/src/test`, `app/src/androidTest` відсутні).

## Що зроблено нещодавно (`b6afb9b`)

- **Стабільний `installId`:** у `SettingsStore.kt` id тепер обчислюється локально як SHA-256 від `"solver-install:" + ANDROID_ID` (перші 32 hex-символи у форматі UUID) і переживає перевстановлення. Старий випадковий id мігрує один раз: `Telemetry.kt` передає `migrateFrom`, а `stats-worker/worker.js` (`migrateInstallId`) переносить події та `user_access` на новий id.
- **Внутрішні пристрої:** у `stats-worker/worker.js` є `INTERNAL_DEVICE_RE` (телефон власника `24116RACCG` + емулятори). Такі пристрої не впливають на публічну статистику, експорт і алерти, але лишаються видимими в дашборді (`internal` у `perUser`, окремі скріншоти `stats-dashboard/04-internal-devices.png`, `05-internal-modal.png`).
- Оновлені скріншоти дашборда (`stats-dashboard/01-overview.png` … `03-device-modal.png`).

## Тестове середовище

- **Телефон власника:** Xiaomi `24116RACCG` (codename `obsidian`), зазвичай підключений через `adb` (у сесії 2026-12-15 був `mjyhi7fenjs47pai`). Це пристрій власника, не звичайний користувач; для телеметрії позначений як internal.
- **Емулятор:** AVD `Medium_Phone_API_37.0` (доступний для тестування).
- `adb` та `emulator` **не в `PATH`**, брати з `%LOCALAPPDATA%\Android\Sdk`:
  - `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe devices -l`
  - `%LOCALAPPDATA%\Android\Sdk\emulator\emulator.exe -avd Medium_Phone_API_37.0`
  - `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe install -r app\build\outputs\apk\debug\app-debug.apk`

## Відкриті питання / наступні кроки

- [ ] Перевірити, чи задеплоєно `stats-worker/worker.js` з коміту `b6afb9b` у Cloudflare (у репозиторії немає `wrangler.toml`; деплой ручний або через wrangler — підтвердити в користувача).
- [ ] Перевірити на телефоні/емуляторі стабільний `installId`, міграцію старого id та internal-фільтр у дашборді.
- [ ] Вирішити, чи комітити нетрекнуті маркетингові матеріали: `tiktok/`, `Result TikTok/`, `avatar-solver.png` (не додавати випадково до кодових комітів).
- [ ] Для тестів Android додати хоча б базові unit-тести (зараз їх немає; перевірка — компіляція Gradle).
- [ ] Будь-які тексти оновлень (GitHub release `name`/`body`, діалог оновлення в застосунку, `gate_message`, Telegram) — **лише після явного схвалення користувачем точного тексту** (див. `AGENTS.md`).

## Важливі нагадування

- Секрети — тільки в `.env` (gitignored) та Cloudflare; не друкувати й не комітити значення.
- UI українською; плаваючу кнопку в текстах і відповідях називати просто **«кнопка»**.
- Публічний APK має називатися `Solver.apk`; публічні збірки робити без персональних ключів із `.env`.
- `public` build не вирізає секрети з `.env` — стежити, щоб у публічний APK не потрапили приватні ключі.
- `.wrangler/` додано в `.gitignore` (містить локальний кеш wrangler, не комітити).

## Шаблон запису на кінець сесії

```markdown
### YYYY-MM-DD — <коротка тема>

- Зроблено:
- Перевірено (команди / результат):
- Не зроблено / наступні кроки:
- Рішення / нюанси (за потреби — додай у docs/DECISIONS.md):
- Стан деплою (worker / stats-worker / APK):
```
