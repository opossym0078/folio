# Folio — читалка английских книг с умным переводом, озвучкой и синхронизацией с LexiLab

**Живое веб-приложение (GitHub Pages):** [https://opossym0078.github.io/folio/](https://opossym0078.github.io/folio/)

**Folio** — веб-приложение в тёплой книжной эстетике (вдохновлённое 2Books и Apple Books) для комфортного чтения книг на английском языке и пополнения словарного запаса.

Работает в **двух режимах**:
1. **Автономный статический PWA** ([opossym0078.github.io/folio/](https://opossym0078.github.io/folio/) или локальная папка `web/`) — работает без Python прямо в браузере, поддерживает офлайн и автообновления.
2. **С локальным Python-сервером (FastAPI)** — добавляет качественный Smart Reflow парсинг сложных PDF, серверный кэш переводов в SQLite и нейронную озвучку **Edge TTS** (`US` / `UK` голоса).

---

## Возможности

- **Форматы книг**: `.pdf`, `.epub`, `.fb2` (и `.fb2.zip`), `.docx`, `.txt`, `.md`.
- **Smart Reflow для PDF**: удаление повторяющихся колонтитулов и номеров страниц, склейка переносов слов (`won-derful`), восстановление абзацев и автоматическое разбиение по главам или секциям.
- **Перевод по клику на слово**: компактный поповер с русским переводом, транскрипцией IPA, озвучкой, кнопкой «Перевести предложение» и переходом к подробной карточке.
- **Подробная карточка слова**:
  - значения и примеры с русским переводом;
  - морфология, 3 формы глаголов (270+ неправильных глаголов), спряжение и таблица 12 времён + 4 Passive;
  - фразовые глаголы, синонимы и антонимы;
  - опциональный **AI-контекст** (Gemini или OpenAI, если указать свой API-ключ в настройках).
- **Перевод фраз и абзацев**: выделите фразу мышью для перевода или нажмите кнопку перевода рядом с абзацем.
- **Личный словарь, карточки (SM-2) и синхронизация с LexiLab**: сохранение слов с контекстом из книги, подсветка в тексте, интервальное повторение, экспорт в **CSV** и **Anki (TSV)**, а также автоматическая синхронизация в колоду **«Книги (Folio)»** в **LexiLab**.
- **Оформление и чтение**: 3 темы (`Бумага`, `Сепия`, `Ночь`), настройка шрифта и ширины колонки, режим свитка и **постраничный режим книги**, 2 встроенные демо-книги (О. Генри и Оскар Уайльд).

---

## Синхронизация с LexiLab

Folio напрямую интегрируется с [LexiLab](https://opossym0078.github.io/lexilab/) и добавляет все сохранённые слова из книг в отдельную колоду **«Книги (Folio)»** (`folio-books`):

1. **На одном домене (`opossym0078.github.io`) — мгновенно и без настроек**:
   - Обе версии (`folio/` и `lexilab/`) работают на одном origin `https://opossym0078.github.io/`.
   - Новые слова, добавленные в Folio, сразу попадают в `localStorage['lexilab_state_v1']` и появляются в открытой вкладке LexiLab без перезагрузки страницы.
   - Если в LexiLab на этом браузере уже настроена синхронизация через GitHub Gist, Folio автоматически подхватит её.
2. **Между устройствами и для Android APK — через код подключения `LL1:...`**:
   - Откройте **Настройки** в Folio → раздел **«Синхронизация с LexiLab»**.
   - Вставьте код подключения `LL1:...` из настроек LexiLab (или личный GitHub-токен с правом `gist`) и нажмите **«Подключить»**.
   - Все слова будут автоматически синхронизироваться через ваш файл `lexilab-progress.json` в GitHub Gist без затрагивания прогресса, SRS-статистики и других колод LexiLab.
   - В разделе **«Мой словарь»** также доступна кнопка ручной синхронизации **«Синхр. с LexiLab»**.

---

## Автообновление и CI/CD (GitHub Pages)

Каждый `push` в ветку `main` автоматически запускает `.github/workflows/deploy.yml`:
1. Проверяет синтаксис Service Worker и всех ES-модулей (`node --check`).
2. Прогоняет автотесты бэкенда (`server/test_server.py`).
3. Собирает деплой-бандл через `scripts/build_deploy.py`: валидирует пути, вычисляет SHA-256 хеши, проставляет `APP_VERSION` / `BUILD_NUMBER` / `BUNDLE_HASH` в `js/config.js` и уникальное имя кэша `folio-shell-b<N>-<hash>` в `sw.js`, генерирует `version.json`, `ota-manifest.json` и `.nojekyll`.
4. Публикует `_site/` на **GitHub Pages** (`https://opossym0078.github.io/folio/`).

Клиент периодически (при запуске, возврате во вкладку и каждые 15 минут) проверяет `version.json` и Service Worker (`updateViaCache: 'none'`). Когда выходит новая сборка, появляется баннер обновления — клик очищает старый кэш оболочки, активирует новый SW и перезагружает страницу.

---

## Быстрый старт (локальный запуск)

### Вариант 1: Локальный сервер с Python (рекомендуется для PDF и Edge TTS)

Требуется **Python 3.11+**.

**Windows (PowerShell):**
```powershell
.\start.ps1
```
Скрипт автоматически создаст виртуальное окружение (`.venv`, а при ограничениях Windows Controlled Folder Access / OneDrive — в `%LOCALAPPDATA%\FolioReader\.venv`), установит зависимости из `server/requirements.txt`, запустит сервер на `http://127.0.0.1:8765` и откроет приложение в браузере.

Параметры: `-Port 8765`, `-NoBrowser`, `-Reinstall`.

**macOS / Linux:**
```bash
chmod +x start.sh
./start.sh
```

**Ручной запуск:**
```bash
python -m venv .venv
# Windows: .venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
pip install -r server/requirements.txt
uvicorn server.main:app --host 127.0.0.1 --port 8765
```

### Вариант 2: Автономный статический PWA (без бэкенда)

Откройте [https://opossym0078.github.io/folio/](https://opossym0078.github.io/folio/) или раздайте `web/` локально:
```bash
python -m http.server 8080 -d web
```

---

## REST API локального сервера

| Метод и путь | Назначение |
| --- | --- |
| `GET /api/health` | Статус сервера и доступные возможности (`tts`, `parse`, `lookup`) |
| `POST /api/parse` | Загрузка книги (`multipart/form-data`, поле `file`) → Unified Book JSON |
| `GET /api/lookup?word=...&context=...` | Словарная карточка, IPA, значения, примеры с переводом на русский |
| `POST /api/translate` | Перевод фразы/предложения/абзаца (`{ text, from, to }`) |
| `POST /api/ai-explain` | Контекстный разбор слова через Gemini или OpenAI (API-ключ передаётся из настроек клиента и не хранится на сервере) |
| `GET /api/tts?text=...&accent=us\|uk&rate=1.0` | Нейронная озвучка Edge TTS (`audio/mpeg`) с кэшем на диске |

---

## Структура проекта

```text
├── .github/workflows/
│   └── deploy.yml        # Автотесты, сборка манифестов и деплой на GitHub Pages
├── scripts/
│   └── build_deploy.py   # Сборка _site/, простановка версий, version.json, ota-manifest.json
├── web/                  # Автономный статический PWA (HTML, CSS, ES-модули, SW, LexiLab sync)
├── server/
│   ├── main.py           # FastAPI-сервер, CORS, раздача статики с no-cache
│   ├── parsers.py        # Smart Reflow парсеры PDF, EPUB, FB2, DOCX, TXT, MD
│   ├── dictionary.py     # Словарь, переводы, SQLite-кэш, опциональный AI
│   ├── tts.py            # Edge TTS + дисковый кэш MP3
│   ├── requirements.txt  # Зависимости Python
│   └── test_server.py    # Тесты парсеров, словаря, TTS и API
├── start.ps1             # Скрипт запуска для Windows
├── start.sh              # Скрипт запуска для macOS/Linux
└── README.md
```

---

## Запуск тестов бэкенда

```powershell
# Через виртуальное окружение (или %LOCALAPPDATA%\FolioReader\.venv\Scripts\python.exe)
python server/test_server.py
```
