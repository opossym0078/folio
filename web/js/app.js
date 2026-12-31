/**
 * Folio — Main Application Controller
 * Bootstraps storage, backend auto-detection, PWA auto-update SW, theme/typography,
 * top-level navigation, badges, Settings modal, and shared toast notifications.
 */

import {
  APP_VERSION,
  DEFAULT_SETTINGS,
  getSettings,
  saveSettings,
  detectBackend,
  isBackendOnline,
  getBackendFeatures,
  registerAppServiceWorker,
  applyAppUpdate,
} from './config.js';
import {
  initStorage,
  getAllVocab,
  getDueFlashcards,
  getBook,
} from './storage.js';
import {
  LEXILAB_URL,
  getLexiLabSyncStatus,
  connectLexiLab,
  disconnectLexiLab,
  syncAllToLexiLab,
} from './lexilab-sync.js';
import { renderLibraryView } from './library-view.js';
import { openBookInReader, closeReaderView } from './reader-view.js';
import { initWordUI, closeAllWordOverlays } from './word-ui.js';
import {
  renderVocabView,
  renderFlashcardsView,
  cleanupFlashcardsListeners,
} from './vocab-view.js';

const THEME_META_COLORS = {
  paper: '#FAF7F0',
  sepia: '#F3EAD8',
  night: '#16191F',
};

const FONT_STACK_MAP = {
  serif: 'var(--font-literata)',
  literata: 'var(--font-literata)',
  lora: 'var(--font-lora)',
  georgia: 'var(--font-georgia)',
  sans: 'var(--font-sans)',
};

let currentView = 'library';
let settingsModalOpen = false;
let initialized = false;

/* =========================================================================
 * Shared Toast Helper
 * ========================================================================= */

/**
 * Show a brief non-blocking notification toast.
 * @param {string} message
 * @param {'info'|'success'|'error'} [type='info']
 */
export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container || !message) return;

  // Keep at most 3 concurrent toasts
  while (container.children.length >= 3) {
    container.firstElementChild?.remove();
  }

  const toast = document.createElement('div');
  const safeType = type === 'success' || type === 'error' ? type : 'info';
  toast.className = `toast toast--${safeType}`;
  toast.setAttribute('role', 'status');
  toast.textContent = String(message);

  container.appendChild(toast);

  const duration = safeType === 'error' ? 4200 : 3000;
  window.setTimeout(() => {
    toast.style.transition = 'opacity 200ms ease, transform 200ms ease';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(6px)';
    window.setTimeout(() => toast.remove(), 220);
  }, duration);
}

/* =========================================================================
 * Theme & Typography Application
 * ========================================================================= */

export function applySettingsToDocument(settings = getSettings()) {
  const root = document.documentElement;
  const theme = ['paper', 'sepia', 'night'].includes(settings.theme)
    ? settings.theme
    : DEFAULT_SETTINGS.theme;
  const fontKey = FONT_STACK_MAP[settings.fontFamily] ? settings.fontFamily : 'serif';
  const fontSize = clampNumber(settings.fontSize, 14, 28, DEFAULT_SETTINGS.fontSize);
  const lineHeight = clampNumber(settings.lineHeight, 1.35, 2.25, DEFAULT_SETTINGS.lineHeight);
  const contentWidth = clampNumber(settings.contentWidth, 520, 960, DEFAULT_SETTINGS.contentWidth);

  root.setAttribute('data-theme', theme);
  root.setAttribute('data-font', fontKey);
  root.style.setProperty('--reader-font', FONT_STACK_MAP[fontKey]);
  root.style.setProperty('--reader-size', `${fontSize}px`);
  root.style.setProperty('--reader-line-height', String(lineHeight));
  root.style.setProperty('--reader-width', `${contentWidth}px`);

  const metaTheme = document.getElementById('meta-theme-color');
  if (metaTheme) {
    metaTheme.setAttribute('content', THEME_META_COLORS[theme] || THEME_META_COLORS.paper);
  }
}

function clampNumber(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

/* =========================================================================
 * Navigation & View Switching
 * ========================================================================= */

export async function navigateTo(view, options = {}) {
  const target = ['library', 'reader', 'vocab', 'flashcards'].includes(view)
    ? view
    : 'library';

  if (currentView === 'reader' && target !== 'reader') {
    closeReaderView();
  }
  if (currentView === 'flashcards' && target !== 'flashcards') {
    cleanupFlashcardsListeners();
  }
  closeAllWordOverlays();

  currentView = target;

  const viewMap = {
    library: document.getElementById('view-library'),
    reader: document.getElementById('view-reader'),
    vocab: document.getElementById('view-vocab'),
    flashcards: document.getElementById('view-flashcards'),
  };

  for (const [key, el] of Object.entries(viewMap)) {
    if (el) el.hidden = key !== target;
  }

  document.body.classList.toggle('is-reading', target === 'reader');

  const tabs = document.querySelectorAll('.nav-tab[data-nav]');
  tabs.forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.nav === target);
  });

  if (target === 'library') {
    await renderLibraryView({
      onOpenBook: (bookId) => openBookById(bookId),
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (target === 'reader') {
    if (options.bookId) {
      await openBookInReader(options.bookId, {
        onBackToLibrary: () => navigateTo('library'),
        onOpenSettings: () => openSettingsModal(),
      });
    }
  } else if (target === 'vocab') {
    await renderVocabView({
      onGoToLibrary: () => navigateTo('library'),
      onGoToFlashcards: () => navigateTo('flashcards'),
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (target === 'flashcards') {
    await renderFlashcardsView({
      onGoToLibrary: () => navigateTo('library'),
      onGoToVocab: () => navigateTo('vocab'),
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

export async function openBookById(bookId) {
  if (!bookId) return;
  const book = await getBook(bookId);
  if (!book) {
    showToast('Книга не найдена в библиотеке', 'error');
    await navigateTo('library');
    return;
  }
  await navigateTo('reader', { bookId });
}

/* =========================================================================
 * Navigation Badges & Server Status Badge
 * ========================================================================= */

export async function refreshNavBadges() {
  try {
    const [allVocab, dueCards] = await Promise.all([
      getAllVocab(),
      getDueFlashcards(),
    ]);

    const vocabBadge = document.getElementById('nav-vocab-count');
    if (vocabBadge) {
      vocabBadge.textContent = String(allVocab.length);
      vocabBadge.hidden = allVocab.length === 0;
    }

    const dueBadge = document.getElementById('nav-due-count');
    if (dueBadge) {
      dueBadge.textContent = String(dueCards.length);
      dueBadge.hidden = dueCards.length === 0;
    }
  } catch {
    // Non-fatal badge update failure
  }
}

function updateServerStatusBadge(status = null) {
  const badge = document.getElementById('server-status-badge');
  if (!badge) return;

  const online = status ? Boolean(status.online) : isBackendOnline();
  const features = status?.features || getBackendFeatures();
  const textEl = badge.querySelector('.status-pill__text');

  badge.classList.toggle('is-online', online);

  const label = online
    ? features.tts
      ? 'Сервер подключён · Edge TTS'
      : 'Сервер подключён'
    : 'Автономный режим · PWA';

  if (textEl) {
    textEl.textContent = label;
  } else {
    badge.textContent = label;
  }

  badge.title = online
    ? `Локальный сервер Folio активен (${status?.apiBase || 'подключён'})`
    : 'Автономный режим · PWA (работает прямо в браузере без сервера)';
}

/* =========================================================================
 * PWA Update Toast
 * ========================================================================= */

function showPwaUpdateToast(detail = {}) {
  const toast = document.getElementById('pwa-update-toast');
  if (!toast) return;

  const info = typeof detail === 'string' ? { version: detail } : (detail || {});
  const suffix = info.buildNumber
    ? ` (сборка #${escapeHtml(info.buildNumber)})`
    : info.version
      ? ` (v${escapeHtml(info.version)})`
      : '';

  toast.innerHTML = `
    <span class="update-toast__dot" aria-hidden="true"></span>
    <span>Доступно обновление${suffix} · Нажмите, чтобы обновить</span>
    <span class="update-toast__btn">Обновить</span>
  `;
  toast.hidden = false;
  toast.setAttribute('role', 'button');
  toast.setAttribute('tabindex', '0');

  let applying = false;
  const triggerReload = () => {
    if (applying) return;
    applying = true;
    toast.hidden = true;
    applyAppUpdate().catch(() => window.location.reload());
  };

  toast.onclick = triggerReload;
  toast.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      triggerReload();
    }
  };
}

/* =========================================================================
 * Settings Modal
 * ========================================================================= */

export function openSettingsModal() {
  const modal = document.getElementById('settings-modal');
  const backdrop = document.getElementById('settings-modal-backdrop');
  if (!modal || !backdrop) return;

  renderSettingsModalContent(modal);
  backdrop.hidden = false;
  modal.hidden = false;
  settingsModalOpen = true;
}

export function closeSettingsModal() {
  const modal = document.getElementById('settings-modal');
  const backdrop = document.getElementById('settings-modal-backdrop');
  if (modal) modal.hidden = true;
  if (backdrop) backdrop.hidden = true;
  settingsModalOpen = false;
}

function renderSettingsModalContent(modal) {
  const s = getSettings();
  const online = isBackendOnline();
  const features = getBackendFeatures();
  const showAiFields = s.aiProvider && s.aiProvider !== 'none';
  const lexilabStatus = getLexiLabSyncStatus();
  const hasSavedFolioToken = Boolean(String(s.lexilabToken || '').trim());

  modal.innerHTML = `
    <div class="settings-modal__header">
      <h2 class="settings-modal__title">Настройки Folio</h2>
      <button type="button" class="icon-btn" id="btn-close-settings" aria-label="Закрыть настройки">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>

    <div class="settings-modal__body">
      <!-- Theme & Reading -->
      <section class="settings-group">
        <h3 class="settings-group__title">Оформление и текст</h3>

        <div class="theme-swatches" role="radiogroup" aria-label="Тема оформления">
          <button type="button" class="theme-swatch theme-swatch--paper ${s.theme === 'paper' ? 'is-active' : ''}" data-set-theme="paper">
            <span class="theme-swatch__preview">Aa</span>
            <span class="theme-swatch__name">Бумага</span>
          </button>
          <button type="button" class="theme-swatch theme-swatch--sepia ${s.theme === 'sepia' ? 'is-active' : ''}" data-set-theme="sepia">
            <span class="theme-swatch__preview">Aa</span>
            <span class="theme-swatch__name">Сепия</span>
          </button>
          <button type="button" class="theme-swatch theme-swatch--night ${s.theme === 'night' ? 'is-active' : ''}" data-set-theme="night">
            <span class="theme-swatch__preview">Aa</span>
            <span class="theme-swatch__name">Ночь</span>
          </button>
        </div>

        <div class="setting-row setting-row--stack">
          <span class="setting-label">Шрифт книги</span>
          <div class="font-pills">
            <button type="button" class="font-pill ${s.fontFamily === 'serif' || s.fontFamily === 'literata' ? 'is-active' : ''}" data-set-font="serif" style="font-family: var(--font-literata)">Literata</button>
            <button type="button" class="font-pill ${s.fontFamily === 'lora' ? 'is-active' : ''}" data-set-font="lora" style="font-family: var(--font-lora)">Lora</button>
            <button type="button" class="font-pill ${s.fontFamily === 'georgia' ? 'is-active' : ''}" data-set-font="georgia" style="font-family: var(--font-georgia)">Georgia</button>
            <button type="button" class="font-pill ${s.fontFamily === 'sans' ? 'is-active' : ''}" data-set-font="sans" style="font-family: var(--font-sans)">Inter</button>
          </div>
        </div>

        <div class="setting-row setting-row--stack">
          <div class="setting-row__head">
            <label class="setting-label" for="set-font-size">Размер шрифта</label>
            <span class="setting-value" id="val-font-size">${s.fontSize} px</span>
          </div>
          <input id="set-font-size" class="setting-slider" type="range" min="14" max="28" step="1" value="${s.fontSize}">
        </div>

        <div class="setting-row setting-row--stack">
          <div class="setting-row__head">
            <label class="setting-label" for="set-line-height">Межстрочный интервал</label>
            <span class="setting-value" id="val-line-height">${Number(s.lineHeight).toFixed(2)}</span>
          </div>
          <input id="set-line-height" class="setting-slider" type="range" min="1.4" max="2.2" step="0.05" value="${s.lineHeight}">
        </div>

        <div class="setting-row setting-row--stack">
          <div class="setting-row__head">
            <label class="setting-label" for="set-content-width">Ширина колонки</label>
            <span class="setting-value" id="val-content-width">${s.contentWidth} px</span>
          </div>
          <input id="set-content-width" class="setting-slider" type="range" min="540" max="920" step="20" value="${s.contentWidth}">
        </div>

        <div class="setting-row setting-row--stack">
          <span class="setting-label">Режим чтения</span>
          <div class="segmented-control">
            <button type="button" class="segment-btn ${s.readingMode !== 'paginated' ? 'is-active' : ''}" data-set-mode="scroll">Лента (Скролл)</button>
            <button type="button" class="segment-btn ${s.readingMode === 'paginated' ? 'is-active' : ''}" data-set-mode="paginated">Страницы (Книга)</button>
          </div>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-label">Подсвечивать сохранённые слова</div>
            <div class="setting-hint">Тонкое подчёркивание слов из вашего словаря прямо в тексте</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-highlight-saved" ${s.highlightSavedWords ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>
      </section>

      <!-- Audio & TTS -->
      <section class="settings-group">
        <h3 class="settings-group__title">Озвучка и произношение</h3>

        <div class="setting-row">
          <div>
            <div class="setting-label">Авто-озвучка при клике на слово</div>
            <div class="setting-hint">Сразу произносить английское слово при открытии перевода</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-auto-speak" ${s.autoSpeak ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>

        <div class="setting-row setting-row--stack">
          <span class="setting-label">Предпочитаемый акцент</span>
          <div class="segmented-control">
            <button type="button" class="segment-btn ${s.accent !== 'uk' ? 'is-active' : ''}" data-set-accent="us">US · Американский</button>
            <button type="button" class="segment-btn ${s.accent === 'uk' ? 'is-active' : ''}" data-set-accent="uk">UK · Британский</button>
          </div>
        </div>

        <div class="setting-row setting-row--stack">
          <div class="setting-row__head">
            <label class="setting-label" for="set-speech-rate">Скорость речи</label>
            <span class="setting-value" id="val-speech-rate">${Number(s.speechRate).toFixed(2)}×</span>
          </div>
          <input id="set-speech-rate" class="setting-slider" type="range" min="0.6" max="1.4" step="0.05" value="${s.speechRate}">
        </div>
      </section>

      <!-- LexiLab Sync -->
      <section class="settings-group">
        <h3 class="settings-group__title">Синхронизация с LexiLab</h3>

        <div class="setting-hint" style="margin-top: -4px;">
          На домене <strong>opossym0078.github.io</strong> слова попадают в колоду <strong>«Книги (Folio)»</strong> в LexiLab мгновенно. Для Android APK и других устройств вставьте код подключения <code>LL1:...</code> из настроек LexiLab (или GitHub-токен с правом <code>gist</code>).
        </div>

        <div class="setting-hint" id="settings-lexilab-status" style="color: var(--ink-secondary); font-weight: 500;">
          ${escapeHtml(formatLexiLabStatusText(lexilabStatus))}
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-label">Автоматически добавлять слова в LexiLab</div>
            <div class="setting-hint">Сохранение и удаление слов в словаре Folio сразу отражается в LexiLab</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-lexilab-autosync" ${s.lexilabAutoSync !== false ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>

        <div class="setting-row setting-row--stack">
          <label class="setting-label" for="set-lexilab-code">Код подключения или GitHub-токен</label>
          <div class="setting-inline-row">
            <input id="set-lexilab-code" class="setting-input" type="password" autocomplete="off"
              placeholder="Код LL1:... из LexiLab или токен ghp_...">
            <button type="button" id="btn-lexilab-connect" class="btn btn--secondary btn--sm">Подключить</button>
            ${hasSavedFolioToken ? `<button type="button" id="btn-lexilab-disconnect" class="btn btn--danger btn--sm">Отключить</button>` : ''}
          </div>
        </div>

        <div class="setting-inline-row" style="flex-wrap: wrap;">
          <button type="button" id="btn-lexilab-sync-now" class="btn btn--soft btn--sm">Отправить все слова сейчас</button>
          <a href="${escapeAttr(LEXILAB_URL)}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm">Открыть LexiLab ↗</a>
        </div>
      </section>

      <!-- AI Context (Optional) -->
      <section class="settings-group">
        <h3 class="settings-group__title">AI-разбор в контексте (опционально)</h3>

        <div class="setting-row setting-row--stack">
          <label class="setting-label" for="set-ai-provider">AI-провайдер</label>
          <select id="set-ai-provider" class="setting-select">
            <option value="none" ${s.aiProvider === 'none' ? 'selected' : ''}>Отключён</option>
            <option value="gemini" ${s.aiProvider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
            <option value="openai" ${s.aiProvider === 'openai' ? 'selected' : ''}>OpenAI (ChatGPT)</option>
          </select>
        </div>

        <div id="settings-ai-fields" ${showAiFields ? '' : 'hidden'}>
          <div class="setting-row setting-row--stack" style="margin-bottom: 10px;">
            <label class="setting-label" for="set-ai-key">API-ключ</label>
            <input id="set-ai-key" class="setting-input" type="password" autocomplete="off"
              placeholder="Вставьте ваш API-ключ (хранится только локально)"
              value="${escapeAttr(s.aiApiKey || '')}">
          </div>

          <div class="setting-row setting-row--stack">
            <label class="setting-label" for="set-ai-model">Модель (необязательно)</label>
            <input id="set-ai-model" class="setting-input" type="text"
              placeholder="${s.aiProvider === 'openai' ? 'gpt-4o-mini' : 'gemini-2.0-flash'}"
              value="${escapeAttr(s.aiModel || '')}">
          </div>
        </div>
      </section>

      <!-- Optional Local Python Server -->
      <section class="settings-group">
        <h3 class="settings-group__title">Локальный сервер Folio (опционально)</h3>

        <div class="setting-row setting-row--stack">
          <label class="setting-label" for="set-server-url">Адрес сервера</label>
          <div class="setting-inline-row">
            <input id="set-server-url" class="setting-input" type="url"
              placeholder="http://127.0.0.1:8765"
              value="${escapeAttr(s.serverUrl || '')}">
            <button type="button" id="btn-test-server" class="btn btn--secondary btn--sm">Проверить соединение</button>
          </div>
          <div class="setting-hint" id="settings-server-hint">
            ${online
              ? `Подключён${features.tts ? ' · Edge TTS активен' : ''} · Folio v${APP_VERSION}`
              : `Автономный режим PWA (сервер не требуется) · Folio v${APP_VERSION}`}
          </div>
        </div>
      </section>
    </div>
  `;

  bindSettingsModalEvents(modal);
}

function bindSettingsModalEvents(modal) {
  modal.querySelector('#btn-close-settings')?.addEventListener('click', closeSettingsModal);

  // Theme swatches
  modal.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.dataset.setTheme;
      saveSettings({ theme });
      modal.querySelectorAll('[data-set-theme]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  // Font pills
  modal.querySelectorAll('[data-set-font]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fontFamily = btn.dataset.setFont;
      saveSettings({ fontFamily });
      modal.querySelectorAll('[data-set-font]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  // Reading mode
  modal.querySelectorAll('[data-set-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const readingMode = btn.dataset.setMode;
      saveSettings({ readingMode });
      modal.querySelectorAll('[data-set-mode]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  // Accent
  modal.querySelectorAll('[data-set-accent]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const accent = btn.dataset.setAccent;
      saveSettings({ accent });
      modal.querySelectorAll('[data-set-accent]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  // Sliders
  const sizeInput = modal.querySelector('#set-font-size');
  const sizeVal = modal.querySelector('#val-font-size');
  sizeInput?.addEventListener('input', () => {
    const fontSize = Number(sizeInput.value);
    if (sizeVal) sizeVal.textContent = `${fontSize} px`;
    saveSettings({ fontSize });
  });

  const lhInput = modal.querySelector('#set-line-height');
  const lhVal = modal.querySelector('#val-line-height');
  lhInput?.addEventListener('input', () => {
    const lineHeight = Number(lhInput.value);
    if (lhVal) lhVal.textContent = lineHeight.toFixed(2);
    saveSettings({ lineHeight });
  });

  const widthInput = modal.querySelector('#set-content-width');
  const widthVal = modal.querySelector('#val-content-width');
  widthInput?.addEventListener('input', () => {
    const contentWidth = Number(widthInput.value);
    if (widthVal) widthVal.textContent = `${contentWidth} px`;
    saveSettings({ contentWidth });
  });

  const rateInput = modal.querySelector('#set-speech-rate');
  const rateVal = modal.querySelector('#val-speech-rate');
  rateInput?.addEventListener('input', () => {
    const speechRate = Number(rateInput.value);
    if (rateVal) rateVal.textContent = `${speechRate.toFixed(2)}×`;
    saveSettings({ speechRate });
  });

  // Toggles
  modal.querySelector('#set-highlight-saved')?.addEventListener('change', (e) => {
    saveSettings({ highlightSavedWords: Boolean(e.target.checked) });
  });

  modal.querySelector('#set-auto-speak')?.addEventListener('change', (e) => {
    saveSettings({ autoSpeak: Boolean(e.target.checked) });
  });

  // LexiLab Sync controls
  modal.querySelector('#set-lexilab-autosync')?.addEventListener('change', (e) => {
    saveSettings({ lexilabAutoSync: Boolean(e.target.checked) });
    refreshLexiLabStatusInModal(getLexiLabSyncStatus());
  });

  const lexilabCodeInput = modal.querySelector('#set-lexilab-code');
  const lexilabConnectBtn = modal.querySelector('#btn-lexilab-connect');
  const lexilabDisconnectBtn = modal.querySelector('#btn-lexilab-disconnect');
  const lexilabSyncNowBtn = modal.querySelector('#btn-lexilab-sync-now');

  lexilabConnectBtn?.addEventListener('click', async () => {
    const raw = lexilabCodeInput?.value.trim() || '';
    if (!raw) {
      showToast('Вставьте код LL1:... из LexiLab или GitHub-токен', 'info');
      return;
    }
    lexilabConnectBtn.disabled = true;
    const prevLabel = lexilabConnectBtn.textContent;
    lexilabConnectBtn.textContent = 'Подключение...';
    try {
      await connectLexiLab(raw);
      showToast('LexiLab подключён и синхронизирован', 'success');
      if (settingsModalOpen) {
        renderSettingsModalContent(modal);
      }
    } catch (err) {
      showToast(err?.message || 'Не удалось подключить LexiLab', 'error');
      lexilabConnectBtn.disabled = false;
      lexilabConnectBtn.textContent = prevLabel;
    }
  });

  lexilabDisconnectBtn?.addEventListener('click', () => {
    disconnectLexiLab();
    showToast('Токен LexiLab отключён в Folio', 'info');
    if (settingsModalOpen) {
      renderSettingsModalContent(modal);
    }
  });

  lexilabSyncNowBtn?.addEventListener('click', async () => {
    lexilabSyncNowBtn.disabled = true;
    const prevLabel = lexilabSyncNowBtn.textContent;
    lexilabSyncNowBtn.textContent = 'Отправка...';
    try {
      const items = await getAllVocab();
      const res = await syncAllToLexiLab(items, { throwOnError: true });
      refreshLexiLabStatusInModal(getLexiLabSyncStatus());
      if (res.gistSynced) {
        showToast(`Отправлено в LexiLab (облако): ${items.length} слов`, 'success');
      } else if (res.localCount > 0) {
        showToast(`Синхронизировано локально с LexiLab: ${res.localCount} слов`, 'success');
      } else {
        showToast(`Слов в словаре: ${items.length}. Вставьте код LL1:... для синхронизации между устройствами`, 'info');
      }
    } catch (err) {
      showToast(err?.message || 'Ошибка синхронизации с LexiLab', 'error');
    } finally {
      lexilabSyncNowBtn.disabled = false;
      lexilabSyncNowBtn.textContent = prevLabel;
    }
  });

  // AI settings
  const aiProviderSelect = modal.querySelector('#set-ai-provider');
  const aiFieldsWrap = modal.querySelector('#settings-ai-fields');
  const aiModelInput = modal.querySelector('#set-ai-model');

  aiProviderSelect?.addEventListener('change', () => {
    const aiProvider = aiProviderSelect.value;
    saveSettings({ aiProvider });
    if (aiFieldsWrap) aiFieldsWrap.hidden = aiProvider === 'none';
    if (aiModelInput) {
      aiModelInput.placeholder =
        aiProvider === 'openai' ? 'gpt-4o-mini' : 'gemini-2.0-flash';
    }
  });

  modal.querySelector('#set-ai-key')?.addEventListener('change', (e) => {
    saveSettings({ aiApiKey: e.target.value.trim() });
  });

  modal.querySelector('#set-ai-model')?.addEventListener('change', (e) => {
    saveSettings({ aiModel: e.target.value.trim() });
  });

  // Server URL & Test Connection
  const serverUrlInput = modal.querySelector('#set-server-url');
  const testServerBtn = modal.querySelector('#btn-test-server');
  const serverHint = modal.querySelector('#settings-server-hint');

  serverUrlInput?.addEventListener('change', () => {
    saveSettings({ serverUrl: serverUrlInput.value.trim() });
  });

  testServerBtn?.addEventListener('click', async () => {
    const url = serverUrlInput?.value.trim() || '';
    saveSettings({ serverUrl: url });
    testServerBtn.disabled = true;
    const prevLabel = testServerBtn.textContent;
    testServerBtn.textContent = 'Проверка...';

    try {
      const status = await detectBackend(url);
      updateServerStatusBadge(status);
      if (status.online) {
        const ttsMsg = status.features?.tts ? ' · Edge TTS активен' : '';
        if (serverHint) {
          serverHint.textContent = `Подключён (${status.apiBase})${ttsMsg} · Folio v${APP_VERSION}`;
        }
        showToast(`Сервер подключён${ttsMsg}`, 'success');
      } else {
        if (serverHint) {
          serverHint.textContent = `Сервер недоступен — работает автономный PWA-режим · Folio v${APP_VERSION}`;
        }
        showToast('Локальный сервер не найден — работает автономный режим', 'info');
      }
    } finally {
      testServerBtn.disabled = false;
      testServerBtn.textContent = prevLabel;
    }
  });
}

function formatLexiLabStatusText(status) {
  if (!status) return '';
  if (status.state === 'syncing') return 'Синхронизация с LexiLab...';
  if (status.state === 'error' && status.error) {
    return `Ошибка синхронизации: ${status.error}`;
  }

  let base = '';
  const autoNote = status.enabled ? 'автосинк активен' : 'автосинк выключен';
  if (status.hasGistToken) {
    base =
      status.gistSource === 'shared-origin'
        ? `Подключён к GitHub Gist (обнаружен из LexiLab) · ${autoNote}`
        : `Подключён к GitHub Gist · ${autoNote}`;
  } else if (status.hasLocalOriginLexiLab) {
    base = `Локальный синк на домене github.io · ${autoNote}`;
  } else {
    base = 'Только локально (вставьте код LL1:... для синхронизации между устройствами)';
  }

  if (status.lastSync) {
    try {
      const formatted = new Date(status.lastSync).toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
      });
      return `${base} · синхр. в ${formatted}`;
    } catch {
      return base;
    }
  }
  return base;
}

function refreshLexiLabStatusInModal(status) {
  if (!settingsModalOpen) return;
  const el = document.getElementById('settings-lexilab-status');
  if (el) {
    el.textContent = formatLexiLabStatusText(status || getLexiLabSyncStatus());
  }
}

/* =========================================================================
 * Utilities
 * ========================================================================= */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(str) {
  return escapeHtml(str);
}

/* =========================================================================
 * App Bootstrap
 * ========================================================================= */

async function bootstrap() {
  if (initialized) return;
  initialized = true;

  // 1. Apply theme & typography immediately to prevent FOUC
  applySettingsToDocument(getSettings());

  // 2. Wire header navigation & global chrome
  document.getElementById('brand-home')?.addEventListener('click', () => {
    navigateTo('library');
  });

  document.querySelectorAll('.nav-tab[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nav = btn.dataset.nav;
      if (nav) navigateTo(nav);
    });
  });

  document.getElementById('btn-open-settings')?.addEventListener('click', () => {
    openSettingsModal();
  });

  document.getElementById('server-status-badge')?.addEventListener('click', () => {
    openSettingsModal();
  });

  document.getElementById('settings-modal-backdrop')?.addEventListener('click', () => {
    closeSettingsModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsModalOpen) {
      closeSettingsModal();
    }
  });

  // 3. Global app events
  window.addEventListener('folio:settings-changed', (e) => {
    applySettingsToDocument(e.detail || getSettings());
  });

  window.addEventListener('folio:backend-status', (e) => {
    updateServerStatusBadge(e.detail);
  });

  window.addEventListener('folio:vocab-changed', () => {
    refreshNavBadges();
  });

  window.addEventListener('folio:update-ready', (e) => {
    showPwaUpdateToast(e.detail || {});
  });

  window.addEventListener('folio:lexilab-status', (e) => {
    refreshLexiLabStatusInModal(e.detail);
  });

  window.addEventListener('folio:open-settings', () => {
    openSettingsModal();
  });

  // 4. Initialize Word UI listeners
  initWordUI({
    onOpenSettings: () => openSettingsModal(),
  });

  // 5. Initialize IndexedDB storage (seeds demo books on first visit)
  try {
    await initStorage();
  } catch (err) {
    console.error('[Folio] Storage init failed:', err);
    showToast('Не удалось инициализировать локальное хранилище', 'error');
  }

  // 6. Render initial view & badges immediately (don't block on backend probe)
  await Promise.all([
    refreshNavBadges(),
    navigateTo('library'),
  ]);

  // 7. Detect optional Python backend & register auto-updating SW in background
  detectBackend().then((status) => updateServerStatusBadge(status));
  registerAppServiceWorker().catch(() => {});
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
