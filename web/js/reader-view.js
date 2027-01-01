/**
 * Folio — Interactive Literary Reader View (`#view-reader`)
 * - Fixed Bottom Reading Dock with hairline progress bar & remaining reading time
 * - Focus / Zen Mode (Z) & Fullscreen Mode (F) with graceful CSS fallback
 * - Quick Appearance (`Aa`) Popover right above the bottom dock
 * - Background chapter prewarming for 0ms word translation
 * - Word-level clickable tokenization with 3-click expanding popover integration
 * - Multi-word phrase selection bar + on-demand inline paragraph translation
 * - Scroll & CSS Multi-Column Paginated reading modes + TOC/Bookmarks drawer
 */

import { THEMES, FONTS, PAPER_TEXTURES, getSettings, saveSettings } from './config.js';
import {
  getBook,
  updateBookProgress,
  addBookmark,
  removeBookmark,
  getSavedWordSet,
  saveVocabItem,
} from './storage.js';
import { translateText, prewarmChapterWords } from './translate-api.js';
import { speakSentence, stopSpeech } from './tts.js';
import { normalizeWord, analyzeWordForm } from './morphology.js';
import { flushCloudPush } from './cloud-sync.js';
import {
  openWordPopover,
  closeWordPopover,
  closeAllWordOverlays,
} from './word-ui.js';
import { showToast, openSettingsModal, hideThemedTooltip } from './app.js';

const WORD_TOKEN_RE = /([A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-z]+)*(?:-[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-z]+)*)*)/g;
const ABBREV_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|e\.g|i\.e|No|Fig|Ch|Vol)\.$/i;

let active = false;
let currentBook = null;
let chapterIndex = 0;
let pageIndex = 0;
let totalPages = 1;
let totalCols = 1;
let columnsPerSpread = 1;
let spreadStride = 0;
let dockPeekTimer = null;
let lastVpSize = { w: 0, h: 0 };
let readingMode = 'scroll';
let savedWordSet = new Set();
let savedPhrases = [];
let tocOpen = false;
let tocTab = 'toc';
let aaPopoverOpen = false;
let volumePopoverOpen = false;
let volumeHoverTimer = null;
let focusMode = false;
let nativeFullscreenActive = false;
let paraTranslations = new Map();
let chapterWordOffsets = [];
let totalBookWords = 1;
let lastLayoutSettings = null;

let callbacks = {
  onBackToLibrary: () => {},
  onOpenSettings: (tab) => openSettingsModal(tab),
};

let scrollSaveTimer = null;
let selectionTimer = null;
let resizeObserver = null;
let activeSelectionText = '';
let touchStartX = 0;
let touchStartY = 0;

/* =========================================================================
 * Public Lifecycle
 * ========================================================================= */

export async function openBookInReader(bookId, cbs = {}) {
  callbacks = {
    onBackToLibrary: cbs.onBackToLibrary || callbacks.onBackToLibrary,
    onOpenSettings: cbs.onOpenSettings || openSettingsModal,
  };

  closeReaderView();

  const book = await getBook(bookId);
  if (!book) {
    showToast('Не удалось открыть книгу', 'error');
    return;
  }

  active = true;
  currentBook = book;
  paraTranslations = new Map();
  if (hasNativeFullscreenBridge()) {
    nativeFullscreenActive = readNativeFullscreenState();
    document.documentElement.classList.toggle('is-native-fullscreen', nativeFullscreenActive);
  }
  computeChapterWordOffsets(book);

  const settings = getSettings();
  readingMode = settings.readingMode === 'paginated' ? 'paginated' : 'scroll';
  lastLayoutSettings = {
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    fontFamily: settings.fontFamily,
    contentWidth: settings.contentWidth,
    textAlign: settings.textAlign || 'left',
    paperTexture: settings.paperTexture || 'parchment',
    theme: settings.theme || 'paper',
    readingMode,
  };
  savedWordSet = await getSavedWordSet();
  savedPhrases = extractSavedPhrases(savedWordSet);

  const maxChapter = Math.max(0, (book.chapters?.length || 1) - 1);
  chapterIndex = Math.max(0, Math.min(book.progress?.chapterIndex || 0, maxChapter));
  pageIndex = Math.max(0, book.progress?.pageIndex || 0);

  const savedParaIdx = Number(book.progress?.paragraphIndex);
  attachGlobalListeners();
  renderReaderShell();
  renderCurrentChapter({
    targetParagraphIndex: Number.isFinite(savedParaIdx) && savedParaIdx > 0 ? savedParaIdx : undefined,
    restoreScrollRatio: readingMode === 'scroll' ? (book.progress?.scrollRatio || 0) : 0,
    targetPageIndex: readingMode === 'paginated' ? pageIndex : 0,
  });
}

export function getReaderContextActions() {
  if (!active) return null;
  return {
    openToc: () => openTocDrawer('toc'),
    toggleBookmark: () => toggleCurrentBookmark(),
    toggleMode: () => {
      const nextMode = readingMode === 'paginated' ? 'scroll' : 'paginated';
      saveSettings({ readingMode: nextMode });
    },
    toggleFullscreen: () => toggleFullscreen(),
    exitFullscreen: () => exitFullscreenCleanly(),
    toggleFocus: () => setFocusMode(!focusMode),
    backToLibrary: () => {
      saveProgressNow();
      flushCloudPush().catch(() => {});
      callbacks.onBackToLibrary();
    },
    getCurrentBook: () => currentBook,
    extractSentenceForWordEl: (wordEl) => {
      const pIdx = Number(wordEl?.dataset?.p);
      const para = getCurrentChapter()?.paragraphs?.[pIdx];
      return extractSentenceForWord(wordEl, para?.text || '');
    },
    refreshBookTitle: (updatedBook) => {
      if (currentBook && updatedBook && currentBook.id === updatedBook.id) {
        currentBook.title = updatedBook.title;
        currentBook.author = updatedBook.author;
        currentBook.coverColor = updatedBook.coverColor;
        currentBook.coverImage = updatedBook.coverImage;
        const titleEl = document.querySelector('#reader-toolbar .reader-book-title');
        if (titleEl) titleEl.textContent = updatedBook.title;
      }
    },
  };
}

function syncPaginatedHtmlClass() {
  document.documentElement.classList.toggle(
    'is-paginated-mode',
    Boolean(active && readingMode === 'paginated')
  );
}

export function closeReaderView() {
  if (!active) return;
  active = false;
  tocOpen = false;

  syncPaginatedHtmlClass();
  clearDockPeekTimer();
  const hoverZone = document.getElementById('focus-dock-hover');
  if (hoverZone) {
    hoverZone.onpointerenter = null;
    hoverZone.hidden = true;
  }

  setFocusMode(false, { skipRecalc: true });
  closeAaPopover();
  closeVolumePopover();
  exitFullscreenCleanly();

  stopSpeech();
  hideSelectionBar();
  closeTocDrawer();
  closeAllWordOverlays();

  if (scrollSaveTimer) {
    window.clearTimeout(scrollSaveTimer);
    scrollSaveTimer = null;
  }
  if (selectionTimer) {
    window.clearTimeout(selectionTimer);
    selectionTimer = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }

  detachGlobalListeners();
}

/* =========================================================================
 * Reader Shell & Fixed Bottom Dock Rendering
 * ========================================================================= */

function renderReaderShell() {
  const container = document.getElementById('view-reader');
  if (!container || !currentBook) return;

  const settings = getSettings();
  const chapter = getCurrentChapter();
  const percent = computeOverallPercent();
  const progressHTML = formatProgressPillHTML(percent);
  const bookmarked = hasBookmarkInCurrentChapter();
  const isFs = isFullscreenActive();

  container.innerHTML = `
    <div class="reader-shell ${settings.highlightSavedWords ? 'reader-show-saved' : ''}" id="reader-shell">
      <button type="button" id="bookmate-ribbon" class="bookmate-ribbon ${bookmarked ? 'is-bookmarked' : ''}"
        title="${bookmarked ? 'Убрать закладку' : 'Поставить закладку'}" aria-label="Закладка"></button>

      <div class="reader-stage ${readingMode === 'paginated' ? 'reader-stage--paginated' : ''}" id="reader-stage"></div>

      <div class="reader-toolbar" id="reader-toolbar">
        <div class="reader-progress-track" aria-hidden="true">
          <div class="reader-progress-fill" id="reader-progress-fill" style="width: ${percent}%"></div>
        </div>

        <div class="reader-toolbar__inner">
          <div class="reader-toolbar__left">
            <button type="button" class="reader-back-btn" id="btn-reader-back" aria-label="Назад в библиотеку" title="Назад в библиотеку">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="19" y1="12" x2="5" y2="12"/>
                <polyline points="12 19 5 12 12 5"/>
              </svg>
              <span class="reader-back-btn__label">Библиотека</span>
            </button>

            <div class="reader-book-meta">
              <div class="reader-book-title">${escapeHtml(currentBook.title)}</div>
              <div class="reader-chapter-subtitle" id="reader-chapter-subtitle">${escapeHtml(chapter?.title || '')}</div>
            </div>
          </div>

          <div class="reader-toolbar__actions">
            <button type="button" class="reader-tool-btn" id="btn-reader-toc" title="Оглавление и закладки" aria-label="Оглавление и закладки">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                <line x1="4" y1="6" x2="20" y2="6"/>
                <line x1="4" y1="12" x2="15" y2="12"/>
                <line x1="4" y1="18" x2="18" y2="18"/>
              </svg>
              <span class="reader-tool-btn__label">Главы</span>
            </button>

            <button type="button" class="reader-tool-btn ${bookmarked ? 'is-bookmarked' : ''}" id="btn-reader-bookmark"
              title="${bookmarked ? 'Удалить закладку' : 'Добавить закладку'}" aria-label="Закладка">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="${bookmarked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
              </svg>
            </button>

            <button type="button" class="reader-tool-btn ${readingMode === 'paginated' ? 'is-active' : ''}" id="btn-reader-mode"
              title="${readingMode === 'paginated' ? 'Переключить на ленту (скролл)' : 'Переключить на книжные страницы'}"
              aria-label="Режим чтения">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/>
                <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>
              </svg>
              <span class="reader-tool-btn__label">${readingMode === 'paginated' ? 'Книга' : 'Лента'}</span>
            </button>

            <button type="button" class="reader-tool-btn ${settings.autoSpeak ? '' : 'is-muted'}" id="btn-reader-audio"
              title="Озвучка слов (клик — вкл/выкл)"
              aria-label="Озвучка слов">
              ${settings.autoSpeak ? iconSpeakerOn() : iconSpeakerOff()}
            </button>

            <span class="reader-tool-divider" aria-hidden="true"></span>

            <button type="button" class="reader-tool-btn reader-tool-btn--aa" id="btn-reader-aa"
              title="Шрифт и тема (Aa)" aria-label="Быстрое оформление">
              Aa
            </button>

            <button type="button" class="reader-tool-btn ${focusMode ? 'is-active' : ''}" id="btn-reader-focus"
              title="Режим фокуса (Z)" aria-label="Режим фокуса">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
              <span class="reader-tool-btn__label">Фокус</span>
            </button>

            <button type="button" class="reader-tool-btn ${isFs ? 'is-active' : ''}" id="btn-reader-fullscreen"
              title="Полный экран (F)" aria-label="Полный экран">
              ${iconFullscreen(isFs)}
            </button>

            <span class="reader-percent-pill" id="reader-percent-pill">${progressHTML}</span>
          </div>
        </div>
      </div>
    </div>
  `;

  bindToolbarEvents(container);
}

function bindToolbarEvents(container) {
  container.querySelector('#btn-reader-back')?.addEventListener('click', () => {
    saveProgressNow();
    flushCloudPush().catch(() => {});
    callbacks.onBackToLibrary();
  });

  container.querySelector('#btn-reader-toc')?.addEventListener('click', () => {
    closeAaPopover();
    openTocDrawer('toc');
  });

  container.querySelector('#btn-reader-bookmark')?.addEventListener('click', async () => {
    await toggleCurrentBookmark();
  });

  container.querySelector('#bookmate-ribbon')?.addEventListener('click', async () => {
    await toggleCurrentBookmark();
  });

  container.querySelector('#btn-reader-mode')?.addEventListener('click', () => {
    const nextMode = readingMode === 'paginated' ? 'scroll' : 'paginated';
    saveSettings({ readingMode: nextMode });
  });

  const audioBtn = container.querySelector('#btn-reader-audio');
  audioBtn?.addEventListener('click', () => {
    const s = getSettings();
    const next = !s.autoSpeak;
    saveSettings({ autoSpeak: next });
    if (volumePopoverOpen) {
      syncVolumePopoverStatus(next);
    }
    showToast(next ? 'Авто-озвучка слов включена' : 'Авто-озвучка слов выключена', 'info');
  });

  audioBtn?.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return;
    openVolumePopover();
  });

  audioBtn?.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return;
    scheduleCloseVolumePopover(200);
  });

  container.querySelector('#btn-reader-aa')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeVolumePopover();
    toggleAaPopover();
  });

  container.querySelector('#btn-reader-focus')?.addEventListener('click', () => {
    setFocusMode(!focusMode);
  });

  container.querySelector('#btn-reader-fullscreen')?.addEventListener('click', () => {
    toggleFullscreen();
  });

  const hoverZone = document.getElementById('focus-dock-hover');
  if (hoverZone) {
    hoverZone.onpointerenter = () => showFocusDockPeek();
  }

  const toolbar = container.querySelector('#reader-toolbar');
  if (toolbar) {
    toolbar.addEventListener('pointerenter', () => {
      if (focusMode) showFocusDockPeek();
    });
    toolbar.addEventListener('pointerleave', () => {
      if (focusMode) scheduleHideFocusDockPeek();
    });
  }
}

function clearDockPeekTimer() {
  if (dockPeekTimer) {
    window.clearTimeout(dockPeekTimer);
    dockPeekTimer = null;
  }
}

function showFocusDockPeek() {
  clearDockPeekTimer();
  if (focusMode) {
    document.body.classList.add('is-dock-peek');
  }
}

function scheduleHideFocusDockPeek() {
  clearDockPeekTimer();
  if (!focusMode || aaPopoverOpen || volumePopoverOpen) return;
  dockPeekTimer = window.setTimeout(() => {
    dockPeekTimer = null;
    if (focusMode && !aaPopoverOpen && !volumePopoverOpen) {
      document.body.classList.remove('is-dock-peek');
    }
  }, 350);
}

/* =========================================================================
 * Hover Volume Popover (`#reader-volume-popover`) on `#btn-reader-audio`
 * ========================================================================= */

function clearVolumeHoverTimer() {
  if (volumeHoverTimer) {
    window.clearTimeout(volumeHoverTimer);
    volumeHoverTimer = null;
  }
}

function scheduleCloseVolumePopover(delay = 200) {
  clearVolumeHoverTimer();
  volumeHoverTimer = window.setTimeout(() => {
    volumeHoverTimer = null;
    closeVolumePopover();
  }, delay);
}

function openVolumePopover() {
  clearVolumeHoverTimer();
  const pop = document.getElementById('reader-volume-popover');
  const btn = document.getElementById('btn-reader-audio');
  if (!pop || !btn) return;

  hideThemedTooltip();
  if (aaPopoverOpen) closeAaPopover();

  const s = getSettings();
  const volPct = Math.round(
    Math.max(0, Math.min(1, Number.isFinite(Number(s.speechVolume)) ? Number(s.speechVolume) : 1)) * 100
  );
  const accent = s.accent === 'uk' ? 'uk' : 'us';

  pop.innerHTML = `
    <div class="vol-pop__header">
      <span class="vol-pop__title">Озвучка слов</span>
      <span class="vol-pop__status ${s.autoSpeak ? 'is-on' : ''}" id="vol-pop-status">${s.autoSpeak ? 'Вкл' : 'Выкл'}</span>
    </div>
    <div class="vol-pop__row">
      <label class="vol-pop__label" for="vol-pop-slider">Громкость</label>
      <span class="vol-pop__val" id="vol-pop-val">${volPct}%</span>
    </div>
    <input id="vol-pop-slider" class="setting-slider vol-pop__slider" type="range" min="0" max="100" step="5" value="${volPct}" aria-label="Громкость озвучки">
    <div class="vol-pop__accents" role="radiogroup" aria-label="Акцент озвучки">
      <button type="button" class="vol-pop__accent-btn ${accent === 'us' ? 'is-active' : ''}" data-vol-accent="us">US</button>
      <button type="button" class="vol-pop__accent-btn ${accent === 'uk' ? 'is-active' : ''}" data-vol-accent="uk">UK</button>
    </div>
  `;

  pop.hidden = false;
  volumePopoverOpen = true;

  const rect = btn.getBoundingClientRect();
  const pw = pop.offsetWidth || 224;
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - pw / 2, window.innerWidth - pw - 12));
  const bottom = Math.max(12, window.innerHeight - rect.top + 10);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.bottom = `${Math.round(bottom)}px`;

  const slider = pop.querySelector('#vol-pop-slider');
  const valEl = pop.querySelector('#vol-pop-val');
  slider?.addEventListener('input', (e) => {
    e.stopPropagation();
    const pct = Math.max(0, Math.min(100, Math.round(Number(slider.value))));
    if (valEl) valEl.textContent = `${pct}%`;
    saveSettings({ speechVolume: pct / 100 });
  });

  pop.onclick = (e) => {
    e.stopPropagation();
    const accBtn = e.target.closest('[data-vol-accent]');
    if (accBtn) {
      const nextAccent = accBtn.dataset.volAccent === 'uk' ? 'uk' : 'us';
      saveSettings({ accent: nextAccent });
      pop.querySelectorAll('[data-vol-accent]').forEach((b) =>
        b.classList.toggle('is-active', b === accBtn)
      );
    }
  };

  pop.onpointerenter = () => {
    clearVolumeHoverTimer();
    if (focusMode) showFocusDockPeek();
  };

  pop.onpointerleave = (e) => {
    if (e.pointerType === 'touch') return;
    scheduleCloseVolumePopover(200);
  };
}

function syncVolumePopoverStatus(enabled) {
  const statusEl = document.getElementById('vol-pop-status');
  if (statusEl) {
    statusEl.classList.toggle('is-on', Boolean(enabled));
    statusEl.textContent = enabled ? 'Вкл' : 'Выкл';
  }
}

function closeVolumePopover() {
  clearVolumeHoverTimer();
  volumePopoverOpen = false;
  const pop = document.getElementById('reader-volume-popover');
  if (pop) {
    pop.hidden = true;
    pop.innerHTML = '';
    pop.onpointerenter = null;
    pop.onpointerleave = null;
    pop.onclick = null;
  }
  if (focusMode) {
    scheduleHideFocusDockPeek();
  }
}

/* =========================================================================
 * Quick Appearance (`Aa`) Popover (`#reader-aa-popover`)
 * ========================================================================= */

function toggleAaPopover() {
  if (aaPopoverOpen) {
    closeAaPopover();
  } else {
    openAaPopover();
  }
}

function openAaPopover() {
  const pop = document.getElementById('reader-aa-popover');
  if (!pop) return;

  closeWordPopover();
  hideSelectionBar();

  aaPopoverOpen = true;
  renderAaPopoverContent(pop);
  pop.hidden = false;
  document.getElementById('btn-reader-aa')?.classList.add('is-active');
}

function closeAaPopover() {
  aaPopoverOpen = false;
  const pop = document.getElementById('reader-aa-popover');
  if (pop) {
    pop.hidden = true;
    pop.innerHTML = '';
  }
  document.getElementById('btn-reader-aa')?.classList.remove('is-active');
  if (focusMode) {
    scheduleHideFocusDockPeek();
  }
}

function renderAaPopoverContent(pop) {
  const s = getSettings();
  const lh = Number(s.lineHeight) || 1.75;
  const activeTheme = THEMES.some((t) => t.id === s.theme) ? s.theme : 'paper';
  const activeTexture = PAPER_TEXTURES.some((t) => t.id === s.paperTexture)
    ? s.paperTexture
    : 'parchment';
  const activeFont =
    s.fontFamily === 'literata' ? 'serif' : s.fontFamily === 'georgia' ? 'classic' : s.fontFamily || 'serif';
  const volPct = Math.round(
    Math.max(0, Math.min(1, Number.isFinite(Number(s.speechVolume)) ? Number(s.speechVolume) : 1)) * 100
  );

  pop.innerHTML = `
    <div class="aa-popover__header">
      <div class="aa-popover__title">Оформление чтения</div>
      <button type="button" class="icon-btn icon-btn--sm" id="btn-aa-close" aria-label="Закрыть">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Тема</div>
      <div class="aa-themes">
        ${THEMES.map(
          (t) => `
          <button type="button" class="aa-theme-btn aa-theme-btn--${escapeAttr(t.id)} ${activeTheme === t.id ? 'is-active' : ''}"
            data-aa-theme="${escapeAttr(t.id)}" title="${escapeAttr(t.name)}" aria-label="${escapeAttr(t.name)}">
            <span class="aa-theme-btn__swatch">Aa</span>
          </button>
        `
        ).join('')}
      </div>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Фактура</div>
      <div class="aa-pills">
        ${PAPER_TEXTURES.map(
          (tex) => `
          <button type="button" class="aa-pill ${activeTexture === tex.id ? 'is-active' : ''}" data-aa-texture="${escapeAttr(tex.id)}">
            ${escapeHtml(tex.name)}
          </button>
        `
        ).join('')}
      </div>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Размер шрифта</div>
      <div class="aa-stepper">
        <button type="button" class="aa-stepper__btn" data-aa-size-delta="-1" ${s.fontSize <= 14 ? 'disabled' : ''} aria-label="Уменьшить шрифт">A−</button>
        <span class="aa-stepper__val" id="aa-size-val">${s.fontSize} px</span>
        <button type="button" class="aa-stepper__btn" data-aa-size-delta="1" ${s.fontSize >= 28 ? 'disabled' : ''} aria-label="Увеличить шрифт">A+</button>
      </div>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Шрифт</div>
      <div class="aa-pills">
        ${FONTS.map(
          (f) => `
          <button type="button" class="aa-pill ${activeFont === f.id ? 'is-active' : ''}"
            data-aa-font="${escapeAttr(f.id)}" style="font-family: ${escapeAttr(f.cssVar)}">
            ${escapeHtml(f.name)}
          </button>
        `
        ).join('')}
      </div>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Громкость озвучки</div>
      <div class="aa-volume-row">
        <input id="aa-speech-volume" class="setting-slider" type="range" min="0" max="100" step="5" value="${volPct}" aria-label="Громкость озвучки">
        <span class="aa-volume-row__val" id="aa-volume-val">${volPct}%</span>
      </div>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Интервал строк</div>
      <div class="aa-pills">
        <button type="button" class="aa-pill ${lh <= 1.58 ? 'is-active' : ''}" data-aa-lh="1.5">Плотно</button>
        <button type="button" class="aa-pill ${lh > 1.58 && lh < 1.88 ? 'is-active' : ''}" data-aa-lh="1.75">Обычно</button>
        <button type="button" class="aa-pill ${lh >= 1.88 ? 'is-active' : ''}" data-aa-lh="2.0">Свободно</button>
      </div>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Выравнивание</div>
      <div class="aa-pills">
        <button type="button" class="aa-pill ${s.textAlign !== 'justify' ? 'is-active' : ''}" data-aa-align="left">По левому</button>
        <button type="button" class="aa-pill ${s.textAlign === 'justify' ? 'is-active' : ''}" data-aa-align="justify">По ширине</button>
      </div>
    </div>

    <div class="aa-section">
      <div class="aa-section__label">Режим чтения</div>
      <div class="aa-pills">
        <button type="button" class="aa-pill ${s.readingMode !== 'paginated' ? 'is-active' : ''}" data-aa-mode="scroll">Лента</button>
        <button type="button" class="aa-pill ${s.readingMode === 'paginated' ? 'is-active' : ''}" data-aa-mode="paginated">${window.innerWidth >= 860 ? 'Книга (2 кол.)' : 'Книга'}</button>
      </div>
    </div>

    <div class="aa-popover__footer">
      <button type="button" class="btn btn--secondary btn--sm" id="btn-aa-all-settings">Все настройки →</button>
    </div>
  `;

  const aaVolInput = pop.querySelector('#aa-speech-volume');
  const aaVolVal = pop.querySelector('#aa-volume-val');
  aaVolInput?.addEventListener('input', (e) => {
    e.stopPropagation();
    const pct = Math.max(0, Math.min(100, Math.round(Number(aaVolInput.value))));
    if (aaVolVal) aaVolVal.textContent = `${pct}%`;
    saveSettings({ speechVolume: pct / 100 });
  });

  pop.onclick = (e) => {
    e.stopPropagation();

    if (e.target.closest('#btn-aa-close')) {
      closeAaPopover();
      return;
    }

    if (e.target.closest('#btn-aa-all-settings')) {
      closeAaPopover();
      callbacks.onOpenSettings('appearance');
      return;
    }

    const themeBtn = e.target.closest('[data-aa-theme]');
    if (themeBtn) {
      saveSettings({ theme: themeBtn.dataset.aaTheme });
      pop.querySelectorAll('[data-aa-theme]').forEach((b) =>
        b.classList.toggle('is-active', b === themeBtn)
      );
      return;
    }

    const textureBtn = e.target.closest('[data-aa-texture]');
    if (textureBtn) {
      saveSettings({ paperTexture: textureBtn.dataset.aaTexture || 'parchment' });
      pop.querySelectorAll('[data-aa-texture]').forEach((b) =>
        b.classList.toggle('is-active', b === textureBtn)
      );
      return;
    }

    const deltaBtn = e.target.closest('[data-aa-size-delta]');
    if (deltaBtn) {
      const cur = getSettings();
      const next = Math.max(14, Math.min(28, Number(cur.fontSize || 19) + Number(deltaBtn.dataset.aaSizeDelta)));
      saveSettings({ fontSize: next });
      renderAaPopoverContent(pop);
      return;
    }

    const fontBtn = e.target.closest('[data-aa-font]');
    if (fontBtn) {
      saveSettings({ fontFamily: fontBtn.dataset.aaFont });
      pop.querySelectorAll('[data-aa-font]').forEach((b) =>
        b.classList.toggle('is-active', b === fontBtn)
      );
      return;
    }

    const lhBtn = e.target.closest('[data-aa-lh]');
    if (lhBtn) {
      saveSettings({ lineHeight: Number(lhBtn.dataset.aaLh) });
      pop.querySelectorAll('[data-aa-lh]').forEach((b) =>
        b.classList.toggle('is-active', b === lhBtn)
      );
      return;
    }

    const alignBtn = e.target.closest('[data-aa-align]');
    if (alignBtn) {
      const nextAlign = alignBtn.dataset.aaAlign === 'justify' ? 'justify' : 'left';
      saveSettings({ textAlign: nextAlign });
      pop.querySelectorAll('[data-aa-align]').forEach((b) =>
        b.classList.toggle('is-active', b === alignBtn)
      );
      return;
    }

    const modeBtn = e.target.closest('[data-aa-mode]');
    if (modeBtn) {
      saveSettings({ readingMode: modeBtn.dataset.aaMode });
      pop.querySelectorAll('[data-aa-mode]').forEach((b) =>
        b.classList.toggle('is-active', b === modeBtn)
      );
    }
  };
}

/* =========================================================================
 * Focus / Zen Mode & Fullscreen Mode
 * ========================================================================= */

function setFocusMode(enabled, { skipRecalc = false } = {}) {
  focusMode = Boolean(enabled);
  clearDockPeekTimer();
  document.body.classList.toggle('is-focus', focusMode);
  document.body.classList.remove('is-dock-peek');

  const hoverZone = document.getElementById('focus-dock-hover');
  const progressLine = document.getElementById('focus-progress-line');
  if (hoverZone) hoverZone.hidden = !focusMode;
  if (progressLine) progressLine.hidden = !focusMode;

  document.getElementById('btn-reader-focus')?.classList.toggle('is-active', focusMode);

  if (focusMode) {
    closeAaPopover();
    closeVolumePopover();
  }

  if (!skipRecalc && active && readingMode === 'paginated') {
    window.requestAnimationFrame(() => recalculatePagination({ preserveRatio: true }));
  }
}

function hasNativeFullscreenBridge() {
  return typeof window !== 'undefined' && typeof window.FolioApp?.setFullscreen === 'function';
}

function readNativeFullscreenState() {
  try {
    if (typeof window.FolioApp?.isFullscreen === 'function') {
      return Boolean(window.FolioApp.isFullscreen());
    }
  } catch {
    // Ignore bridge error
  }
  return nativeFullscreenActive;
}

function isFullscreenActive() {
  if (hasNativeFullscreenBridge()) {
    return nativeFullscreenActive;
  }
  return Boolean(
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    document.documentElement.classList.contains('is-fullscreen')
  );
}

function syncFullscreenButtonUI() {
  const btn = document.getElementById('btn-reader-fullscreen');
  if (!btn) return;
  const fs = isFullscreenActive();
  btn.classList.toggle('is-active', fs);
  btn.title = fs ? 'Выйти из полного экрана (F)' : 'Полный экран (F)';
  btn.innerHTML = iconFullscreen(fs);
}

async function toggleFullscreen() {
  if (hasNativeFullscreenBridge()) {
    const next = !nativeFullscreenActive;
    nativeFullscreenActive = next;
    document.documentElement.classList.toggle('is-native-fullscreen', next);
    try {
      window.FolioApp.setFullscreen(next);
      window.FolioApp?.haptic?.('tap');
    } catch {
      // Ignore bridge error
    }
    syncFullscreenButtonUI();
    if (readingMode === 'paginated') {
      window.setTimeout(() => {
        if (active && readingMode === 'paginated') {
          recalculatePagination({ preserveRatio: true });
        }
      }, 80);
    }
    return;
  }

  if (isFullscreenActive()) {
    await exitFullscreenCleanly();
  } else {
    try {
      const root = document.documentElement;
      if (typeof root.requestFullscreen === 'function') {
        await root.requestFullscreen();
      } else if (typeof root.webkitRequestFullscreen === 'function') {
        root.webkitRequestFullscreen();
      } else {
        root.classList.add('is-fullscreen');
        document.body.classList.add('is-fullscreen');
      }
    } catch {
      document.documentElement.classList.add('is-fullscreen');
      document.body.classList.add('is-fullscreen');
    }
    syncFullscreenButtonUI();
    if (readingMode === 'paginated') {
      window.requestAnimationFrame(() => recalculatePagination({ preserveRatio: true }));
    }
  }
}

async function exitFullscreenCleanly() {
  if (hasNativeFullscreenBridge()) {
    const wasActive = nativeFullscreenActive || document.documentElement.classList.contains('is-native-fullscreen');
    nativeFullscreenActive = false;
    document.documentElement.classList.remove('is-native-fullscreen');
    if (wasActive) {
      try {
        window.FolioApp.setFullscreen(false);
      } catch {
        // Ignore bridge error
      }
    }
    syncFullscreenButtonUI();
    if (active && readingMode === 'paginated') {
      window.setTimeout(() => {
        if (active && readingMode === 'paginated') {
          recalculatePagination({ preserveRatio: true });
        }
      }, 80);
    }
    return;
  }

  document.documentElement.classList.remove('is-fullscreen');
  document.body.classList.remove('is-fullscreen');
  try {
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      await document.exitFullscreen();
    } else if (document.webkitFullscreenElement && typeof document.webkitExitFullscreen === 'function') {
      document.webkitExitFullscreen();
    }
  } catch {
    // Ignore browser fullscreen restrictions
  }
  syncFullscreenButtonUI();
}

function handleNativeFullscreenChanged(e) {
  const next = typeof e?.detail?.fullscreen === 'boolean'
    ? e.detail.fullscreen
    : readNativeFullscreenState();
  nativeFullscreenActive = next;
  document.documentElement.classList.toggle('is-native-fullscreen', next);
  syncFullscreenButtonUI();
  if (active && readingMode === 'paginated') {
    window.setTimeout(() => {
      if (active && readingMode === 'paginated') {
        recalculatePagination({ preserveRatio: true });
      }
    }, 80);
  }
}

function handleFullscreenChange() {
  if (!document.fullscreenElement && !document.webkitFullscreenElement) {
    document.documentElement.classList.remove('is-fullscreen');
    document.body.classList.remove('is-fullscreen');
  }
  syncFullscreenButtonUI();
  if (active && readingMode === 'paginated') {
    window.requestAnimationFrame(() => recalculatePagination({ preserveRatio: true }));
  }
}

/* =========================================================================
 * Chapter & Content Rendering (Scroll + Paginated Modes)
 * ========================================================================= */

function renderCurrentChapter(options = {}) {
  const stage = document.getElementById('reader-stage');
  if (!stage || !currentBook) return;

  closeWordPopover();
  hideSelectionBar();

  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }

  const chapters = currentBook.chapters || [];
  chapterIndex = Math.max(0, Math.min(chapterIndex, Math.max(0, chapters.length - 1)));
  const chapter = chapters[chapterIndex];

  const subtitleEl = document.getElementById('reader-chapter-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = chapter?.title || `Глава ${chapterIndex + 1}`;
  }

  syncPaginatedHtmlClass();
  stage.classList.toggle('reader-stage--paginated', readingMode === 'paginated');

  const contentHTML = buildChapterContentHTML(chapter, chapterIndex, chapters.length);

  if (readingMode === 'paginated') {
    stage.innerHTML = `
      <div class="book-hardcover" id="book-hardcover">
        <div class="book-stack book-stack--left" id="book-stack-left" data-action="prev-page"
          title="Предыдущий разворот" role="button" tabindex="-1" aria-label="Предыдущий разворот"></div>

        <div class="reader-paginated-viewport ${window.innerWidth >= 860 ? 'is-two-col' : ''}" id="reader-paginated-viewport">
          <div class="reader-spread-mask" id="reader-spread-mask">
            <article class="reader-body reader-body--paginated is-no-transition" id="reader-body" lang="en">
              ${contentHTML}
            </article>
          </div>
          <div class="book-page-numbers" id="book-page-numbers" aria-hidden="true"></div>
          <button type="button" class="book-edge-zone book-edge-zone--prev" data-action="prev-page" aria-label="Предыдущая страница"></button>
          <button type="button" class="book-edge-zone book-edge-zone--next" data-action="next-page" aria-label="Следующая страница"></button>
        </div>

        <div class="book-stack book-stack--right" id="book-stack-right" data-action="next-page"
          title="Следующий разворот" role="button" tabindex="-1" aria-label="Следующий разворот"></div>
      </div>
    `;

    bindStageContentEvents(stage);
    bindPaginatedControls(stage);

    pageIndex = options.targetPageIndex ?? 0;
    lastVpSize = { w: 0, h: 0 };
    window.scrollTo({ top: 0, behavior: 'instant' });

    if (options.immediateLayout) {
      recalculatePagination({ targetPage: pageIndex, targetParagraphIndex: options.targetParagraphIndex });
    } else {
      window.requestAnimationFrame(() => {
        recalculatePagination({ targetPage: pageIndex, targetParagraphIndex: options.targetParagraphIndex });
      });
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (active && readingMode === 'paginated') {
          recalculatePagination({ preserveRatio: true });
        }
      });
    }

    const viewport = document.getElementById('reader-paginated-viewport');
    if (viewport && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (!active || readingMode !== 'paginated') return;
        const w = viewport.clientWidth;
        const h = viewport.clientHeight;
        if (Math.abs(w - lastVpSize.w) < 2 && Math.abs(h - lastVpSize.h) < 2) return;
        recalculatePagination({ preserveRatio: true });
      });
      resizeObserver.observe(viewport);
    }
  } else {
    const prevChapter = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
    const nextChapter = chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1] : null;

    stage.innerHTML = `
      <article class="reader-body" id="reader-body" lang="en">
        ${contentHTML}
      </article>

      <nav class="reader-chapter-nav" aria-label="Навигация по главам">
        <button type="button" class="chapter-nav-btn" id="btn-prev-chapter" ${prevChapter ? '' : 'disabled'}>
          <span class="chapter-nav-btn__label">← Предыдущая глава</span>
          <span class="chapter-nav-btn__title">${escapeHtml(prevChapter?.title || 'Начало книги')}</span>
        </button>

        <button type="button" class="chapter-nav-btn chapter-nav-btn--next" id="btn-next-chapter" ${nextChapter ? '' : 'disabled'}>
          <span class="chapter-nav-btn__label">Следующая глава →</span>
          <span class="chapter-nav-btn__title">${escapeHtml(nextChapter?.title || 'Конец книги')}</span>
        </button>
      </nav>
    `;

    bindStageContentEvents(stage);

    stage.querySelector('#btn-prev-chapter')?.addEventListener('click', () => {
      if (chapterIndex > 0) {
        chapterIndex -= 1;
        renderCurrentChapter({ restoreScrollRatio: 0 });
        saveProgressNow();
      }
    });

    stage.querySelector('#btn-next-chapter')?.addEventListener('click', () => {
      if (chapterIndex < chapters.length - 1) {
        chapterIndex += 1;
        renderCurrentChapter({ restoreScrollRatio: 0 });
        saveProgressNow();
      }
    });

    window.requestAnimationFrame(() => {
      if (Number.isFinite(options.targetParagraphIndex) && options.targetParagraphIndex >= 0) {
        const targetEl = stage.querySelector(`[data-para-index="${options.targetParagraphIndex}"]`);
        if (targetEl) {
          const elTop = targetEl.getBoundingClientRect().top + window.scrollY;
          window.scrollTo({ top: Math.max(0, Math.round(elTop - 28)), behavior: 'instant' });
        } else if (options.restoreScrollRatio && options.restoreScrollRatio > 0) {
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          window.scrollTo({ top: Math.round(maxScroll * options.restoreScrollRatio), behavior: 'instant' });
        } else {
          window.scrollTo({ top: 0, behavior: 'instant' });
        }
      } else if (options.restoreScrollRatio && options.restoreScrollRatio > 0) {
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo({ top: Math.round(maxScroll * options.restoreScrollRatio), behavior: 'instant' });
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
      updateProgressUI();
    });
  }

  updateBookmarkButtonUI();
  updateProgressUI();

  // Silently prewarm rare words from this chapter for 0ms translation
  if (chapter && Array.isArray(chapter.paragraphs)) {
    const plainText = chapter.paragraphs.map((p) => p?.text || '').join('\n');
    try {
      prewarmChapterWords(plainText);
    } catch {
      // Non-fatal background prewarm
    }
  }
}

function buildChapterContentHTML(chapter, chIdx, totalChapters) {
  if (!chapter) {
    return `<div class="empty-state"><h3 class="empty-state__title">Глава пуста</h3></div>`;
  }

  const headerHTML = `
    <header class="reader-chapter-header">
      <h1 class="reader-chapter-title">${escapeHtml(chapter.title || `Глава ${chIdx + 1}`)}</h1>
    </header>
  `;

  const paragraphs = Array.isArray(chapter.paragraphs) ? chapter.paragraphs : [];
  let leadAssigned = false;

  const parasHTML = paragraphs
    .map((para, pIdx) => {
      const rawText = String(para?.text || '').trim();
      if (!rawText) return '';

      const type = para.type || 'paragraph';
      const tokenized = tokenizeParagraphToHTML(rawText, pIdx, savedWordSet);
      const trKey = `${chIdx}:${pIdx}`;
      const trState = paraTranslations.get(trKey);

      let tag = 'p';
      let cls = 'reader-para';
      if (type === 'heading') {
        tag = 'h2';
        cls = 'reader-heading';
      } else if (type === 'quote') {
        tag = 'blockquote';
        cls = 'reader-quote';
      } else if (!leadAssigned) {
        cls = 'reader-para reader-para--lead';
        leadAssigned = true;
      }

      const trBlock = trState && trState.open
        ? renderParaTranslationHTML(trState.text, pIdx)
        : '';

      return `
        <div class="reader-para-wrap" data-para-index="${pIdx}">
          <${tag} class="${cls}">${tokenized}</${tag}>
          <button type="button" class="para-tr-btn ${trState?.open ? 'is-active' : ''}" data-para-tr="${pIdx}"
            title="Перевести абзац" aria-label="Перевести абзац">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5 8l6 6"/>
              <path d="M4 14l6-6 2-3"/>
              <path d="M2 5h12"/>
              <path d="M7 2h1"/>
              <path d="M22 22l-5-10-5 10"/>
              <path d="M14 18h6"/>
            </svg>
          </button>
          <div class="para-translation-slot" data-para-tr-slot="${pIdx}">${trBlock}</div>
        </div>
      `;
    })
    .join('');

  return headerHTML + parasHTML;
}

function renderParaTranslationHTML(translation, pIdx) {
  return `
    <div class="para-translation" data-para-tr-card="${pIdx}">
      <div class="para-translation__text">${escapeHtml(translation)}</div>
      <div class="para-translation__actions">
        <button type="button" class="icon-btn icon-btn--sm" data-para-speak="${pIdx}" title="Озвучить абзац по-английски" aria-label="Озвучить абзац">
          ${iconSpeakerOn(15)}
        </button>
        <button type="button" class="icon-btn icon-btn--sm" data-para-tr-close="${pIdx}" title="Скрыть перевод" aria-label="Скрыть перевод">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
    </div>
  `;
}

/* =========================================================================
 * Interactive Word Tokenization & Sentence Extraction
 * ========================================================================= */

function isWordSaved(token, savedSet) {
  if (!savedSet || savedSet.size === 0) return false;
  const clean = normalizeWord(token);
  if (!clean) return false;
  if (savedSet.has(clean)) return true;
  try {
    const info = analyzeWordForm(clean);
    if (info?.lemma && savedSet.has(info.lemma)) return true;
  } catch {
    // ignore
  }
  return false;
}

function extractSavedPhrases(savedSet) {
  if (!savedSet || savedSet.size === 0) return [];
  const seen = new Set();
  const phrases = [];

  for (const entry of savedSet) {
    if (typeof entry !== 'string' || !/\s/.test(entry)) continue;
    const rawTokens = entry.match(WORD_TOKEN_RE);
    if (!rawTokens || rawTokens.length < 2) continue;
    const normTokens = rawTokens.map((t) => normalizeWord(t)).filter(Boolean);
    if (normTokens.length < 2) continue;
    const key = normTokens.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    phrases.push({ key, tokens: normTokens });
  }

  phrases.sort((a, b) => b.tokens.length - a.tokens.length);
  return phrases;
}

function tokenizeParagraphToHTML(text, paraIndex, savedSet, phrasesList = null) {
  const tokens = [];
  WORD_TOKEN_RE.lastIndex = 0;

  let match;
  while ((match = WORD_TOKEN_RE.exec(text)) !== null) {
    const word = match[0];
    tokens.push({
      start: match.index,
      end: match.index + word.length,
      word,
      norm: normalizeWord(word),
    });
  }

  if (tokens.length === 0) {
    return escapeHtml(text);
  }

  const phrases = Array.isArray(phrasesList)
    ? phrasesList
    : savedSet === savedWordSet
      ? savedPhrases
      : extractSavedPhrases(savedSet);

  const phraseRanges = new Map();
  if (phrases.length > 0 && tokens.length >= 2) {
    for (let i = 0; i < tokens.length; i += 1) {
      for (let p = 0; p < phrases.length; p += 1) {
        const pTokens = phrases[p].tokens;
        const pLen = pTokens.length;
        if (i + pLen > tokens.length) continue;
        if (tokens[i].norm !== pTokens[0]) continue;

        let matched = true;
        for (let k = 1; k < pLen; k += 1) {
          if (tokens[i + k].norm !== pTokens[k]) {
            matched = false;
            break;
          }
          const gap = text.slice(tokens[i + k - 1].end, tokens[i + k].start);
          if (/[.?!…\n\r]/.test(gap)) {
            matched = false;
            break;
          }
        }

        if (matched) {
          phraseRanges.set(i, { endIdx: i + pLen - 1, phrase: phrases[p].key });
          i += pLen - 1;
          break;
        }
      }
    }
  }

  let out = '';
  let lastIdx = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.start > lastIdx) {
      out += escapeHtml(text.slice(lastIdx, tok.start));
    }

    const range = phraseRanges.get(i);
    if (range) {
      out += `<span class="saved-phrase" data-phrase="${escapeAttr(range.phrase)}">`;
      for (let j = i; j <= range.endIdx; j += 1) {
        if (j > i) {
          out += escapeHtml(text.slice(tokens[j - 1].end, tokens[j].start));
        }
        const pt = tokens[j];
        const saved = isWordSaved(pt.word, savedSet);
        out += `<span class="w${saved ? ' w--saved' : ''}" data-word="${escapeAttr(pt.word)}" data-p="${paraIndex}">${escapeHtml(pt.word)}</span>`;
      }
      out += '</span>';
      lastIdx = tokens[range.endIdx].end;
      i = range.endIdx;
    } else {
      const saved = isWordSaved(tok.word, savedSet);
      out += `<span class="w${saved ? ' w--saved' : ''}" data-word="${escapeAttr(tok.word)}" data-p="${paraIndex}">${escapeHtml(tok.word)}</span>`;
      lastIdx = tok.end;
    }
  }

  if (lastIdx < text.length) {
    out += escapeHtml(text.slice(lastIdx));
  }
  return out;
}

function extractSentenceForWord(wordEl, rawParagraphText) {
  if (!rawParagraphText) return '';

  const paraEl = wordEl.closest('.reader-para, .reader-quote, .reader-heading');
  let charOffset = 0;

  if (paraEl) {
    const walker = document.createTreeWalker(paraEl, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      if (wordEl.contains(node)) break;
      charOffset += node.nodeValue ? node.nodeValue.length : 0;
    }
  } else {
    const idx = rawParagraphText.indexOf(wordEl.dataset.word || '');
    charOffset = idx >= 0 ? idx : 0;
  }

  const len = rawParagraphText.length;
  const wordLen = (wordEl.dataset.word || wordEl.textContent || '').length;
  const safeOffset = Math.max(0, Math.min(charOffset, len));

  let start = 0;
  for (let i = safeOffset - 1; i >= 0; i--) {
    const ch = rawParagraphText[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
      const snippetBefore = rawParagraphText.slice(Math.max(0, i - 10), i + 1);
      if (ch === '.' && ABBREV_RE.test(snippetBefore)) continue;
      let nextPos = i + 1;
      while (nextPos < len && /["'”’)\]]/.test(rawParagraphText[nextPos])) nextPos += 1;
      if (nextPos < len && /\s/.test(rawParagraphText[nextPos])) {
        start = nextPos;
        while (start < len && /\s/.test(rawParagraphText[start])) start += 1;
        break;
      }
    }
  }

  let end = len;
  for (let i = safeOffset + wordLen; i < len; i++) {
    const ch = rawParagraphText[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
      const snippetBefore = rawParagraphText.slice(Math.max(0, i - 10), i + 1);
      if (ch === '.' && ABBREV_RE.test(snippetBefore)) continue;
      end = i + 1;
      while (end < len && /["'”’)\]]/.test(rawParagraphText[end])) end += 1;
      if (end >= len || /\s/.test(rawParagraphText[end])) break;
    }
  }

  let sentence = rawParagraphText.slice(start, end).trim();
  if (sentence.length > 440) {
    const rel = Math.max(0, safeOffset - start);
    const winStart = Math.max(0, rel - 170);
    const winEnd = Math.min(sentence.length, rel + 190);
    sentence = (winStart > 0 ? '…' : '') + sentence.slice(winStart, winEnd).trim() + (winEnd < sentence.length ? '…' : '');
  }
  return sentence;
}

/* =========================================================================
 * Stage Interactions (3-Click Word Popover, Paragraph Translate, Phrase Bar)
 * ========================================================================= */

function bindStageContentEvents(stage) {
  stage.onclick = async (e) => {
    const trBtn = e.target.closest('[data-para-tr]');
    if (trBtn) {
      e.stopPropagation();
      const pIdx = Number(trBtn.dataset.paraTr);
      await toggleParagraphTranslation(pIdx, trBtn);
      return;
    }

    const speakBtn = e.target.closest('[data-para-speak]');
    if (speakBtn) {
      e.stopPropagation();
      const pIdx = Number(speakBtn.dataset.paraSpeak);
      const para = getCurrentChapter()?.paragraphs?.[pIdx];
      if (para?.text) speakSentence(para.text);
      return;
    }

    const closeTrBtn = e.target.closest('[data-para-tr-close]');
    if (closeTrBtn) {
      e.stopPropagation();
      const pIdx = Number(closeTrBtn.dataset.paraTrClose);
      closeParagraphTranslation(pIdx);
      return;
    }

    const wordEl = e.target.closest('.w');
    if (wordEl) {
      const selText = window.getSelection()?.toString().trim() || '';
      if (selText.length > 0 && /\s/.test(selText)) {
        return;
      }

      e.stopPropagation();
      hideSelectionBar();
      closeAaPopover();

      const rawWord = wordEl.dataset.word || wordEl.textContent || '';
      const pIdx = Number(wordEl.dataset.p);
      const para = getCurrentChapter()?.paragraphs?.[pIdx];
      const sentence = extractSentenceForWord(wordEl, para?.text || '');

      openWordPopover(wordEl, rawWord, sentence, currentBook);
    }
  };

  stage.onmouseup = () => {
    scheduleSelectionCheck();
  };

  stage.ontouchend = () => {
    scheduleSelectionCheck(180);
  };
}

async function toggleParagraphTranslation(pIdx, btnEl) {
  closeWordPopover();
  const chapter = getCurrentChapter();
  const para = chapter?.paragraphs?.[pIdx];
  if (!para?.text) return;

  const key = `${chapterIndex}:${pIdx}`;
  const slot = document.querySelector(`[data-para-tr-slot="${pIdx}"]`);
  const existing = paraTranslations.get(key);

  if (existing && existing.open) {
    existing.open = false;
    btnEl.classList.remove('is-active');
    if (slot) slot.innerHTML = '';
    if (readingMode === 'paginated') recalculatePagination({ preserveRatio: true });
    return;
  }

  if (existing && existing.text) {
    existing.open = true;
    btnEl.classList.add('is-active');
    if (slot) slot.innerHTML = renderParaTranslationHTML(existing.text, pIdx);
    if (readingMode === 'paginated') recalculatePagination({ preserveRatio: true });
    return;
  }

  btnEl.classList.add('is-loading', 'is-active');
  if (slot) {
    slot.innerHTML = `
      <div class="para-translation">
        <div class="shimmer" style="height: 18px; width: 75%;"></div>
      </div>
    `;
  }

  try {
    const res = await translateText(para.text, 'en', 'ru');
    const translated = res?.translation || 'Не удалось получить перевод';
    paraTranslations.set(key, { text: translated, open: true });
    if (slot) slot.innerHTML = renderParaTranslationHTML(translated, pIdx);
  } catch (err) {
    console.error('[Folio] Paragraph translation failed:', err);
    btnEl.classList.remove('is-active');
    if (slot) slot.innerHTML = '';
    showToast('Не удалось перевести абзац', 'error');
  } finally {
    btnEl.classList.remove('is-loading');
    if (readingMode === 'paginated') recalculatePagination({ preserveRatio: true });
  }
}

function closeParagraphTranslation(pIdx) {
  const key = `${chapterIndex}:${pIdx}`;
  const state = paraTranslations.get(key);
  if (state) state.open = false;

  const slot = document.querySelector(`[data-para-tr-slot="${pIdx}"]`);
  if (slot) slot.innerHTML = '';

  const btn = document.querySelector(`[data-para-tr="${pIdx}"]`);
  btn?.classList.remove('is-active');

  if (readingMode === 'paginated') recalculatePagination({ preserveRatio: true });
}

/* =========================================================================
 * Multi-Word Phrase Selection Bar (`#selection-bar`)
 * ========================================================================= */

function scheduleSelectionCheck(delay = 40) {
  if (selectionTimer) window.clearTimeout(selectionTimer);
  selectionTimer = window.setTimeout(checkTextSelection, delay);
}

function checkTextSelection() {
  if (!active) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

  const readerBody = document.getElementById('reader-body');
  if (!readerBody) return;

  const range = sel.getRangeAt(0);
  const ancestor = range.commonAncestorContainer;
  const ancestorEl = ancestor.nodeType === Node.ELEMENT_NODE ? ancestor : ancestor.parentElement;

  if (!ancestorEl || !readerBody.contains(ancestorEl)) return;
  if (ancestorEl.closest('.para-translation')) return;

  const text = sel.toString().replace(/\s+/g, ' ').trim();
  const words = text.match(/[A-Za-zÀ-ÖØ-öø-ÿ]+/g) || [];
  if (words.length < 2 || text.length > 260) {
    hideSelectionBar();
    return;
  }

  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;

  closeWordPopover();
  showSelectionBar(text, rect);
}

function showSelectionBar(text, anchorRect) {
  const bar = document.getElementById('selection-bar');
  if (!bar) return;

  activeSelectionText = text;
  bar.innerHTML = `
    <div class="selection-bar__actions">
      <button type="button" class="selection-bar__btn selection-bar__btn--primary" data-sel-action="translate">
        Перевести фразу
      </button>
      <button type="button" class="selection-bar__btn" data-sel-action="speak">
        ${iconSpeakerOn(15)}
        <span>Озвучить</span>
      </button>
      <button type="button" class="selection-bar__btn" data-sel-action="close" aria-label="Закрыть">✕</button>
    </div>
    <div id="selection-bar-result-slot"></div>
  `;

  bar.hidden = false;
  positionSelectionBar(bar, anchorRect);

  bar.onclick = async (e) => {
    e.stopPropagation();
    const btn = e.target.closest('[data-sel-action]');
    if (!btn) return;

    const action = btn.dataset.selAction;
    if (action === 'close') {
      hideSelectionBar();
      window.getSelection()?.removeAllRanges();
      return;
    }

    if (action === 'speak') {
      speakSentence(activeSelectionText);
      return;
    }

    if (action === 'translate') {
      const slot = bar.querySelector('#selection-bar-result-slot');
      if (!slot) return;
      btn.disabled = true;
      slot.innerHTML = `
        <div class="selection-bar__result">
          <div class="shimmer" style="height: 16px; width: 85%;"></div>
        </div>
      `;
      positionSelectionBar(bar, anchorRect);

      try {
        const res = await translateText(activeSelectionText, 'en', 'ru');
        const tr = res?.translation || 'Перевод недоступен';
        slot.innerHTML = `
          <div class="selection-bar__result">
            <div class="selection-bar__source">${escapeHtml(activeSelectionText)}</div>
            <div style="font-weight: 600;">${escapeHtml(tr)}</div>
            <div style="margin-top: 8px; display: flex; gap: 6px;">
              <button type="button" class="btn btn--soft btn--sm" data-sel-action="save-phrase" data-tr="${escapeAttr(tr)}">
                ★ Сохранить фразу
              </button>
            </div>
          </div>
        `;
        positionSelectionBar(bar, anchorRect);
      } catch {
        slot.innerHTML = `<div class="selection-bar__result">Не удалось перевести фразу</div>`;
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'save-phrase') {
      const tr = btn.dataset.tr || '';
      try {
        await saveVocabItem({
          word: activeSelectionText,
          lemma: activeSelectionText.toLowerCase(),
          translation: tr,
          partOfSpeech: 'phrase',
          formNote: 'фраза из книги',
          contextSentence: activeSelectionText,
          contextTranslation: tr,
          bookId: currentBook?.id || null,
          bookTitle: currentBook?.title || '',
        });
        btn.textContent = '✓ Сохранено в словарь';
        btn.disabled = true;
        showToast('Фраза сохранена в словарь', 'success');
      } catch {
        showToast('Не удалось сохранить фразу', 'error');
      }
    }
  };
}

function positionSelectionBar(bar, anchorRect) {
  const margin = 12;
  const gap = 10;
  const dockH = focusMode ? 0 : (window.innerWidth <= 640 ? 58 : 62);
  const vw = window.innerWidth;
  const vh = window.innerHeight - dockH;
  const barRect = bar.getBoundingClientRect();

  let left = anchorRect.left + anchorRect.width / 2 - barRect.width / 2;
  left = Math.max(margin, Math.min(left, vw - barRect.width - margin));

  let top = anchorRect.top - barRect.height - gap;
  if (top < margin) {
    top = anchorRect.bottom + gap;
  }
  top = Math.max(margin, Math.min(top, vh - barRect.height - margin));

  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(top)}px`;
}

export function hideSelectionBar() {
  const bar = document.getElementById('selection-bar');
  if (bar) {
    bar.hidden = true;
    bar.innerHTML = '';
  }
  activeSelectionText = '';
}

/* =========================================================================
 * Physical Hardcover Open-Book Mode & Smooth 60fps GPU Spread Slide Engine
 * ========================================================================= */

function bindPaginatedControls(stage) {
  stage.querySelectorAll('[data-action="prev-page"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      stepPage(-1);
    });
  });

  stage.querySelectorAll('[data-action="next-page"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      stepPage(1);
    });
  });

  const viewport = stage.querySelector('#reader-paginated-viewport');
  if (viewport) {
    viewport.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });

    viewport.addEventListener('touchend', (e) => {
      if (e.changedTouches.length !== 1) return;
      const sel = window.getSelection()?.toString().trim();
      if (sel) return;

      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) stepPage(1);
        else stepPage(-1);
      }
    }, { passive: true });
  }
}

function computeBodyColumnCount(body, innerWidth, colWidth, gap, isTwoCol) {
  const colStride = colWidth + gap;
  const scrollW = body.scrollWidth;
  let computedCols = 1;
  if (scrollW > innerWidth + 4) {
    computedCols = Math.max(1, Math.round((scrollW + gap) / colStride));
    while (computedCols > 1 && (computedCols - 1) * colStride >= scrollW - 4) {
      computedCols -= 1;
    }
  } else if (isTwoCol && scrollW > colWidth + 12) {
    computedCols = 2;
  }
  return computedCols;
}

function getPageNumbersForSpread(pIdx = pageIndex, cols = totalCols, perSpread = columnsPerSpread, pages = totalPages) {
  if (perSpread === 2) {
    const leftNum = pIdx * 2 + 1;
    const rightNum = leftNum + 1 <= cols ? leftNum + 1 : null;
    return {
      left: String(leftNum),
      right: rightNum ? String(rightNum) : '',
    };
  }
  return {
    left: `${pIdx + 1} / ${Math.max(1, pages)}`,
    right: '',
  };
}

function updateBookStacks() {
  const hardcover = document.getElementById('book-hardcover');
  if (!hardcover || !currentBook) return;

  const chapters = currentBook.chapters || [];
  const totalChapters = Math.max(1, chapters.length);
  const atVeryStart = chapterIndex === 0 && pageIndex === 0;
  const atVeryEnd = chapterIndex >= totalChapters - 1 && pageIndex >= totalPages - 1;
  const TOTAL_STACK = 18;

  let leftW = 0;
  let rightW = 0;

  if (atVeryStart && atVeryEnd) {
    leftW = 0;
    rightW = 0;
  } else if (atVeryStart) {
    leftW = 0;
    rightW = TOTAL_STACK;
  } else if (atVeryEnd) {
    leftW = TOTAL_STACK;
    rightW = 0;
  } else if (chapterIndex === 0 && pageIndex === 1) {
    leftW = 2;
    rightW = TOTAL_STACK - 2;
  } else if (chapterIndex >= totalChapters - 1 && pageIndex === totalPages - 2) {
    leftW = TOTAL_STACK - 2;
    rightW = 2;
  } else {
    const meta = chapterWordOffsets[chapterIndex] || { start: 0, words: 1 };
    const frac = totalPages > 1 ? pageIndex / (totalPages - 1) : 0;
    const p = Math.max(0, Math.min(1, (meta.start + meta.words * frac) / Math.max(1, totalBookWords)));
    leftW = Math.round(Math.max(2, Math.min(TOTAL_STACK - 2, p * TOTAL_STACK)));
    rightW = Math.max(2, TOTAL_STACK - leftW);
  }

  hardcover.style.setProperty('--stack-left-w', `${leftW}px`);
  hardcover.style.setProperty('--stack-right-w', `${rightW}px`);
}

function recalculatePagination(options = {}) {
  const viewport = document.getElementById('reader-paginated-viewport');
  const mask = document.getElementById('reader-spread-mask');
  const body = document.getElementById('reader-body');
  if (!viewport || !body) return;

  const isTwoCol = window.innerWidth >= 860;
  columnsPerSpread = isTwoCol ? 2 : 1;
  viewport.classList.toggle('is-two-col', isTwoCol);

  // Sync stacks before measuring so viewport width reflects constant book thickness
  updateBookStacks();

  lastVpSize = { w: viewport.clientWidth, h: viewport.clientHeight };

  let innerWidth;
  let innerHeight;
  if (mask && mask.clientWidth > 0) {
    innerWidth = Math.floor(mask.clientWidth);
    innerHeight = Math.floor(mask.clientHeight);
  } else {
    const cs = window.getComputedStyle(viewport);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    innerWidth = Math.floor(viewport.clientWidth - padX);
    innerHeight = Math.floor(viewport.clientHeight - padY);
  }
  if (innerWidth <= 0) return;

  const gap = isTwoCol ? 72 : (window.innerWidth <= 640 ? 24 : 48);
  const colWidth = isTwoCol ? (innerWidth - gap) / 2 : innerWidth;
  spreadStride = innerWidth + gap;

  const prevRatio = totalPages > 1 ? pageIndex / (totalPages - 1) : 0;

  body.classList.add('is-no-transition');
  body.style.width = `${innerWidth}px`;
  if (innerHeight > 0) {
    body.style.height = `${innerHeight}px`;
  }
  body.style.setProperty('--page-col-width', `${colWidth}px`);
  body.style.setProperty('--page-gap', `${gap}px`);
  viewport.scrollLeft = 0;
  if (mask) mask.scrollLeft = 0;

  body.style.transform = 'translateX(0px)';

  totalCols = computeBodyColumnCount(body, innerWidth, colWidth, gap, isTwoCol);
  totalPages = Math.max(1, Math.ceil(totalCols / columnsPerSpread));

  if (Number.isFinite(options.targetParagraphIndex)) {
    const paraEl = body.querySelector(`[data-para-index="${options.targetParagraphIndex}"]`);
    if (paraEl) {
      const originLeft = (mask || viewport).getBoundingClientRect().left;
      const elRect = paraEl.getBoundingClientRect();
      const offsetX = elRect.left - originLeft;
      pageIndex = Math.max(0, Math.min(totalPages - 1, Math.floor((offsetX + 4) / spreadStride)));
    }
  } else if (options.preserveRatio) {
    pageIndex = Math.round(prevRatio * (totalPages - 1));
  } else if (options.targetPage !== undefined) {
    pageIndex = options.targetPage === Infinity ? totalPages - 1 : options.targetPage;
  }

  pageIndex = Math.max(0, Math.min(pageIndex, totalPages - 1));
  body.style.transform = `translateX(${-pageIndex * spreadStride}px)`;

  void body.offsetHeight;
  window.requestAnimationFrame(() => {
    body.classList.remove('is-no-transition');
  });

  updatePaginatedUI();
  updateProgressUI();
}

function stepPage(delta) {
  if (!active || readingMode !== 'paginated' || !currentBook) return;
  closeWordPopover();
  hideSelectionBar();

  const chapters = currentBook.chapters || [];
  const nextPage = pageIndex + delta;

  if (nextPage >= 0 && nextPage < totalPages) {
    pageIndex = nextPage;
    const body = document.getElementById('reader-body');
    body?.classList.remove('is-no-transition');
    applyPageTransform();
    updatePaginatedUI();
    updateProgressUI();
    scheduleProgressSave();
    return;
  }

  if (delta > 0 && chapterIndex < chapters.length - 1) {
    chapterIndex += 1;
    renderCurrentChapter({ targetPageIndex: 0, immediateLayout: true });
    saveProgressNow();
  } else if (delta < 0 && chapterIndex > 0) {
    chapterIndex -= 1;
    renderCurrentChapter({ targetPageIndex: Infinity, immediateLayout: true });
    saveProgressNow();
  }
}

function applyPageTransform() {
  const viewport = document.getElementById('reader-paginated-viewport');
  const body = document.getElementById('reader-body');
  if (!viewport || !body) return;

  viewport.scrollLeft = 0;
  body.style.transform = `translateX(${-pageIndex * spreadStride}px)`;
}

function updatePaginatedUI() {
  const numsEl = document.getElementById('book-page-numbers');
  if (numsEl) {
    const nums = getPageNumbersForSpread(pageIndex, totalCols, columnsPerSpread, totalPages);
    if (columnsPerSpread === 2) {
      numsEl.innerHTML = `<span class="book-page-num">${nums.left}</span><span class="book-page-num">${nums.right}</span>`;
    } else {
      numsEl.innerHTML = `<span class="book-page-num">${nums.left}</span>`;
    }
  }

  const chapters = currentBook?.chapters || [];
  const atVeryStart = chapterIndex === 0 && pageIndex === 0;
  const atVeryEnd = chapterIndex >= chapters.length - 1 && pageIndex >= totalPages - 1;

  document.querySelectorAll('.book-edge-zone--prev').forEach((el) => {
    el.disabled = atVeryStart;
  });
  document.querySelectorAll('.book-edge-zone--next').forEach((el) => {
    el.disabled = atVeryEnd;
  });

  updateBookStacks();
}

/* =========================================================================
 * TOC & Bookmarks Drawer (`#toc-drawer`)
 * ========================================================================= */

function openTocDrawer(initialTab = 'toc') {
  tocTab = initialTab;
  tocOpen = true;
  closeWordPopover();
  hideSelectionBar();

  const drawer = document.getElementById('toc-drawer');
  const backdrop = document.getElementById('toc-drawer-backdrop');
  if (!drawer || !backdrop) return;

  renderTocDrawerContent(drawer);
  backdrop.hidden = false;
  drawer.hidden = false;
  backdrop.onclick = closeTocDrawer;
}

function closeTocDrawer() {
  tocOpen = false;
  const drawer = document.getElementById('toc-drawer');
  const backdrop = document.getElementById('toc-drawer-backdrop');
  if (drawer) drawer.hidden = true;
  if (backdrop) backdrop.hidden = true;
}

function renderTocDrawerContent(drawer) {
  if (!currentBook) return;
  const chapters = currentBook.chapters || [];
  const bookmarks = Array.isArray(currentBook.bookmarks) ? currentBook.bookmarks : [];

  drawer.innerHTML = `
    <div class="toc-drawer__header">
      <h2 class="toc-drawer__title">${escapeHtml(currentBook.title)}</h2>
      <button type="button" class="icon-btn" id="btn-close-toc" aria-label="Закрыть оглавление">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>

    <div class="drawer-tabs" role="tablist">
      <button type="button" class="drawer-tab ${tocTab === 'toc' ? 'is-active' : ''}" data-toc-tab="toc" role="tab">
        Оглавление (${chapters.length})
      </button>
      <button type="button" class="drawer-tab ${tocTab === 'bookmarks' ? 'is-active' : ''}" data-toc-tab="bookmarks" role="tab">
        Закладки (${bookmarks.length})
      </button>
    </div>

    <div class="toc-drawer__body">
      ${tocTab === 'toc' ? renderTocListHTML(chapters) : renderBookmarkListHTML(bookmarks)}
    </div>
  `;

  drawer.querySelector('#btn-close-toc')?.addEventListener('click', closeTocDrawer);

  drawer.querySelectorAll('[data-toc-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      tocTab = tabBtn.dataset.tocTab;
      renderTocDrawerContent(drawer);
    });
  });

  drawer.querySelectorAll('[data-jump-chapter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.jumpChapter);
      if (Number.isFinite(idx)) {
        chapterIndex = idx;
        renderCurrentChapter({ restoreScrollRatio: 0, targetPageIndex: 0 });
        saveProgressNow();
        closeTocDrawer();
      }
    });
  });

  drawer.querySelectorAll('[data-jump-bookmark]').forEach((itemEl) => {
    itemEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-remove-bookmark]')) return;
      const bmId = itemEl.dataset.jumpBookmark;
      const bm = bookmarks.find((b) => b.id === bmId);
      if (!bm) return;
      chapterIndex = bm.chapterIndex || 0;
      renderCurrentChapter({
        targetParagraphIndex: bm.paragraphIndex || 0,
        targetPageIndex: bm.pageIndex || 0,
      });
      saveProgressNow();
      closeTocDrawer();
    });
  });

  drawer.querySelectorAll('[data-remove-bookmark]').forEach((delBtn) => {
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const bmId = delBtn.dataset.removeBookmark;
      if (!bmId || !currentBook) return;
      const updated = await removeBookmark(currentBook.id, bmId);
      currentBook.bookmarks = updated;
      updateBookmarkButtonUI();
      renderTocDrawerContent(drawer);
      showToast('Закладка удалена', 'info');
    });
  });
}

function renderTocListHTML(chapters) {
  return `
    <ul class="toc-list">
      ${chapters
        .map(
          (ch, idx) => `
          <li>
            <button type="button" class="toc-item ${idx === chapterIndex ? 'is-active' : ''}" data-jump-chapter="${idx}">
              <span class="toc-item__index">${idx + 1}.</span>
              <span class="toc-item__title">${escapeHtml(ch.title || `Глава ${idx + 1}`)}</span>
            </button>
          </li>
        `
        )
        .join('')}
    </ul>
  `;
}

function renderBookmarkListHTML(bookmarks) {
  if (!bookmarks.length) {
    return `
      <div class="empty-state" style="padding: 36px 16px;">
        <h3 class="empty-state__title" style="font-size: 16px;">Закладок пока нет</h3>
        <p class="empty-state__text" style="font-size: 13px;">Нажмите на значок закладки в нижней панели, чтобы отметить текущее место.</p>
      </div>
    `;
  }

  return `
    <ul class="bookmark-list">
      ${bookmarks
        .map(
          (bm) => `
          <li class="bookmark-item" data-jump-bookmark="${escapeAttr(bm.id)}">
            <div class="bookmark-item__content">
              <div class="bookmark-item__chapter">${escapeHtml(bm.chapterTitle || `Глава ${(bm.chapterIndex || 0) + 1}`)}</div>
              ${bm.excerpt ? `<div class="bookmark-item__snippet">${escapeHtml(bm.excerpt)}</div>` : ''}
              <div class="bookmark-item__date">${formatShortDate(bm.createdAt)}</div>
            </div>
            <button type="button" class="icon-btn icon-btn--sm" data-remove-bookmark="${escapeAttr(bm.id)}" title="Удалить закладку" aria-label="Удалить закладку">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </li>
        `
        )
        .join('')}
    </ul>
  `;
}

/* =========================================================================
 * Bookmarks & Progress Tracking
 * ========================================================================= */

function findVisibleParagraphIndex() {
  const wraps = document.querySelectorAll('#reader-body .reader-para-wrap');
  if (!wraps.length) return 0;

  if (readingMode === 'paginated') {
    const mask = document.getElementById('reader-spread-mask') || document.getElementById('reader-paginated-viewport');
    const maskRect = mask ? mask.getBoundingClientRect() : { left: 0, right: window.innerWidth, top: 0 };
    for (const el of wraps) {
      const rect = el.getBoundingClientRect();
      if (
        rect.right > maskRect.left + 8 &&
        rect.left < maskRect.right - 8 &&
        rect.bottom > maskRect.top
      ) {
        return Number(el.dataset.paraIndex) || 0;
      }
    }
    return 0;
  }

  for (const el of wraps) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom > 48 || rect.top >= 12) {
      return Number(el.dataset.paraIndex) || 0;
    }
  }
  return 0;
}

function hasBookmarkInCurrentChapter() {
  const list = currentBook?.bookmarks || [];
  return list.some((bm) => bm.chapterIndex === chapterIndex);
}

async function toggleCurrentBookmark() {
  if (!currentBook) return;
  const list = currentBook.bookmarks || [];
  const pIdx = findVisibleParagraphIndex();

  const existing =
    list.find((bm) => bm.chapterIndex === chapterIndex && bm.paragraphIndex === pIdx) ||
    list.find((bm) => bm.chapterIndex === chapterIndex);

  if (existing) {
    currentBook.bookmarks = await removeBookmark(currentBook.id, existing.id);
    showToast('Закладка удалена', 'info');
  } else {
    const ch = getCurrentChapter();
    const paraText = ch?.paragraphs?.[pIdx]?.text || ch?.paragraphs?.[0]?.text || '';
    const entry = await addBookmark(currentBook.id, {
      chapterIndex,
      paragraphIndex: pIdx,
      pageIndex,
      chapterTitle: ch?.title || `Глава ${chapterIndex + 1}`,
      excerpt: paraText.slice(0, 140),
    });
    if (entry) {
      if (!Array.isArray(currentBook.bookmarks)) currentBook.bookmarks = [];
      if (!currentBook.bookmarks.some((b) => b.id === entry.id)) {
        currentBook.bookmarks.push(entry);
      }
      showToast('Закладка добавлена', 'success');
    }
  }

  updateBookmarkButtonUI();
  if (tocOpen) {
    const drawer = document.getElementById('toc-drawer');
    if (drawer) renderTocDrawerContent(drawer);
  }
}

function updateBookmarkButtonUI() {
  const bookmarked = hasBookmarkInCurrentChapter();
  const btn = document.getElementById('btn-reader-bookmark');
  if (btn) {
    btn.classList.toggle('is-bookmarked', bookmarked);
    btn.title = bookmarked ? 'Удалить закладку' : 'Добавить закладку';
    const svg = btn.querySelector('svg');
    if (svg) svg.setAttribute('fill', bookmarked ? 'currentColor' : 'none');
  }
  const ribbon = document.getElementById('bookmate-ribbon');
  if (ribbon) {
    ribbon.classList.toggle('is-bookmarked', bookmarked);
    ribbon.title = bookmarked ? 'Убрать закладку' : 'Поставить закладку';
  }
}

function computeChapterWordOffsets(book) {
  const chapters = book?.chapters || [];
  chapterWordOffsets = [];
  let acc = 0;
  for (const ch of chapters) {
    let words = 0;
    for (const p of ch.paragraphs || []) {
      const t = String(p?.text || '').trim();
      if (t) words += t.split(/\s+/).length;
    }
    chapterWordOffsets.push({ start: acc, words: Math.max(1, words) });
    acc += Math.max(1, words);
  }
  totalBookWords = Math.max(1, acc);
}

function getCurrentChapterFraction() {
  if (readingMode === 'paginated') {
    if (totalPages <= 1) return 1;
    return pageIndex / (totalPages - 1);
  }
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  if (maxScroll <= 10) return 1;
  return Math.max(0, Math.min(1, window.scrollY / maxScroll));
}

function computeOverallPercent() {
  const meta = chapterWordOffsets[chapterIndex];
  if (!meta) return 0;
  const frac = getCurrentChapterFraction();
  const readWords = meta.start + meta.words * frac;
  return Math.max(0, Math.min(100, Math.round((readWords / totalBookWords) * 100)));
}

function formatProgressPillHTML(percent) {
  const meta = chapterWordOffsets[chapterIndex];
  const frac = getCurrentChapterFraction();
  const remWords = meta ? Math.max(0, Math.round(meta.words * (1 - frac))) : 0;
  const mins = Math.max(1, Math.ceil(remWords / 200));
  const timeText = remWords < 25 ? '< 1 мин' : `${mins} мин`;
  return `<span class="reader-percent-val">${percent}%</span><span class="reader-time-est"><span class="reader-percent-dot">·</span><span class="reader-time-val">${timeText}</span></span>`;
}

function updateProgressUI() {
  const percent = computeOverallPercent();
  const fill = document.getElementById('reader-progress-fill');
  if (fill) fill.style.width = `${percent}%`;
  const focusFill = document.querySelector('#focus-progress-line .focus-progress-line__fill');
  if (focusFill) focusFill.style.width = `${percent}%`;
  const pill = document.getElementById('reader-percent-pill');
  if (pill) pill.innerHTML = formatProgressPillHTML(percent);
}

function scheduleProgressSave() {
  if (scrollSaveTimer) window.clearTimeout(scrollSaveTimer);
  scrollSaveTimer = window.setTimeout(saveProgressNow, 450);
}

function saveProgressNow() {
  if (!active || !currentBook) return;
  const scrollRatio = readingMode === 'scroll' ? getCurrentChapterFraction() : 0;
  const percent = computeOverallPercent();
  const paragraphIndex = findVisibleParagraphIndex();

  const progress = {
    chapterIndex,
    paragraphIndex,
    pageIndex,
    scrollRatio,
    percent,
    progressUpdatedAt: Date.now(),
  };
  currentBook.progress = progress;
  updateBookProgress(currentBook.id, progress).catch(() => {});
}

/* =========================================================================
 * Global Listeners
 * ========================================================================= */

function handleWindowScroll() {
  if (!active || readingMode !== 'scroll') return;
  updateProgressUI();
  scheduleProgressSave();
}

function handleSettingsChanged(e) {
  if (!active) return;
  const settings = e.detail || getSettings();

  const shell = document.getElementById('reader-shell');
  shell?.classList.toggle('reader-show-saved', Boolean(settings.highlightSavedWords));

  const speakBtn = document.getElementById('btn-reader-audio');
  if (speakBtn) {
    speakBtn.classList.toggle('is-muted', !settings.autoSpeak);
    speakBtn.innerHTML = settings.autoSpeak ? iconSpeakerOn() : iconSpeakerOff();
  }
  if (volumePopoverOpen) {
    syncVolumePopoverStatus(settings.autoSpeak);
  }

  const desiredMode = settings.readingMode === 'paginated' ? 'paginated' : 'scroll';
  const prevLayout = lastLayoutSettings || {};
  const layoutMetricsChanged =
    prevLayout.fontSize !== settings.fontSize ||
    prevLayout.lineHeight !== settings.lineHeight ||
    prevLayout.fontFamily !== settings.fontFamily ||
    prevLayout.contentWidth !== settings.contentWidth ||
    prevLayout.textAlign !== (settings.textAlign || 'left');
  const visualSurfaceChanged =
    prevLayout.theme !== (settings.theme || 'paper') ||
    prevLayout.paperTexture !== (settings.paperTexture || 'parchment');

  lastLayoutSettings = {
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    fontFamily: settings.fontFamily,
    contentWidth: settings.contentWidth,
    textAlign: settings.textAlign || 'left',
    paperTexture: settings.paperTexture || 'parchment',
    theme: settings.theme || 'paper',
    readingMode: desiredMode,
  };

  if (desiredMode !== readingMode) {
    const pIdx = findVisibleParagraphIndex();
    readingMode = desiredMode;

    const modeBtn = document.getElementById('btn-reader-mode');
    if (modeBtn) {
      modeBtn.classList.toggle('is-active', readingMode === 'paginated');
      modeBtn.title =
        readingMode === 'paginated'
          ? 'Переключить на ленту (скролл)'
          : 'Переключить на книжные страницы';
      const lbl = modeBtn.querySelector('.reader-tool-btn__label');
      if (lbl) lbl.textContent = readingMode === 'paginated' ? 'Книга' : 'Лента';
    }

    renderCurrentChapter({ targetParagraphIndex: pIdx });
    saveProgressNow();
    return;
  }

  // Only recalculate pagination when layout/typography actually changed (skip on theme/texture/audio toggles!)
  if (readingMode === 'paginated' && layoutMetricsChanged) {
    window.requestAnimationFrame(() => recalculatePagination({ preserveRatio: true }));
  }
}

async function handleVocabChanged() {
  if (!active) return;
  const hadPhrasesInDom = Boolean(document.querySelector('#reader-body .saved-phrase'));
  savedWordSet = await getSavedWordSet();
  savedPhrases = extractSavedPhrases(savedWordSet);

  const spans = document.querySelectorAll('#reader-body .w');
  spans.forEach((span) => {
    const w = span.dataset.word || span.textContent || '';
    span.classList.toggle('w--saved', isWordSaved(w, savedWordSet));
  });

  if (!hadPhrasesInDom && savedPhrases.length === 0) {
    return;
  }

  const chapter = getCurrentChapter();
  const paragraphs = Array.isArray(chapter?.paragraphs) ? chapter.paragraphs : [];
  const wraps = document.querySelectorAll('#reader-body .reader-para-wrap[data-para-index]');

  wraps.forEach((wrap) => {
    const pIdx = Number(wrap.dataset.paraIndex);
    const rawText = String(paragraphs[pIdx]?.text || '').trim();
    if (!rawText) return;
    const paraEl = wrap.querySelector('.reader-para, .reader-quote, .reader-heading');
    if (!paraEl) return;

    const hadParaPhrase = Boolean(paraEl.querySelector('.saved-phrase'));
    const nextHTML = tokenizeParagraphToHTML(rawText, pIdx, savedWordSet, savedPhrases);
    const willHaveParaPhrase = nextHTML.includes('class="saved-phrase"');
    if (!hadParaPhrase && !willHaveParaPhrase) return;
    if (paraEl.innerHTML === nextHTML) return;

    let activeWordIndex = -1;
    const activeWordEl = paraEl.querySelector('.w--active');
    if (activeWordEl) {
      const allParaWords = Array.from(paraEl.querySelectorAll('.w'));
      activeWordIndex = allParaWords.indexOf(activeWordEl);
    }

    paraEl.innerHTML = nextHTML;

    if (activeWordIndex >= 0) {
      const restored = paraEl.querySelectorAll('.w')[activeWordIndex];
      restored?.classList.add('w--active');
    }
  });
}

function handleKeyDown(e) {
  if (!active) return;

  if (e.key === 'Escape') {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return;
    }

    // 1) Inspect overlay open states in capture phase BEFORE bubble listeners close them
    const settingsEl = document.getElementById('settings-modal');
    const wordPopEl = document.getElementById('word-popover');
    const selBarEl = document.getElementById('selection-bar');
    const confirmEl = document.getElementById('confirm-modal');
    const bookEditEl = document.getElementById('book-edit-modal');
    const ctxMenuEl = document.getElementById('folio-context-menu');

    if (
      (settingsEl && !settingsEl.hidden) ||
      (wordPopEl && !wordPopEl.hidden) ||
      (confirmEl && !confirmEl.hidden) ||
      (bookEditEl && !bookEditEl.hidden) ||
      (ctxMenuEl && !ctxMenuEl.hidden)
    ) {
      // Let active modal / popover / context menu handle Escape without exiting book
      return;
    }
    if (aaPopoverOpen) {
      e.preventDefault();
      closeAaPopover();
      return;
    }
    if (volumePopoverOpen) {
      e.preventDefault();
      closeVolumePopover();
      return;
    }
    if (tocOpen) {
      e.preventDefault();
      closeTocDrawer();
      return;
    }
    if (selBarEl && !selBarEl.hidden) {
      e.preventDefault();
      hideSelectionBar();
      window.getSelection()?.removeAllRanges();
      return;
    }

    // 2) Exit Focus / Zen mode first (restore reading dock)
    if (focusMode || document.body.classList.contains('is-focus')) {
      e.preventDefault();
      setFocusMode(false);
      return;
    }

    // 3) Clean reading state with no overlay open -> exit book back to Library
    e.preventDefault();
    saveProgressNow();
    flushCloudPush().catch(() => {});
    callbacks.onBackToLibrary();
    return;
  }

  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (tocOpen) return;
  if (!document.getElementById('settings-modal')?.hidden) return;
  const wordPop = document.getElementById('word-popover');
  if (wordPop && !wordPop.hidden && wordPop.classList.contains('word-popover--expanded')) return;

  if (e.key === 'z' || e.key === 'Z' || e.key === 'я' || e.key === 'Я') {
    e.preventDefault();
    setFocusMode(!focusMode);
    return;
  }

  if (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А') {
    e.preventDefault();
    toggleFullscreen();
    return;
  }

  if (readingMode === 'paginated') {
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      stepPage(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      stepPage(-1);
    }
  }
}

function handleDocumentMouseDown(e) {
  if (!active) return;

  const bar = document.getElementById('selection-bar');
  if (bar && !bar.hidden && !bar.contains(e.target)) {
    hideSelectionBar();
  }

  if (aaPopoverOpen) {
    const pop = document.getElementById('reader-aa-popover');
    const aaBtn = document.getElementById('btn-reader-aa');
    if (pop && !pop.contains(e.target) && (!aaBtn || !aaBtn.contains(e.target))) {
      closeAaPopover();
    }
  }

  if (volumePopoverOpen) {
    const vpop = document.getElementById('reader-volume-popover');
    const audioBtn = document.getElementById('btn-reader-audio');
    if (vpop && !vpop.contains(e.target) && (!audioBtn || !audioBtn.contains(e.target))) {
      closeVolumePopover();
    }
  }
}

function handleWindowResize() {
  if (!active) return;
  if (readingMode === 'paginated') {
    recalculatePagination({ preserveRatio: true });
  }
}

function handleSelectionChange() {
  if (!active) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return;
  scheduleSelectionCheck(220);
}

function handleCloudProgressUpdated(e) {
  if (!active || !currentBook) return;
  const d = e.detail || {};
  const matchesBook =
    (d.bookId && d.bookId === currentBook.id) ||
    (d.syncKey && currentBook.syncKey && d.syncKey === currentBook.syncKey);
  if (!matchesBook) return;

  const remoteBook = d.book || {};
  if (Array.isArray(remoteBook.bookmarks)) {
    currentBook.bookmarks = remoteBook.bookmarks;
    updateBookmarkButtonUI();
    if (tocOpen) {
      const drawer = document.getElementById('toc-drawer');
      if (drawer) renderTocDrawerContent(drawer);
    }
  }

  const remoteProg = remoteBook.progress || d.progress;
  if (!remoteProg) return;

  const maxChapter = Math.max(0, (currentBook.chapters?.length || 1) - 1);
  const nextCh = Math.max(0, Math.min(Number(remoteProg.chapterIndex) || 0, maxChapter));
  const nextPara = Number(remoteProg.paragraphIndex) || 0;
  const nextPage = Number(remoteProg.pageIndex) || 0;
  const nextRatio = Number(remoteProg.scrollRatio) || 0;
  const curPara = findVisibleParagraphIndex();

  currentBook.progress = { ...(currentBook.progress || {}), ...remoteProg };

  if (nextCh !== chapterIndex || Math.abs(nextPara - curPara) >= 1) {
    chapterIndex = nextCh;
    pageIndex = nextPage;
    renderCurrentChapter({
      targetParagraphIndex: nextPara > 0 ? nextPara : undefined,
      restoreScrollRatio: readingMode === 'scroll' ? nextRatio : 0,
      targetPageIndex: readingMode === 'paginated' ? nextPage : 0,
      immediateLayout: true,
    });
    showToast('Продолжено с другого устройства', 'info');
  }
}

function attachGlobalListeners() {
  window.addEventListener('scroll', handleWindowScroll, { passive: true });
  window.addEventListener('resize', handleWindowResize, { passive: true });
  window.addEventListener('folio:settings-changed', handleSettingsChanged);
  window.addEventListener('folio:vocab-changed', handleVocabChanged);
  window.addEventListener('folio:cloud-progress-updated', handleCloudProgressUpdated);
  window.addEventListener('folio:fullscreen-changed', handleNativeFullscreenChanged);
  document.addEventListener('keydown', handleKeyDown, true);
  document.addEventListener('mousedown', handleDocumentMouseDown);
  document.addEventListener('selectionchange', handleSelectionChange);
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
}

function detachGlobalListeners() {
  window.removeEventListener('scroll', handleWindowScroll);
  window.removeEventListener('resize', handleWindowResize);
  window.removeEventListener('folio:settings-changed', handleSettingsChanged);
  window.removeEventListener('folio:vocab-changed', handleVocabChanged);
  window.removeEventListener('folio:cloud-progress-updated', handleCloudProgressUpdated);
  window.removeEventListener('folio:fullscreen-changed', handleNativeFullscreenChanged);
  document.removeEventListener('keydown', handleKeyDown, true);
  document.removeEventListener('mousedown', handleDocumentMouseDown);
  document.removeEventListener('selectionchange', handleSelectionChange);
  document.removeEventListener('fullscreenchange', handleFullscreenChange);
  document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
}

/* =========================================================================
 * Helpers & Icons
 * ========================================================================= */

function getCurrentChapter() {
  return currentBook?.chapters?.[chapterIndex] || null;
}

function iconSpeakerOn(size = 17) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
    </svg>
  `;
}

function iconSpeakerOff(size = 17) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
      <line x1="23" y1="9" x2="17" y2="15"/>
      <line x1="17" y1="9" x2="23" y2="15"/>
    </svg>
  `;
}

function iconFullscreen(isActive) {
  if (isActive) {
    return `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="4 14 10 14 10 20"/>
        <polyline points="20 10 14 10 14 4"/>
        <line x1="14" y1="10" x2="21" y2="3"/>
        <line x1="3" y1="21" x2="10" y2="14"/>
      </svg>
    `;
  }
  return `
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polyline points="15 3 21 3 21 9"/>
      <polyline points="9 21 3 21 3 15"/>
      <line x1="21" y1="3" x2="14" y2="10"/>
      <line x1="3" y1="21" x2="10" y2="14"/>
    </svg>
  `;
}

function formatShortDate(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'short',
    });
  } catch {
    return '';
  }
}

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
