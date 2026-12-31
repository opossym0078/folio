/**
 * Folio — Main Application Controller
 * Bootstraps storage, instant quick-dict & voice preloading, backend auto-detection,
 * PWA auto-update SW, theme/typography, 4-tab navigation, badges,
 * categorized 4-tab Settings modal, LexiLab sync UI, and shared toasts.
 */

import {
  APP_VERSION,
  BUILD_NUMBER,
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
import {
  preloadQuickDict,
  GEMINI_FALLBACK_MODELS,
  testAiConnection,
} from './translate-api.js';
import { preloadVoices, speakWord } from './tts.js';
import { renderLibraryView, renderUploadView } from './library-view.js';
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
let activeSettingsTab = 'appearance';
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
  const prevTheme = root.getAttribute('data-theme');
  const theme = ['paper', 'sepia', 'night'].includes(settings.theme)
    ? settings.theme
    : DEFAULT_SETTINGS.theme;
  const fontKey = FONT_STACK_MAP[settings.fontFamily] ? settings.fontFamily : 'serif';
  const fontSize = clampNumber(settings.fontSize, 14, 28, DEFAULT_SETTINGS.fontSize);
  const lineHeight = clampNumber(settings.lineHeight, 1.35, 2.25, DEFAULT_SETTINGS.lineHeight);
  const contentWidth = clampNumber(settings.contentWidth, 520, 960, DEFAULT_SETTINGS.contentWidth);

  const themeChanged = Boolean(prevTheme && prevTheme !== theme);
  if (themeChanged) {
    root.classList.add('theme-switching');
  }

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

  if (themeChanged) {
    // Flush styles cleanly with transitions suppressed, then re-enable next frame
    void root.offsetHeight;
    window.requestAnimationFrame(() => {
      root.classList.remove('theme-switching');
    });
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
  const target = ['library', 'upload', 'reader', 'vocab', 'flashcards'].includes(view)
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
    upload: document.getElementById('view-upload'),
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
      onGoToUpload: () => navigateTo('upload'),
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (target === 'upload') {
    renderUploadView({
      onOpenBook: (bookId) => openBookById(bookId),
      onBackToLibrary: () => navigateTo('library'),
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (target === 'reader') {
    if (options.bookId) {
      await openBookInReader(options.bookId, {
        onBackToLibrary: () => navigateTo('library'),
        onOpenSettings: (tab) => openSettingsModal(tab),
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

  // Keep header clean in standalone PWA mode; only show badge when local server is connected
  badge.hidden = !online;
  badge.classList.toggle('is-online', online);

  if (!online) return;

  const label = features.tts ? 'Сервер подключён · Edge TTS' : 'Сервер подключён';
  if (textEl) {
    textEl.textContent = label;
  } else {
    badge.textContent = label;
  }
  badge.title = `Локальный сервер Folio активен (${status?.apiBase || 'подключён'})`;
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
 * Categorized 4-Tab Settings Modal
 * ========================================================================= */

export function openSettingsModal(initialTab = null) {
  const modal = document.getElementById('settings-modal');
  const backdrop = document.getElementById('settings-modal-backdrop');
  if (!modal || !backdrop) return;

  if (initialTab && ['appearance', 'reading', 'lexilab', 'advanced'].includes(initialTab)) {
    activeSettingsTab = initialTab;
  }

  renderSettingsModalShell(modal);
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

function renderSettingsModalShell(modal) {
  const versionLabel = `Folio v${APP_VERSION}${BUILD_NUMBER > 0 ? ` · #${BUILD_NUMBER}` : ''}`;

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

    <div class="settings-layout">
      <nav class="settings-nav" role="tablist" aria-label="Разделы настроек">
        <button type="button" class="settings-nav__item ${activeSettingsTab === 'appearance' ? 'is-active' : ''}" data-settings-tab="appearance" role="tab">
          <span class="settings-nav__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="5"/>
              <line x1="12" y1="1" x2="12" y2="3"/>
              <line x1="12" y1="21" x2="12" y2="23"/>
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
              <line x1="1" y1="12" x2="3" y2="12"/>
              <line x1="21" y1="12" x2="23" y2="12"/>
            </svg>
          </span>
          <span>Внешний вид</span>
        </button>

        <button type="button" class="settings-nav__item ${activeSettingsTab === 'reading' ? 'is-active' : ''}" data-settings-tab="reading" role="tab">
          <span class="settings-nav__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
            </svg>
          </span>
          <span>Чтение и звук</span>
        </button>

        <button type="button" class="settings-nav__item ${activeSettingsTab === 'lexilab' ? 'is-active' : ''}" data-settings-tab="lexilab" role="tab">
          <span class="settings-nav__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="23 4 23 10 17 10"/>
              <polyline points="1 20 1 14 7 14"/>
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
            </svg>
          </span>
          <span>LexiLab</span>
        </button>

        <button type="button" class="settings-nav__item ${activeSettingsTab === 'advanced' ? 'is-active' : ''}" data-settings-tab="advanced" role="tab">
          <span class="settings-nav__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="3" width="20" height="7" rx="2"/>
              <rect x="2" y="14" width="20" height="7" rx="2"/>
              <line x1="6" y1="6.5" x2="6.01" y2="6.5"/>
              <line x1="6" y1="17.5" x2="6.01" y2="17.5"/>
            </svg>
          </span>
          <span>AI и сервер</span>
        </button>

        <div class="settings-nav__version">${escapeHtml(versionLabel)}</div>
      </nav>

      <div class="settings-pane" id="settings-pane">
        ${renderSettingsPaneHTML(activeSettingsTab)}
      </div>
    </div>
  `;

  modal.querySelector('#btn-close-settings')?.addEventListener('click', closeSettingsModal);

  modal.querySelectorAll('[data-settings-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const nextTab = tabBtn.dataset.settingsTab;
      if (!nextTab || nextTab === activeSettingsTab) return;
      activeSettingsTab = nextTab;
      modal.querySelectorAll('[data-settings-tab]').forEach((b) =>
        b.classList.toggle('is-active', b.dataset.settingsTab === activeSettingsTab)
      );
      const pane = modal.querySelector('#settings-pane');
      if (pane) {
        pane.innerHTML = renderSettingsPaneHTML(activeSettingsTab);
        pane.scrollTop = 0;
        bindSettingsPaneEvents(pane, modal);
      }
    });
  });

  const pane = modal.querySelector('#settings-pane');
  if (pane) {
    bindSettingsPaneEvents(pane, modal);
  }
}

function renderSettingsPaneHTML(tab) {
  const s = getSettings();

  if (tab === 'appearance') {
    return `
      <div class="settings-pane__header">
        <h3 class="settings-pane__title">Внешний вид</h3>
        <p class="settings-pane__desc">Бумага, шрифт и комфортная ширина строки</p>
      </div>

      <div class="settings-live-preview settings-live-preview--${escapeAttr(s.theme)}" id="settings-live-preview">
        <div class="settings-live-preview__label">Предпросмотр</div>
        <p class="settings-live-preview__text">
          “She <span class="settings-live-preview__word">stood</span> by the window and looked out at the quiet garden.”
        </p>
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Тема страницы</div>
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
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Типографика</div>

        <div class="font-pills">
          <button type="button" class="font-pill ${s.fontFamily === 'serif' || s.fontFamily === 'literata' ? 'is-active' : ''}" data-set-font="serif" style="font-family: var(--font-literata)">Literata</button>
          <button type="button" class="font-pill ${s.fontFamily === 'lora' ? 'is-active' : ''}" data-set-font="lora" style="font-family: var(--font-lora)">Lora</button>
          <button type="button" class="font-pill ${s.fontFamily === 'georgia' ? 'is-active' : ''}" data-set-font="georgia" style="font-family: var(--font-georgia)">Georgia</button>
          <button type="button" class="font-pill ${s.fontFamily === 'sans' ? 'is-active' : ''}" data-set-font="sans" style="font-family: var(--font-sans)">Inter</button>
        </div>

        <div class="settings-sliders-grid">
          <div class="setting-row setting-row--stack">
            <div class="setting-row__head">
              <label class="setting-label" for="set-font-size">Размер</label>
              <span class="setting-value" id="val-font-size">${s.fontSize} px</span>
            </div>
            <input id="set-font-size" class="setting-slider" type="range" min="14" max="28" step="1" value="${s.fontSize}">
          </div>

          <div class="setting-row setting-row--stack">
            <div class="setting-row__head">
              <label class="setting-label" for="set-line-height">Интервал</label>
              <span class="setting-value" id="val-line-height">${Number(s.lineHeight).toFixed(2)}</span>
            </div>
            <input id="set-line-height" class="setting-slider" type="range" min="1.4" max="2.2" step="0.05" value="${s.lineHeight}">
          </div>

          <div class="setting-row setting-row--stack">
            <div class="setting-row__head">
              <label class="setting-label" for="set-content-width">Ширина</label>
              <span class="setting-value" id="val-content-width">${s.contentWidth} px</span>
            </div>
            <input id="set-content-width" class="setting-slider" type="range" min="540" max="920" step="20" value="${s.contentWidth}">
          </div>
        </div>
      </div>
    `;
  }

  if (tab === 'reading') {
    return `
      <div class="settings-pane__header">
        <h3 class="settings-pane__title">Чтение и звук</h3>
        <p class="settings-pane__desc">Листание страниц, подсветка словаря и произношение</p>
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Режим чтения</div>

        <div class="segmented-control">
          <button type="button" class="segment-btn ${s.readingMode !== 'paginated' ? 'is-active' : ''}" data-set-mode="scroll">Лента (Скролл)</button>
          <button type="button" class="segment-btn ${s.readingMode === 'paginated' ? 'is-active' : ''}" data-set-mode="paginated">Страницы (Книга)</button>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-label">Подсвечивать сохранённые слова</div>
            <div class="setting-hint">Тонкое подчёркивание слов из словаря в книге</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-highlight-saved" ${s.highlightSavedWords ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Озвучка и произношение</div>

        <div class="setting-row">
          <div>
            <div class="setting-label">Авто-озвучка при клике на слово</div>
            <div class="setting-hint">Мгновенно произносить слово при первом нажатии</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-auto-speak" ${s.autoSpeak ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>

        <div class="segmented-control">
          <button type="button" class="segment-btn ${s.accent !== 'uk' ? 'is-active' : ''}" data-set-accent="us">US · Американский</button>
          <button type="button" class="segment-btn ${s.accent === 'uk' ? 'is-active' : ''}" data-set-accent="uk">UK · Британский</button>
        </div>

        <div class="setting-row">
          <div style="flex: 1; min-width: 0;">
            <div class="setting-row__head" style="margin-bottom: 6px;">
              <label class="setting-label" for="set-speech-rate">Скорость речи</label>
              <span class="setting-value" id="val-speech-rate">${Number(s.speechRate).toFixed(2)}×</span>
            </div>
            <input id="set-speech-rate" class="setting-slider" type="range" min="0.6" max="1.4" step="0.05" value="${s.speechRate}">
          </div>
          <button type="button" class="btn btn--soft btn--sm" id="btn-test-voice">
            Проверить голос
          </button>
        </div>
      </div>
    `;
  }

  if (tab === 'lexilab') {
    const lexilabStatus = getLexiLabSyncStatus();
    const isConnected = lexilabStatus.hasGistToken || lexilabStatus.hasLocalOriginLexiLab;
    const hasSavedFolioToken = Boolean(String(s.lexilabToken || '').trim());

    return `
      <div class="settings-pane__header">
        <h3 class="settings-pane__title">Синхронизация с LexiLab</h3>
        <p class="settings-pane__desc">Слова из книг попадают в колоду «Книги (Folio)» в LexiLab</p>
      </div>

      <div class="lexilab-status-banner ${isConnected ? 'is-connected' : ''}" id="settings-lexilab-banner">
        <div class="lexilab-status-banner__info">
          <span class="lexilab-status-banner__dot" aria-hidden="true"></span>
          <div>
            <div class="lexilab-status-banner__title" id="settings-lexilab-status-title">
              ${escapeHtml(formatLexiLabStatusTitle(lexilabStatus))}
            </div>
            <div class="lexilab-status-banner__sub" id="settings-lexilab-status">
              ${escapeHtml(formatLexiLabStatusText(lexilabStatus))}
            </div>
          </div>
        </div>
      </div>

      <div class="settings-card">
        <div class="setting-row">
          <div>
            <div class="setting-label">Автоматически добавлять слова в LexiLab</div>
            <div class="setting-hint">Синхронизировать при сохранении и удалении слов</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-lexilab-autosync" ${s.lexilabAutoSync !== false ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>

        <div class="setting-row setting-row--stack">
          <label class="setting-label" for="set-lexilab-code">Код подключения или GitHub-токен</label>
          <div class="setting-hint" style="margin-top: 0;">
            На <strong>opossym0078.github.io</strong> работает автоматически. Для других устройств вставьте код <code>LL1:...</code> или токен <code>gist</code>.
          </div>
          <div class="setting-inline-row">
            <input id="set-lexilab-code" class="setting-input" type="password" autocomplete="off"
              placeholder="Код LL1:... или токен ghp_...">
            <button type="button" id="btn-lexilab-connect" class="btn btn--secondary btn--sm">Подключить</button>
            ${hasSavedFolioToken ? `<button type="button" id="btn-lexilab-disconnect" class="btn btn--danger btn--sm">Отключить</button>` : ''}
          </div>
        </div>

        <div class="lexilab-actions-row">
          <button type="button" id="btn-lexilab-sync-now" class="btn btn--soft btn--sm">Отправить все слова сейчас</button>
          <a href="${escapeAttr(LEXILAB_URL)}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm">Открыть LexiLab ↗</a>
        </div>
      </div>
    `;
  }

  // Tab 4: 'advanced' (AI & Server)
  const online = isBackendOnline();
  const features = getBackendFeatures();
  const serverHasAiKey = Boolean(online && features?.ai);
  const showAiFields = (s.aiProvider && s.aiProvider !== 'none') || serverHasAiKey;
  const isGeminiSelected = s.aiProvider === 'gemini' || (s.aiProvider === 'none' && serverHasAiKey);
  const buildInfo = `Folio v${APP_VERSION}${BUILD_NUMBER > 0 ? ` · #${BUILD_NUMBER}` : ''}`;
  const modelPlaceholder =
    s.aiProvider === 'openai'
      ? 'gpt-4o-mini'
      : 'Авто-цепочка: gemini-3.5-flash-lite → 3.1 → gemma-4';
  const fallbackChainHint = `Резерв Gemini: ${GEMINI_FALLBACK_MODELS.join(' → ')} · ключ хранится только в localStorage`;

  return `
    <div class="settings-pane__header">
      <h3 class="settings-pane__title">AI и сервер</h3>
      <p class="settings-pane__desc">Опциональный AI-разбор контекста и локальный сервер Edge TTS</p>
    </div>

    <div class="settings-card">
      <div class="settings-card__title">AI-разбор в контексте</div>

      ${serverHasAiKey ? `
        <div class="setting-hint" style="margin-top: -4px; color: var(--sage); font-weight: 600;">
          ✓ На локальном сервере уже задан ключ Gemini
        </div>
      ` : ''}

      <div class="setting-inline-row" style="align-items: flex-end;">
        <div class="setting-row setting-row--stack" style="flex: 0 1 190px; min-width: 150px;">
          <label class="setting-label" for="set-ai-provider">AI-провайдер</label>
          <select id="set-ai-provider" class="setting-select">
            <option value="none" ${s.aiProvider === 'none' ? 'selected' : ''}>Отключён</option>
            <option value="gemini" ${s.aiProvider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
            <option value="openai" ${s.aiProvider === 'openai' ? 'selected' : ''}>OpenAI (ChatGPT)</option>
          </select>
        </div>

        <div class="setting-row setting-row--stack" id="settings-ai-model-wrap" style="flex: 1 1 220px; min-width: 180px;" ${showAiFields ? '' : 'hidden'}>
          <label class="setting-label" for="set-ai-model">Модель (необязательно)</label>
          <input id="set-ai-model" class="setting-input" type="text"
            placeholder="${escapeAttr(modelPlaceholder)}"
            value="${escapeAttr(s.aiModel || '')}">
        </div>
      </div>

      <div id="settings-ai-fields" ${showAiFields ? '' : 'hidden'}>
        <div class="setting-row setting-row--stack">
          <label class="setting-label" for="set-ai-key">API-ключ</label>
          <div class="setting-inline-row">
            <input id="set-ai-key" class="setting-input" type="password" autocomplete="off"
              placeholder="Вставьте API-ключ (хранится только локально)"
              value="${escapeAttr(s.aiApiKey || '')}">
            <button type="button" id="btn-test-ai" class="btn btn--secondary btn--sm">Проверить AI</button>
          </div>
          <div class="setting-hint" id="settings-ai-chain-hint">
            ${isGeminiSelected
              ? escapeHtml(fallbackChainHint)
              : 'Ключ хранится только локально в вашем браузере (localStorage) и никогда не отправляется на GitHub.'}
          </div>
          <div class="setting-hint" id="settings-ai-test-status" hidden></div>
        </div>
      </div>
    </div>

    <div class="settings-card">
      <div class="settings-card__title">Локальный сервер Folio (опционально)</div>

      <div class="setting-row setting-row--stack">
        <div class="setting-inline-row">
          <input id="set-server-url" class="setting-input" type="url"
            placeholder="http://127.0.0.1:8765"
            value="${escapeAttr(s.serverUrl || '')}"
            aria-label="Адрес локального сервера">
          <button type="button" id="btn-test-server" class="btn btn--secondary btn--sm">Проверить соединение</button>
        </div>
        <div class="setting-hint" id="settings-server-hint">
          ${online
            ? `Подключён${features.tts ? ' · Edge TTS активен' : ''} · ${escapeHtml(buildInfo)}`
            : `Автономный режим PWA (сервер не требуется) · ${escapeHtml(buildInfo)}`}
        </div>
      </div>
    </div>
  `;
}

function bindSettingsPaneEvents(pane, modal) {
  // Appearance tab
  pane.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.dataset.setTheme;
      saveSettings({ theme });
      pane.querySelectorAll('[data-set-theme]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      const preview = pane.querySelector('#settings-live-preview');
      if (preview) {
        preview.className = `settings-live-preview settings-live-preview--${theme}`;
      }
    });
  });

  pane.querySelectorAll('[data-set-font]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fontFamily = btn.dataset.setFont;
      saveSettings({ fontFamily });
      pane.querySelectorAll('[data-set-font]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  const sizeInput = pane.querySelector('#set-font-size');
  const sizeVal = pane.querySelector('#val-font-size');
  sizeInput?.addEventListener('input', () => {
    const fontSize = Number(sizeInput.value);
    if (sizeVal) sizeVal.textContent = `${fontSize} px`;
    saveSettings({ fontSize });
  });

  const lhInput = pane.querySelector('#set-line-height');
  const lhVal = pane.querySelector('#val-line-height');
  lhInput?.addEventListener('input', () => {
    const lineHeight = Number(lhInput.value);
    if (lhVal) lhVal.textContent = lineHeight.toFixed(2);
    saveSettings({ lineHeight });
  });

  const widthInput = pane.querySelector('#set-content-width');
  const widthVal = pane.querySelector('#val-content-width');
  widthInput?.addEventListener('input', () => {
    const contentWidth = Number(widthInput.value);
    if (widthVal) widthVal.textContent = `${contentWidth} px`;
    saveSettings({ contentWidth });
  });

  // Reading & Sound tab
  pane.querySelectorAll('[data-set-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const readingMode = btn.dataset.setMode;
      saveSettings({ readingMode });
      pane.querySelectorAll('[data-set-mode]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  pane.querySelector('#set-highlight-saved')?.addEventListener('change', (e) => {
    saveSettings({ highlightSavedWords: Boolean(e.target.checked) });
  });

  pane.querySelector('#set-auto-speak')?.addEventListener('change', (e) => {
    saveSettings({ autoSpeak: Boolean(e.target.checked) });
  });

  pane.querySelectorAll('[data-set-accent]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const accent = btn.dataset.setAccent;
      saveSettings({ accent });
      pane.querySelectorAll('[data-set-accent]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  const rateInput = pane.querySelector('#set-speech-rate');
  const rateVal = pane.querySelector('#val-speech-rate');
  rateInput?.addEventListener('input', () => {
    const speechRate = Number(rateInput.value);
    if (rateVal) rateVal.textContent = `${speechRate.toFixed(2)}×`;
    saveSettings({ speechRate });
  });

  pane.querySelector('#btn-test-voice')?.addEventListener('click', () => {
    const cur = getSettings();
    speakWord('wonderful', { accent: cur.accent, rate: cur.speechRate });
  });

  // LexiLab tab
  pane.querySelector('#set-lexilab-autosync')?.addEventListener('change', (e) => {
    saveSettings({ lexilabAutoSync: Boolean(e.target.checked) });
    refreshLexiLabStatusInModal(getLexiLabSyncStatus());
  });

  const lexilabCodeInput = pane.querySelector('#set-lexilab-code');
  const lexilabConnectBtn = pane.querySelector('#btn-lexilab-connect');
  const lexilabDisconnectBtn = pane.querySelector('#btn-lexilab-disconnect');
  const lexilabSyncNowBtn = pane.querySelector('#btn-lexilab-sync-now');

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
      if (settingsModalOpen && activeSettingsTab === 'lexilab') {
        pane.innerHTML = renderSettingsPaneHTML('lexilab');
        bindSettingsPaneEvents(pane, modal);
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
    if (settingsModalOpen && activeSettingsTab === 'lexilab') {
      pane.innerHTML = renderSettingsPaneHTML('lexilab');
      bindSettingsPaneEvents(pane, modal);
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

  // AI & Server tab
  const aiProviderSelect = pane.querySelector('#set-ai-provider');
  const aiFieldsWrap = pane.querySelector('#settings-ai-fields');
  const aiModelWrap = pane.querySelector('#settings-ai-model-wrap');
  const aiKeyInput = pane.querySelector('#set-ai-key');
  const aiModelInput = pane.querySelector('#set-ai-model');
  const aiChainHint = pane.querySelector('#settings-ai-chain-hint');
  const aiTestBtn = pane.querySelector('#btn-test-ai');
  const aiTestStatus = pane.querySelector('#settings-ai-test-status');

  aiProviderSelect?.addEventListener('change', () => {
    const aiProvider = aiProviderSelect.value;
    saveSettings({ aiProvider });
    const serverAi = Boolean(isBackendOnline() && getBackendFeatures()?.ai);
    const show = aiProvider !== 'none' || serverAi;
    if (aiFieldsWrap) aiFieldsWrap.hidden = !show;
    if (aiModelWrap) aiModelWrap.hidden = !show;
    if (aiModelInput) {
      aiModelInput.placeholder =
        aiProvider === 'openai'
          ? 'gpt-4o-mini'
          : 'Авто-цепочка: gemini-3.5-flash-lite → 3.1 → gemma-4';
    }
    if (aiChainHint) {
      const isGemini = aiProvider === 'gemini' || (aiProvider === 'none' && serverAi);
      aiChainHint.textContent = isGemini
        ? `Резерв Gemini: ${GEMINI_FALLBACK_MODELS.join(' → ')} · ключ хранится только в localStorage`
        : 'Ключ хранится только локально в вашем браузере (localStorage) и никогда не отправляется на GitHub.';
    }
  });

  aiKeyInput?.addEventListener('change', (e) => {
    saveSettings({ aiApiKey: e.target.value.trim() });
  });

  aiModelInput?.addEventListener('change', (e) => {
    saveSettings({ aiModel: e.target.value.trim() });
  });

  aiTestBtn?.addEventListener('click', async () => {
    // Persist latest typed inputs before testing
    const providerVal = aiProviderSelect?.value || getSettings().aiProvider;
    const keyVal = aiKeyInput?.value.trim() || '';
    const modelVal = aiModelInput?.value.trim() || '';
    const updated = saveSettings({
      aiProvider: providerVal === 'none' && keyVal ? 'gemini' : providerVal,
      aiApiKey: keyVal,
      aiModel: modelVal,
    });
    if (aiProviderSelect && updated.aiProvider !== aiProviderSelect.value) {
      aiProviderSelect.value = updated.aiProvider;
    }

    aiTestBtn.disabled = true;
    const prevLabel = aiTestBtn.textContent;
    aiTestBtn.textContent = 'Проверка...';
    if (aiTestStatus) {
      aiTestStatus.hidden = false;
      aiTestStatus.style.color = 'var(--ink-muted)';
      aiTestStatus.textContent = 'Отправляем тестовый запрос...';
    }

    try {
      const res = await testAiConnection(updated);
      const modelLabel = res?.modelUsed || 'AI';
      if (aiTestStatus) {
        aiTestStatus.hidden = false;
        aiTestStatus.style.color = 'var(--sage)';
        aiTestStatus.textContent = `✓ Работает · ответила модель ${modelLabel}`;
      }
      showToast(`AI работает (${modelLabel})`, 'success');
    } catch (err) {
      const msg = err?.message || 'Ошибка проверки AI';
      if (aiTestStatus) {
        aiTestStatus.hidden = false;
        aiTestStatus.style.color = 'var(--danger)';
        aiTestStatus.textContent = `✕ ${msg}`;
      }
      showToast(msg, 'error');
    } finally {
      aiTestBtn.disabled = false;
      aiTestBtn.textContent = prevLabel;
    }
  });

  const serverUrlInput = pane.querySelector('#set-server-url');
  const testServerBtn = pane.querySelector('#btn-test-server');
  const serverHint = pane.querySelector('#settings-server-hint');
  const buildInfo = `Folio v${APP_VERSION}${BUILD_NUMBER > 0 ? ` (сборка #${BUILD_NUMBER})` : ''}`;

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
          serverHint.textContent = `Подключён (${status.apiBase})${ttsMsg} · ${buildInfo}`;
        }
        showToast(`Сервер подключён${ttsMsg}`, 'success');
      } else {
        if (serverHint) {
          serverHint.textContent = `Сервер недоступен — автономный PWA-режим · ${buildInfo}`;
        }
        showToast('Локальный сервер не найден — работает автономный режим', 'info');
      }
    } finally {
      testServerBtn.disabled = false;
      testServerBtn.textContent = prevLabel;
    }
  });
}

function formatLexiLabStatusTitle(status) {
  if (!status) return 'Локальный режим';
  if (status.state === 'syncing') return 'Синхронизация с LexiLab...';
  if (status.state === 'error') return 'Ошибка синхронизации';
  if (status.hasGistToken) return 'Подключён к GitHub Gist';
  if (status.hasLocalOriginLexiLab) return 'Локальный синк активен';
  return 'Облако не подключено';
}

function formatLexiLabStatusText(status) {
  if (!status) return '';
  if (status.state === 'syncing') return 'Отправляем изменения в LexiLab...';
  if (status.state === 'error' && status.error) {
    return status.error;
  }

  let base = '';
  const autoNote = status.enabled ? 'автосинк активен' : 'автосинк выключен';
  if (status.hasGistToken) {
    base =
      status.gistSource === 'shared-origin'
        ? `Токен обнаружен из LexiLab · ${autoNote}`
        : `Колода «Книги (Folio)» · ${autoNote}`;
  } else if (status.hasLocalOriginLexiLab) {
    base = `Общий домен github.io · ${autoNote}`;
  } else {
    base = 'Вставьте код LL1:... для синхронизации между устройствами';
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
  if (!settingsModalOpen || activeSettingsTab !== 'lexilab') return;
  const s = status || getLexiLabSyncStatus();
  const banner = document.getElementById('settings-lexilab-banner');
  const titleEl = document.getElementById('settings-lexilab-status-title');
  const subEl = document.getElementById('settings-lexilab-status');
  if (banner) {
    banner.classList.toggle('is-connected', Boolean(s.hasGistToken || s.hasLocalOriginLexiLab));
  }
  if (titleEl) titleEl.textContent = formatLexiLabStatusTitle(s);
  if (subEl) subEl.textContent = formatLexiLabStatusText(s);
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
 * Private 1-Click Local-Only Hash Key Onboarding (`#gemini=<KEY>`)
 * ========================================================================= */

function handlePrivateHashSetup() {
  try {
    const hash = window.location.hash || '';
    let rawValue = null;
    if (hash.startsWith('#gemini=')) {
      rawValue = hash.slice('#gemini='.length);
    } else if (hash.startsWith('#ai_key=')) {
      rawValue = hash.slice('#ai_key='.length);
    } else {
      return null;
    }

    // Immediately wipe hash from URL bar & browser history so key never persists in URL
    window.history.replaceState(null, '', window.location.pathname + window.location.search);

    const firstSegment = rawValue.split('&')[0] || '';
    let decoded = firstSegment;
    try {
      decoded = decodeURIComponent(firstSegment);
    } catch {
      decoded = firstSegment;
    }
    const key = decoded.trim();
    if (!key) return null;

    saveSettings({ aiProvider: 'gemini', aiApiKey: key });
    return 'Gemini API подключён локально (резерв: 3.5 Lite → 3.1 Lite → Gemma 4)';
  } catch {
    return null;
  }
}

/* =========================================================================
 * App Bootstrap
 * ========================================================================= */

async function bootstrap() {
  if (initialized) return;
  initialized = true;

  // 0. Check private local-only `#gemini=<KEY>` hash import & wipe URL hash immediately
  const hashSetupToast = handlePrivateHashSetup();

  // 1. Apply theme & typography immediately to prevent FOUC & hide offline pill
  applySettingsToDocument(getSettings());
  updateServerStatusBadge({ online: false });

  // 2. Eagerly warm offline quick dictionary & browser TTS voices (0ms word clicks!)
  preloadQuickDict().catch(() => {});
  preloadVoices();

  if (hashSetupToast) {
    showToast(hashSetupToast, 'success');
  }

  // 3. Wire header navigation & global chrome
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
    openSettingsModal('advanced');
  });

  document.getElementById('settings-modal-backdrop')?.addEventListener('click', () => {
    closeSettingsModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsModalOpen) {
      closeSettingsModal();
    }
  });

  // 4. Global app events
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

  window.addEventListener('folio:open-settings', (e) => {
    openSettingsModal(e.detail?.tab || null);
  });

  // 5. Initialize Word UI listeners
  initWordUI({
    onOpenSettings: (tab) => openSettingsModal(tab),
  });

  // 6. Initialize IndexedDB storage (seeds demo books on first visit)
  try {
    await initStorage();
  } catch (err) {
    console.error('[Folio] Storage init failed:', err);
    showToast('Не удалось инициализировать локальное хранилище', 'error');
  }

  // 7. Render initial view & badges immediately
  await Promise.all([
    refreshNavBadges(),
    navigateTo('library'),
  ]);

  // 8. Detect optional Python backend & register auto-updating SW in background
  detectBackend().then((status) => updateServerStatusBadge(status));
  registerAppServiceWorker().catch(() => {});
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
