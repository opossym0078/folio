/**
 * Folio — Main Application Controller
 * Bootstraps storage, instant quick-dict & voice preloading, backend auto-detection,
 * PWA auto-update SW, 6 themes + 7 fonts + color-scheme sync, 4-tab navigation,
 * custom Folio-themed context menu, themed confirm dialog, categorized 4-tab Settings,
 * LexiLab sync UI, private #gemini= local onboarding, and shared toasts.
 */

import {
  APP_VERSION,
  BUILD_NUMBER,
  DEFAULT_SETTINGS,
  THEMES,
  FONTS,
  PAPER_TEXTURES,
  getSettings,
  saveSettings,
  detectBackend,
  isBackendOnline,
  getBackendFeatures,
  registerAppServiceWorker,
  applyAppUpdate,
  isNativeAndroid,
  getNativeAppInfo,
  triggerNativeUpdateCheck,
} from './config.js';
import {
  initStorage,
  getAllVocab,
  getDueFlashcards,
  getBook,
  saveBook,
  deleteBook,
} from './storage.js';
import { parseBookFile } from './parsers.js';
import {
  LEXILAB_URL,
  getLexiLabSyncStatus,
  connectLexiLab,
  disconnectLexiLab,
  syncAllToLexiLab,
} from './lexilab-sync.js';
import {
  initCloudSyncLifecycle,
  syncCloudNow,
  getCloudSyncStatus,
  encodeSyncPairingCode,
  exportVocabBackupJson,
  importVocabBackupJson,
} from './cloud-sync.js';
import {
  preloadQuickDict,
  GEMINI_FALLBACK_MODELS,
  testAiConnection,
  translateText,
} from './translate-api.js';
import { preloadVoices, speakWord, speakSentence } from './tts.js';
import {
  renderLibraryView,
  renderUploadView,
  openBookEditModal,
} from './library-view.js';
import {
  openBookInReader,
  closeReaderView,
  getReaderContextActions,
} from './reader-view.js';
import {
  initWordUI,
  closeAllWordOverlays,
  openWordPopover,
  openWordDrawer,
  quickSaveWordFromContext,
} from './word-ui.js';
import {
  renderVocabView,
  renderFlashcardsView,
  cleanupFlashcardsListeners,
} from './vocab-view.js';

let currentView = 'library';
let settingsModalOpen = false;
let activeSettingsTab = 'appearance';
let initialized = false;
let contextMenuOpen = false;
let tipTimer = null;
let tipTarget = null;
let tipVisible = false;
let tipLastHiddenAt = 0;
let incomingBookBusy = false;

/* =========================================================================
 * Native Android Helpers (Safe Insets, Haptics, Back & Incoming Books)
 * ========================================================================= */

function triggerHaptic(kind = 'tap') {
  try {
    window.FolioApp?.haptic?.(kind);
  } catch {
    // Web / non-Android no-op
  }
}

function applyNativeInsets(detail = null) {
  if (!isNativeAndroid()) return;
  try {
    const rawTop = detail && typeof detail.top === 'number'
      ? detail.top
      : Number(window.FolioApp?.insetTop?.() ?? 0);
    const rawBottom = detail && typeof detail.bottom === 'number'
      ? detail.bottom
      : Number(window.FolioApp?.insetBottom?.() ?? 0);
    const top = Number.isFinite(rawTop) && rawTop >= 0 ? Math.round(rawTop) : 0;
    const bottom = Number.isFinite(rawBottom) && rawBottom >= 0 ? Math.round(rawBottom) : 0;
    document.documentElement.style.setProperty('--safe-top', `${top}px`);
    document.documentElement.style.setProperty('--safe-bottom', `${bottom}px`);
  } catch {
    // Non-fatal inset read failure
  }
}

async function handleIncomingAndroidBook(rawDetail) {
  if (!rawDetail || incomingBookBusy) return;
  let info = rawDetail;
  if (typeof rawDetail === 'string') {
    const trimmed = rawDetail.trim();
    if (!trimmed) return;
    try {
      info = JSON.parse(trimmed);
    } catch {
      return;
    }
  }
  if (!info || !info.url) return;

  incomingBookBusy = true;
  const fileName = String(info.name || 'book.epub').trim() || 'book.epub';

  try {
    showToast(`Открываем «${fileName}»...`, 'info');
    const resp = await fetch(info.url, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    try {
      window.FolioApp?.clearIncomingBook?.();
    } catch {
      // Ignore clear errors
    }

    const file = new File([blob], fileName, { type: blob.type || '' });
    const parsedBook = await parseBookFile(file);
    if (!parsedBook || !Array.isArray(parsedBook.chapters) || parsedBook.chapters.length === 0) {
      throw new Error('Не удалось извлечь текст из файла');
    }

    const saved = await saveBook(parsedBook);
    triggerHaptic('success');
    showToast(`Книга «${saved.title}» импортирована`, 'success');
    await openBookById(saved.id);
  } catch (err) {
    console.error('[Folio] Incoming Android book import failed:', err);
    try {
      window.FolioApp?.clearIncomingBook?.();
    } catch {
      // Ignore
    }
    showToast(err?.message || 'Не удалось открыть файл книги', 'error');
  } finally {
    incomingBookBusy = false;
  }
}

function handleNativeBackNavigation() {
  if (contextMenuOpen) {
    closeContextMenu();
    return true;
  }

  const confirmEl = document.getElementById('confirm-modal');
  if (confirmEl && !confirmEl.hidden) {
    confirmEl.querySelector('#btn-confirm-cancel')?.click();
    return true;
  }

  const bookEditEl = document.getElementById('book-edit-modal');
  if (bookEditEl && !bookEditEl.hidden) {
    bookEditEl.querySelector('#btn-book-edit-close')?.click();
    return true;
  }

  if (settingsModalOpen) {
    closeSettingsModal();
    return true;
  }

  const wordPopEl = document.getElementById('word-popover');
  if (wordPopEl && !wordPopEl.hidden) {
    closeAllWordOverlays();
    return true;
  }

  const tocEl = document.getElementById('toc-drawer');
  if (tocEl && !tocEl.hidden) {
    tocEl.querySelector('#btn-close-toc')?.click();
    return true;
  }

  const aaEl = document.getElementById('reader-aa-popover');
  if (aaEl && !aaEl.hidden) {
    aaEl.querySelector('#btn-aa-close')?.click();
    return true;
  }

  const volEl = document.getElementById('reader-volume-popover');
  if (volEl && !volEl.hidden) {
    volEl.hidden = true;
    return true;
  }

  const selBarEl = document.getElementById('selection-bar');
  if (selBarEl && !selBarEl.hidden) {
    selBarEl.querySelector('[data-sel-action="close"]')?.click();
    return true;
  }

  if (currentView === 'reader') {
    if (document.body.classList.contains('is-focus')) {
      getReaderContextActions()?.toggleFocus?.();
      return true;
    }
    if (document.documentElement.classList.contains('is-native-fullscreen')) {
      getReaderContextActions()?.exitFullscreen?.();
      return true;
    }
    const readerActions = getReaderContextActions();
    if (readerActions?.backToLibrary) {
      readerActions.backToLibrary();
    } else {
      navigateTo('library');
    }
    return true;
  }

  if (currentView !== 'library') {
    navigateTo('library');
    return true;
  }

  return false;
}

/* =========================================================================
 * Theme & Font Lookup Helpers
 * ========================================================================= */

function resolveThemeObj(themeId) {
  return THEMES.find((t) => t.id === themeId) || THEMES[0];
}

function resolveFontObj(fontId) {
  const normalized =
    fontId === 'literata' ? 'serif' : fontId === 'georgia' ? 'classic' : fontId;
  return FONTS.find((f) => f.id === normalized) || FONTS[0];
}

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
 * Themed Confirm Dialog (`#confirm-modal`) — replaces native OS confirm()
 * ========================================================================= */

/**
 * Show a Folio-themed confirmation dialog.
 * @returns {Promise<boolean>}
 */
export function showConfirmDialog({
  title = 'Подтвердите действие',
  message = '',
  confirmLabel = 'Удалить',
  cancelLabel = 'Отмена',
  danger = true,
} = {}) {
  const modal = document.getElementById('confirm-modal');
  const backdrop = document.getElementById('confirm-modal-backdrop');
  if (!modal || !backdrop) {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    let settled = false;

    const close = (result) => {
      if (settled) return;
      settled = true;
      modal.hidden = true;
      backdrop.hidden = true;
      modal.innerHTML = '';
      backdrop.onclick = null;
      document.removeEventListener('keydown', onKey, true);
      resolve(Boolean(result));
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        close(false);
      } else if (e.key === 'Enter' && document.activeElement?.id !== 'btn-confirm-cancel') {
        e.preventDefault();
        e.stopImmediatePropagation();
        close(true);
      }
    };

    modal.innerHTML = `
      <div class="dialog-modal__header">
        <h2 class="dialog-modal__title">${escapeHtml(title)}</h2>
        <button type="button" class="icon-btn icon-btn--sm" id="btn-confirm-close" aria-label="Закрыть">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
      <div class="dialog-modal__body">
        <p style="font-size: 14px; line-height: 1.55; color: var(--ink-secondary);">${escapeHtml(message)}</p>
      </div>
      <div class="dialog-modal__footer">
        <button type="button" class="btn btn--secondary btn--sm" id="btn-confirm-cancel">${escapeHtml(cancelLabel)}</button>
        <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'} btn--sm" id="btn-confirm-ok">${escapeHtml(confirmLabel)}</button>
      </div>
    `;

    backdrop.hidden = false;
    modal.hidden = false;

    backdrop.onclick = () => close(false);
    modal.querySelector('#btn-confirm-close')?.addEventListener('click', () => close(false));
    modal.querySelector('#btn-confirm-cancel')?.addEventListener('click', () => close(false));
    modal.querySelector('#btn-confirm-ok')?.addEventListener('click', () => close(true));
    document.addEventListener('keydown', onKey, true);

    modal.querySelector('#btn-confirm-cancel')?.focus();
  });
}

/* =========================================================================
 * Custom Folio-Themed Context Menu (`#folio-context-menu`)
 * ========================================================================= */

export function closeContextMenu() {
  contextMenuOpen = false;
  const menu = document.getElementById('folio-context-menu');
  if (menu) {
    menu.hidden = true;
    menu.innerHTML = '';
  }
}

function initContextMenu() {
  document.addEventListener('contextmenu', (e) => {
    // Allow native menu when holding Shift or right-clicking editable inputs
    if (e.shiftKey) return;
    const target = e.target;
    if (
      target instanceof Element &&
      target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
    ) {
      return;
    }

    const menu = document.getElementById('folio-context-menu');
    if (!menu) return;

    e.preventDefault();
    const spec = buildContextMenuSpec(target);
    if (!spec || !spec.items || spec.items.length === 0) {
      closeContextMenu();
      return;
    }

    renderContextMenu(menu, spec, e.clientX, e.clientY);
  });

  document.addEventListener('mousedown', (e) => {
    if (!contextMenuOpen) return;
    const menu = document.getElementById('folio-context-menu');
    if (menu && !menu.contains(e.target)) {
      closeContextMenu();
    }
  });

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && contextMenuOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeContextMenu();
      }
    },
    true
  );

  window.addEventListener('scroll', () => {
    if (contextMenuOpen) closeContextMenu();
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (contextMenuOpen) closeContextMenu();
  }, { passive: true });
}

function buildContextMenuSpec(target) {
  const el = target instanceof Element ? target : null;
  const readerActions = getReaderContextActions();

  // 1. Right-clicked on a word token `.w` inside Reader
  const wordEl = el?.closest('#view-reader .w');
  if (wordEl && currentView === 'reader') {
    const rawWord = (wordEl.dataset.word || wordEl.textContent || '').trim();
    const sentence = readerActions?.extractSentenceForWordEl
      ? readerActions.extractSentenceForWordEl(wordEl)
      : '';
    const book = readerActions?.getCurrentBook ? readerActions.getCurrentBook() : null;

    return {
      header: rawWord,
      items: [
        {
          label: `Озвучить «${truncateText(rawWord, 18)}»`,
          icon: ctxIconSpeaker(),
          action: () => speakWord(rawWord),
        },
        {
          label: 'Подробный перевод',
          icon: ctxIconBook(),
          action: () => {
            openWordDrawer(rawWord, {
              sentence,
              bookId: book?.id || null,
              bookTitle: book?.title || '',
            });
          },
        },
        ...(sentence
          ? [
              {
                label: 'Перевести предложение',
                icon: ctxIconTranslate(),
                action: () => {
                  openWordPopover(wordEl, rawWord, sentence, book);
                  const pop = document.getElementById('word-popover');
                  pop?.querySelector('[data-pop-action="translate-sentence"]')?.click();
                },
              },
            ]
          : []),
        {
          label: 'В словарь',
          icon: ctxIconStar(),
          action: () => quickSaveWordFromContext(rawWord, sentence, book),
        },
        { sep: true },
        {
          label: 'Копировать слово',
          icon: ctxIconCopy(),
          action: () => copyTextToClipboard(rawWord, 'Слово скопировано'),
        },
      ],
    };
  }

  // 2. Non-empty text selection anywhere
  const selText = window.getSelection()?.toString().replace(/\s+/g, ' ').trim() || '';
  if (selText.length > 0) {
    return {
      header: truncateText(selText, 28),
      items: [
        {
          label: 'Перевести выделенное',
          icon: ctxIconTranslate(),
          action: async () => {
            try {
              const res = await translateText(selText.slice(0, 400), 'en', 'ru');
              showToast(res?.translation || 'Перевод недоступен', 'info');
            } catch {
              showToast('Не удалось перевести текст', 'error');
            }
          },
        },
        {
          label: 'Озвучить выделенное',
          icon: ctxIconSpeaker(),
          action: () => speakSentence(selText.slice(0, 600)),
        },
        { sep: true },
        {
          label: 'Копировать',
          icon: ctxIconCopy(),
          action: () => copyTextToClipboard(selText, 'Текст скопирован'),
        },
      ],
    };
  }

  // 3. Right-clicked on a book card in Library
  const bookCard = el?.closest('.book-card[data-book-id], .continue-card[data-open-book]');
  if (bookCard) {
    const bookId = bookCard.dataset.bookId || bookCard.dataset.openBook;
    const titleEl = bookCard.querySelector('.book-card__title, .continue-card__title');
    const titleText = titleEl?.textContent?.trim() || 'Книга';
    if (bookId) {
      return {
        header: truncateText(titleText, 26),
        items: [
          {
            label: 'Открыть книгу',
            icon: ctxIconBook(),
            action: () => openBookById(bookId),
          },
          {
            label: 'Редактировать книгу',
            icon: ctxIconEdit(),
            action: () => openBookEditModal(bookId),
          },
          { sep: true },
          {
            label: 'Удалить книгу',
            icon: ctxIconTrash(),
            danger: true,
            action: async () => {
              const ok = await showConfirmDialog({
                title: 'Удалить книгу?',
                message: `Книга «${titleText}» будет удалена из вашей библиотеки.`,
                confirmLabel: 'Удалить',
                cancelLabel: 'Отмена',
                danger: true,
              });
              if (!ok) return;
              try {
                await deleteBook(bookId);
                showToast('Книга удалена из библиотеки', 'info');
                if (currentView === 'library') await renderLibraryView();
              } catch {
                showToast('Не удалось удалить книгу', 'error');
              }
            },
          },
        ],
      };
    }
  }

  // 4. Inside Reader view
  if (currentView === 'reader' && readerActions) {
    const s = getSettings();
    const isBookMode = s.readingMode === 'paginated';
    return {
      header: truncateText(readerActions.getCurrentBook?.()?.title || 'Читалка', 26),
      items: [
        {
          label: 'Оглавление',
          icon: ctxIconList(),
          action: () => readerActions.openToc(),
        },
        {
          label: 'Закладка',
          icon: ctxIconBookmark(),
          action: () => readerActions.toggleBookmark(),
        },
        {
          label: isBookMode ? 'Режим ленты' : 'Режим книги (2 кол.)',
          icon: ctxIconBook(),
          action: () => readerActions.toggleMode(),
        },
        { sep: true },
        {
          label: 'Полноэкранный режим',
          kbd: 'F',
          icon: ctxIconExpand(),
          action: () => readerActions.toggleFullscreen(),
        },
        {
          label: 'Режим фокуса',
          kbd: 'Z',
          icon: ctxIconEye(),
          action: () => readerActions.toggleFocus(),
        },
        {
          label: 'Настройки',
          icon: ctxIconSliders(),
          action: () => openSettingsModal(),
        },
        { sep: true },
        {
          label: '← В библиотеку',
          kbd: 'Esc',
          action: () => readerActions.backToLibrary(),
        },
      ],
    };
  }

  // 5. Global context menu
  return {
    header: 'Folio',
    items: [
      {
        label: 'Библиотека',
        icon: ctxIconBook(),
        action: () => navigateTo('library'),
      },
      {
        label: 'Загрузить книгу',
        icon: ctxIconUpload(),
        action: () => navigateTo('upload'),
      },
      {
        label: 'Мой словарь',
        icon: ctxIconStar(),
        action: () => navigateTo('vocab'),
      },
      {
        label: 'Настройки',
        icon: ctxIconSliders(),
        action: () => openSettingsModal(),
      },
      { sep: true },
      {
        label: 'Обновить страницу',
        icon: ctxIconRefresh(),
        action: () => window.location.reload(),
      },
    ],
  };
}

function renderContextMenu(menu, spec, clientX, clientY) {
  const parts = [];
  if (spec.header) {
    parts.push(`<div class="context-menu__header">${escapeHtml(spec.header)}</div>`);
  }

  spec.items.forEach((item, idx) => {
    if (item.sep) {
      parts.push(`<div class="context-menu__sep" role="separator"></div>`);
      return;
    }
    parts.push(`
      <button type="button" class="context-menu__item ${item.danger ? 'context-menu__item--danger' : ''}" data-ctx-idx="${idx}" role="menuitem">
        ${item.icon ? `<span class="context-menu__icon" aria-hidden="true">${item.icon}</span>` : ''}
        <span class="context-menu__label">${escapeHtml(item.label)}</span>
        ${item.kbd ? `<span class="context-menu__kbd">${escapeHtml(item.kbd)}</span>` : ''}
      </button>
    `);
  });

  menu.innerHTML = parts.join('');
  menu.hidden = false;
  contextMenuOpen = true;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const mw = menu.offsetWidth || 230;
  const mh = menu.offsetHeight || 220;
  const margin = 8;

  const left = Math.max(margin, Math.min(clientX, vw - mw - margin));
  const top = Math.max(margin, Math.min(clientY, vh - mh - margin));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;

  menu.onclick = (e) => {
    const btn = e.target.closest('[data-ctx-idx]');
    if (!btn) return;
    const item = spec.items[Number(btn.dataset.ctxIdx)];
    closeContextMenu();
    if (item && typeof item.action === 'function') {
      item.action();
    }
  };
}

async function copyTextToClipboard(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg, 'success');
  } catch {
    showToast('Не удалось скопировать в буфер обмена', 'error');
  }
}

/* =========================================================================
 * Global Book-Themed Tooltips (`#folio-tooltip`) — replaces native OS titles
 * ========================================================================= */

function absorbTooltipText(el) {
  if (!el || !(el instanceof Element)) return '';
  if (el.hasAttribute('title')) {
    const raw = (el.getAttribute('title') || '').trim();
    el.dataset.tip = raw;
    el.removeAttribute('title');
  }
  return (el.dataset.tip || '').trim();
}

export function hideThemedTooltip() {
  if (tipTimer) {
    window.clearTimeout(tipTimer);
    tipTimer = null;
  }
  if (tipVisible) {
    tipLastHiddenAt = performance.now();
  }
  tipVisible = false;
  tipTarget = null;
  const tip = document.getElementById('folio-tooltip');
  if (tip) {
    tip.hidden = true;
    tip.textContent = '';
  }
}

function showThemedTooltip(el, text) {
  const tip = document.getElementById('folio-tooltip');
  if (!tip || !el || !text || !document.body.contains(el)) return;
  if (contextMenuOpen) return;

  tip.textContent = text;
  tip.hidden = false;
  tipVisible = true;

  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    hideThemedTooltip();
    return;
  }

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const margin = 10;
  const gap = 9;

  const inBottomHalf = rect.top + rect.height / 2 > vh * 0.5;
  const fitsAbove = rect.top >= th + gap + margin;
  const fitsBelow = vh - rect.bottom >= th + gap + margin;
  const placeAbove = inBottomHalf ? fitsAbove : !fitsBelow && fitsAbove;

  let top = placeAbove ? rect.top - th - gap : rect.bottom + gap;
  top = Math.max(margin, Math.min(top, vh - th - margin));

  const anchorCenterX = rect.left + rect.width / 2;
  const left = Math.max(margin, Math.min(anchorCenterX - tw / 2, vw - tw - margin));
  const arrowX = Math.max(12, Math.min(tw - 12, anchorCenterX - left));

  tip.classList.toggle('folio-tooltip--above', placeAbove);
  tip.classList.toggle('folio-tooltip--below', !placeAbove);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.style.setProperty('--tip-arrow-x', `${Math.round(arrowX)}px`);
}

function scheduleThemedTooltip(el) {
  if (!el) return;
  const text = absorbTooltipText(el);
  if (!text) return;

  if (el === tipTarget && (tipVisible || tipTimer)) {
    if (tipVisible) showThemedTooltip(el, text);
    return;
  }

  if (tipTimer) {
    window.clearTimeout(tipTimer);
    tipTimer = null;
  }
  tipTarget = el;
  const isWarm = tipVisible || performance.now() - tipLastHiddenAt < 400;
  const delay = isWarm ? 40 : 300;
  tipTimer = window.setTimeout(() => {
    tipTimer = null;
    if (tipTarget === el) {
      const freshText = absorbTooltipText(el);
      if (freshText) showThemedTooltip(el, freshText);
    }
  }, delay);
}

function initThemedTooltips() {
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const target = e.target instanceof Element ? e.target.closest('[title], [data-tip]') : null;
    if (!target) {
      if (tipTarget) hideThemedTooltip();
      return;
    }
    // Dock audio button opens the dedicated hover volume popover instead of a plain tooltip
    if (target.id === 'btn-reader-audio') {
      absorbTooltipText(target);
      hideThemedTooltip();
      return;
    }
    scheduleThemedTooltip(target);
  });

  document.addEventListener('pointerout', (e) => {
    if (!tipTarget) return;
    const next = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (next && tipTarget.contains(next)) return;
    const nextTipEl = next?.closest('[title], [data-tip]');
    if (!nextTipEl || nextTipEl !== tipTarget) {
      hideThemedTooltip();
    }
  });

  document.addEventListener('focusin', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[title], [data-tip]') : null;
    if (!target) return;
    try {
      if (!target.matches(':focus-visible')) return;
    } catch {
      return;
    }
    scheduleThemedTooltip(target);
  });

  document.addEventListener('focusout', () => hideThemedTooltip());
  document.addEventListener('pointerdown', () => hideThemedTooltip(), true);
  document.addEventListener('keydown', () => hideThemedTooltip(), true);
  document.addEventListener('contextmenu', () => hideThemedTooltip(), true);
  window.addEventListener('scroll', () => hideThemedTooltip(), { passive: true, capture: true });
  window.addEventListener('resize', () => hideThemedTooltip(), { passive: true });
}

/* =========================================================================
 * Theme & Typography Application (6 Themes + 7 Fonts + Alignment)
 * ========================================================================= */

export function applySettingsToDocument(settings = getSettings()) {
  const root = document.documentElement;
  const themeObj = resolveThemeObj(settings.theme || DEFAULT_SETTINGS.theme);
  const fontObj = resolveFontObj(settings.fontFamily || DEFAULT_SETTINGS.fontFamily);
  const fontSize = clampNumber(settings.fontSize, 14, 28, DEFAULT_SETTINGS.fontSize);
  const lineHeight = clampNumber(settings.lineHeight, 1.35, 2.25, DEFAULT_SETTINGS.lineHeight);
  const contentWidth = clampNumber(settings.contentWidth, 520, 960, DEFAULT_SETTINGS.contentWidth);
  const textAlign = settings.textAlign === 'justify' ? 'justify' : 'left';
  const paperTexture = PAPER_TEXTURES.some((t) => t.id === settings.paperTexture)
    ? settings.paperTexture
    : (DEFAULT_SETTINGS.paperTexture || 'parchment');

  root.setAttribute('data-theme', themeObj.id);
  root.style.colorScheme = themeObj.isDark ? 'dark' : 'light';
  root.setAttribute('data-font', fontObj.id);
  root.dataset.align = textAlign;
  root.dataset.texture = paperTexture;
  root.style.setProperty('--reader-font', fontObj.cssVar);
  root.style.setProperty('--reader-size', `${fontSize}px`);
  root.style.setProperty('--reader-line-height', String(lineHeight));
  root.style.setProperty('--reader-width', `${contentWidth}px`);
  root.style.setProperty('--reader-text-align', textAlign);

  const metaTheme = document.getElementById('meta-theme-color');
  if (metaTheme) {
    metaTheme.setAttribute('content', themeObj.themeColor);
  }

  try {
    window.FolioApp?.setSystemBars?.(Boolean(themeObj?.isDark), themeObj?.bg || '#FAF7F0');
  } catch {
    // Web / non-Android no-op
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

  closeContextMenu();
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
  const isApk = info.type === 'apk';
  const suffix = info.buildNumber
    ? ` (сборка #${escapeHtml(info.buildNumber)})`
    : info.version
      ? ` (v${escapeHtml(info.version)})`
      : '';

  const messageText = isApk
    ? `Доступна новая версия Folio APK${suffix} · Скачать`
    : `Доступно обновление Folio${suffix} · Нажмите, чтобы обновить`;
  const btnText = isApk ? 'Скачать' : 'Обновить';

  toast.innerHTML = `
    <span class="update-toast__dot" aria-hidden="true"></span>
    <span>${messageText}</span>
    <span class="update-toast__btn">${btnText}</span>
  `;
  toast.hidden = false;
  toast.setAttribute('role', 'button');
  toast.setAttribute('tabindex', '0');

  let applying = false;
  const triggerReload = () => {
    if (applying) return;
    applying = true;
    triggerHaptic('tap');
    if (isApk) {
      Promise.resolve(applyAppUpdate(info)).finally(() => {
        applying = false;
      });
      return;
    }
    toast.hidden = true;
    Promise.resolve(applyAppUpdate(info)).catch(() => window.location.reload());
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

  closeContextMenu();
  if (initialTab && ['appearance', 'typography', 'reading', 'lexilab', 'advanced'].includes(initialTab)) {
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
          <span>Оформление</span>
        </button>

        <button type="button" class="settings-nav__item ${activeSettingsTab === 'typography' ? 'is-active' : ''}" data-settings-tab="typography" role="tab">
          <span class="settings-nav__icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="4 7 4 4 20 4 20 7"/>
              <line x1="9" y1="20" x2="15" y2="20"/>
              <line x1="12" y1="4" x2="12" y2="20"/>
            </svg>
          </span>
          <span>Типографика</span>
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
          <span>Синхронизация</span>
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
  return `<div class="settings-pane__inner">${buildSettingsPaneBodyHTML(tab)}</div>`;
}

function buildSettingsPaneBodyHTML(tab) {
  const s = getSettings();

  if (tab === 'appearance') {
    const activeTheme = resolveThemeObj(s.theme).id;
    const activeTexture = PAPER_TEXTURES.some((t) => t.id === s.paperTexture)
      ? s.paperTexture
      : (DEFAULT_SETTINGS.paperTexture || 'parchment');

    const textureCards = [
      { id: 'none', label: 'Чистый фон', sub: 'Без текстуры', swatchMod: '' },
      { id: 'paper', label: 'Книжная бумага', sub: 'Лёгкое зерно', swatchMod: 'texture-card__swatch--paper' },
      { id: 'parchment', label: 'Пергамент', sub: 'Тёплый свиток', swatchMod: 'texture-card__swatch--parchment' },
    ];

    return `
      <div class="settings-pane__header">
        <h3 class="settings-pane__title">Оформление</h3>
        <p class="settings-pane__desc">6 книжных тем бумаги и тактильная фактура листа</p>
      </div>

      <div class="settings-live-preview settings-live-preview--${escapeAttr(activeTheme)}" id="settings-live-preview">
        <div class="settings-live-preview__label">Предпросмотр</div>
        <p class="settings-live-preview__text" lang="en">
          “She <span class="settings-live-preview__word">stood</span> by the window and looked out across the quiet autumn garden beyond the stone wall.”
        </p>
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Тема страницы</div>
        <div class="theme-swatches theme-swatches--grid" role="radiogroup" aria-label="Тема оформления">
          ${THEMES.map(
            (t) => `
            <button type="button" class="theme-swatch theme-swatch--${escapeAttr(t.id)} ${activeTheme === t.id ? 'is-active' : ''}" data-set-theme="${escapeAttr(t.id)}">
              <span class="theme-swatch__preview">Aa</span>
              <span class="theme-swatch__name">${escapeHtml(t.name)}</span>
            </button>
          `
          ).join('')}
        </div>
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Фактура бумаги</div>
        <div class="texture-cards" role="radiogroup" aria-label="Фактура бумаги">
          ${textureCards
            .map(
              (tc) => `
              <button type="button" class="texture-card ${activeTexture === tc.id ? 'is-active' : ''}" data-set-texture="${escapeAttr(tc.id)}">
                <span class="texture-card__swatch ${tc.swatchMod}" aria-hidden="true"></span>
                <span class="texture-card__text">
                  <span class="texture-card__label">${escapeHtml(tc.label)}</span>
                  <span class="texture-card__sub">${escapeHtml(tc.sub)}</span>
                </span>
              </button>
            `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  if (tab === 'typography') {
    const activeTheme = resolveThemeObj(s.theme).id;
    const activeFont = resolveFontObj(s.fontFamily).id;
    const activeAlign = s.textAlign === 'justify' ? 'justify' : 'left';

    return `
      <div class="settings-pane__header">
        <h3 class="settings-pane__title">Типографика</h3>
        <p class="settings-pane__desc">Шрифт книги, выравнивание и параметры набора текста</p>
      </div>

      <div class="settings-live-preview settings-live-preview--${escapeAttr(activeTheme)}" id="settings-live-preview">
        <div class="settings-live-preview__label">Предпросмотр</div>
        <p class="settings-live-preview__text" lang="en">
          “She <span class="settings-live-preview__word">stood</span> by the window and looked out across the quiet autumn garden beyond the stone wall.”
        </p>
      </div>

      <div class="settings-card">
        <div class="settings-font-row">
          <div class="settings-card__title" style="margin: 0;">Шрифт книги</div>
          <div class="settings-align-group" role="radiogroup" aria-label="Выравнивание текста">
            <button type="button" class="align-pill ${activeAlign === 'left' ? 'is-active' : ''}" data-set-align="left">По левому краю</button>
            <button type="button" class="align-pill ${activeAlign === 'justify' ? 'is-active' : ''}" data-set-align="justify">По ширине</button>
          </div>
        </div>

        <div class="font-pills font-pills--grid">
          ${FONTS.map(
            (f) => `
            <button type="button" class="font-pill ${activeFont === f.id ? 'is-active' : ''}" data-set-font="${escapeAttr(f.id)}" style="font-family: ${escapeAttr(f.cssVar)}">
              ${escapeHtml(f.name)}
            </button>
          `
          ).join('')}
        </div>
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Параметры набора</div>
        <div class="settings-sliders-grid">
          <div class="setting-row setting-row--stack">
            <div class="setting-row__head">
              <label class="setting-label" for="set-font-size">Размер шрифта</label>
              <span class="setting-value" id="val-font-size">${s.fontSize} px</span>
            </div>
            <input id="set-font-size" class="setting-slider" type="range" min="14" max="28" step="1" value="${s.fontSize}">
          </div>

          <div class="setting-row setting-row--stack">
            <div class="setting-row__head">
              <label class="setting-label" for="set-line-height">Интервал строк</label>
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
        </div>
      </div>
    `;
  }

  if (tab === 'reading') {
    const volPct = Math.round(clampNumber(s.speechVolume, 0, 1, 1.0) * 100);
    const voiceQuality = s.voiceQuality === 'natural' ? 'natural' : 'instant';

    return `
      <div class="settings-pane__header">
        <h3 class="settings-pane__title">Чтение и звук</h3>
        <p class="settings-pane__desc">Разворот книги, подсветка словаря, голос и громкость</p>
      </div>

      <div class="settings-card">
        <div class="settings-card__title">Режим чтения</div>

        <div class="segmented-control">
          <button type="button" class="segment-btn ${s.readingMode !== 'paginated' ? 'is-active' : ''}" data-set-mode="scroll">Лента (Скролл)</button>
          <button type="button" class="segment-btn ${s.readingMode === 'paginated' ? 'is-active' : ''}" data-set-mode="paginated">Книга (2 колонки)</button>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-label">Подсвечивать сохранённые слова</div>
            <div class="setting-hint">Мягкая подсветка слов и фраз из словаря в книге</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-highlight-saved" ${s.highlightSavedWords ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>
      </div>

      <div class="settings-card">
        <div class="settings-font-row">
          <div class="settings-card__title" style="margin: 0;">Озвучка и произношение</div>
          <button type="button" class="btn btn--soft btn--sm" id="btn-test-voice">
            Проверить голос
          </button>
        </div>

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

        <div class="settings-style-row">
          <span class="setting-label">Голос при клике</span>
          <div class="settings-align-group" role="radiogroup" aria-label="Голос при клике">
            <button type="button" class="align-pill ${voiceQuality === 'instant' ? 'is-active' : ''}" data-set-voice-quality="instant">Мгновенный (офлайн)</button>
            <button type="button" class="align-pill ${voiceQuality === 'natural' ? 'is-active' : ''}" data-set-voice-quality="natural">Нейросеть (онлайн)</button>
          </div>
        </div>

        <div class="settings-sliders-grid settings-sliders-grid--2col">
          <div class="setting-row setting-row--stack">
            <div class="setting-row__head">
              <label class="setting-label" for="set-speech-rate">Скорость речи</label>
              <span class="setting-value" id="val-speech-rate">${Number(s.speechRate).toFixed(2)}×</span>
            </div>
            <input id="set-speech-rate" class="setting-slider" type="range" min="0.6" max="1.4" step="0.05" value="${s.speechRate}">
          </div>

          <div class="setting-row setting-row--stack">
            <div class="setting-row__head">
              <label class="setting-label" for="set-speech-volume">Громкость</label>
              <span class="setting-value" id="val-speech-volume">${volPct}%</span>
            </div>
            <input id="set-speech-volume" class="setting-slider" type="range" min="0" max="100" step="5" value="${volPct}">
          </div>
        </div>
      </div>
    `;
  }

  if (tab === 'lexilab') {
    const lexilabStatus = getLexiLabSyncStatus();
    const cloudStatus = getCloudSyncStatus();
    const isConnected = Boolean(
      cloudStatus?.connected ||
      cloudStatus?.hasGistToken ||
      lexilabStatus.hasGistToken ||
      lexilabStatus.hasLocalOriginLexiLab
    );
    const hasSavedFolioToken = Boolean(String(s.lexilabToken || '').trim());
    const canCopyCode = Boolean(encodeSyncPairingCode());

    return `
      <div class="settings-pane__header">
        <h3 class="settings-pane__title">Облачная синхронизация</h3>
        <p class="settings-pane__desc">Словарь, книги, закладки и место чтения между ПК и телефоном</p>
      </div>

      <div class="lexilab-status-banner ${isConnected ? 'is-connected' : ''}" id="settings-lexilab-banner">
        <div class="lexilab-status-banner__info">
          <span class="lexilab-status-banner__dot" aria-hidden="true"></span>
          <div>
            <div class="lexilab-status-banner__title" id="settings-lexilab-status-title">
              ${escapeHtml(formatCloudBannerTitle(cloudStatus, lexilabStatus))}
            </div>
            <div class="lexilab-status-banner__sub" id="settings-lexilab-status">
              ${escapeHtml(formatCloudBannerSub(cloudStatus, lexilabStatus))}
            </div>
          </div>
        </div>
      </div>

      <div class="settings-card">
        <div class="setting-row">
          <div>
            <div class="setting-label">Синхронизировать книги и место чтения</div>
            <div class="setting-hint">Книги, позиция абзаца и закладки через ваш приватный Gist</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-cloud-sync-books" ${s.cloudSyncBooks !== false ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-label">Отправлять слова в LexiLab</div>
            <div class="setting-hint">Новые слова попадают в колоду «Книги (Folio)»</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" id="set-lexilab-autosync" ${s.lexilabAutoSync !== false ? 'checked' : ''}>
            <span class="toggle-switch__track"></span>
          </label>
        </div>

        <div class="setting-row setting-row--stack">
          <label class="setting-label" for="set-lexilab-code">Код синхронизации (LL1:... или GitHub-токен)</label>
          <div class="setting-inline-row">
            <input id="set-lexilab-code" class="setting-input" type="password" autocomplete="off"
              placeholder="Вставьте код LL1:... с ПК или из LexiLab">
            <button type="button" id="btn-lexilab-connect" class="btn btn--secondary btn--sm">Подключить</button>
            ${hasSavedFolioToken ? `<button type="button" id="btn-lexilab-disconnect" class="btn btn--danger btn--sm">Отключить</button>` : ''}
          </div>
        </div>

        <div class="lexilab-actions-row">
          <button type="button" id="btn-lexilab-sync-now" class="btn btn--primary btn--sm">Синхронизировать</button>
          <button type="button" id="btn-copy-pairing-code" class="btn btn--soft btn--sm" ${canCopyCode ? '' : 'disabled'}>Код для телефона</button>
          <button type="button" id="btn-export-vocab-json" class="btn btn--secondary btn--sm">Экспорт JSON</button>
          <button type="button" id="btn-import-vocab-json" class="btn btn--secondary btn--sm">Импорт JSON</button>
          <input type="file" id="input-import-vocab-json" accept=".json,application/json" hidden>
          <a href="${escapeAttr(LEXILAB_URL)}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm">LexiLab ↗</a>
        </div>
      </div>
    `;
  }

  // Tab 4: 'advanced' (AI & Server)
  const online = isBackendOnline();
  const features = getBackendFeatures();
  const nativeAndroid = isNativeAndroid();
  const nativeInfo = nativeAndroid ? getNativeAppInfo() : null;
  const serverHasAiKey = Boolean(online && features?.ai);
  const showAiFields = (s.aiProvider && s.aiProvider !== 'none') || serverHasAiKey;
  const isGeminiSelected = s.aiProvider === 'gemini' || (s.aiProvider === 'none' && serverHasAiKey);
  const buildInfo = `Folio v${APP_VERSION}${BUILD_NUMBER > 0 ? ` · #${BUILD_NUMBER}` : ''}`;
  const nativeVersionLabel = nativeInfo
    ? `Android APK v${nativeInfo.versionName || APP_VERSION} · OTA #${nativeInfo.activeBuild || nativeInfo.bundledBuild || BUILD_NUMBER || 1}`
    : `Android APK v${APP_VERSION}${BUILD_NUMBER > 0 ? ` · OTA #${BUILD_NUMBER}` : ''}`;
  const modelPlaceholder =
    s.aiProvider === 'openai'
      ? 'gpt-4o-mini'
      : 'Авто: 3.5 Lite → 3.1 → Gemma 4';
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

      <div class="settings-ai-grid">
        <div class="setting-row setting-row--stack">
          <label class="setting-label" for="set-ai-provider">AI-провайдер</label>
          <select id="set-ai-provider" class="setting-select">
            <option value="none" ${s.aiProvider === 'none' ? 'selected' : ''}>Отключён</option>
            <option value="gemini" ${s.aiProvider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
            <option value="openai" ${s.aiProvider === 'openai' ? 'selected' : ''}>OpenAI (ChatGPT)</option>
          </select>
        </div>

        <div class="setting-row setting-row--stack" id="settings-ai-model-wrap" ${showAiFields ? '' : 'hidden'}>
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
            : `${nativeAndroid ? 'Автономный Android-режим (сервер не требуется)' : 'Автономный режим PWA (сервер не требуется)'} · ${escapeHtml(buildInfo)}`}
        </div>
      </div>

      ${nativeAndroid ? `
        <div class="native-update-strip">
          <span class="native-update-strip__meta">${escapeHtml(nativeVersionLabel)}</span>
          <button type="button" id="btn-check-native-update" class="btn btn--soft btn--sm">Проверить обновления</button>
        </div>
      ` : ''}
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

  pane.querySelectorAll('[data-set-align]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const textAlign = btn.dataset.setAlign === 'justify' ? 'justify' : 'left';
      saveSettings({ textAlign });
      pane.querySelectorAll('[data-set-align]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
    });
  });

  pane.querySelectorAll('[data-set-texture]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const paperTexture = btn.dataset.setTexture || 'parchment';
      saveSettings({ paperTexture });
      pane.querySelectorAll('[data-set-texture]').forEach((b) =>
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

  pane.querySelectorAll('[data-set-voice-quality]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const voiceQuality = btn.dataset.setVoiceQuality === 'natural' ? 'natural' : 'instant';
      saveSettings({ voiceQuality });
      pane.querySelectorAll('[data-set-voice-quality]').forEach((b) =>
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

  const volInput = pane.querySelector('#set-speech-volume');
  const volVal = pane.querySelector('#val-speech-volume');
  volInput?.addEventListener('input', () => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(volInput.value))));
    if (volVal) volVal.textContent = `${pct}%`;
    saveSettings({ speechVolume: pct / 100 });
  });

  pane.querySelector('#btn-test-voice')?.addEventListener('click', () => {
    const cur = getSettings();
    speakWord('wonderful', {
      accent: cur.accent,
      rate: cur.speechRate,
      volume: cur.speechVolume,
    });
  });

  // Sync & LexiLab tab
  pane.querySelector('#set-cloud-sync-books')?.addEventListener('change', (e) => {
    saveSettings({ cloudSyncBooks: Boolean(e.target.checked) });
    refreshLexiLabStatusInModal();
  });

  pane.querySelector('#set-lexilab-autosync')?.addEventListener('change', (e) => {
    saveSettings({ lexilabAutoSync: Boolean(e.target.checked) });
    refreshLexiLabStatusInModal();
  });

  const lexilabCodeInput = pane.querySelector('#set-lexilab-code');
  const lexilabConnectBtn = pane.querySelector('#btn-lexilab-connect');
  const lexilabDisconnectBtn = pane.querySelector('#btn-lexilab-disconnect');
  const lexilabSyncNowBtn = pane.querySelector('#btn-lexilab-sync-now');
  const copyPairingBtn = pane.querySelector('#btn-copy-pairing-code');
  const exportJsonBtn = pane.querySelector('#btn-export-vocab-json');
  const importJsonBtn = pane.querySelector('#btn-import-vocab-json');
  const importJsonInput = pane.querySelector('#input-import-vocab-json');

  lexilabConnectBtn?.addEventListener('click', async () => {
    const raw = lexilabCodeInput?.value.trim() || '';
    if (!raw) {
      showToast('Вставьте код LL1:... с другого устройства или GitHub-токен', 'info');
      return;
    }
    lexilabConnectBtn.disabled = true;
    const prevLabel = lexilabConnectBtn.textContent;
    lexilabConnectBtn.textContent = 'Подключение...';
    try {
      await connectLexiLab(raw);
      await syncCloudNow({ throwOnError: true });
      triggerHaptic('success');
      showToast('Облако подключено и синхронизировано', 'success');
      if (settingsModalOpen && activeSettingsTab === 'lexilab') {
        pane.innerHTML = renderSettingsPaneHTML('lexilab');
        bindSettingsPaneEvents(pane, modal);
      }
    } catch (err) {
      showToast(err?.message || 'Не удалось подключить синхронизацию', 'error');
      lexilabConnectBtn.disabled = false;
      lexilabConnectBtn.textContent = prevLabel;
    }
  });

  lexilabDisconnectBtn?.addEventListener('click', () => {
    disconnectLexiLab();
    showToast('Облачный токен отключён на этом устройстве', 'info');
    if (settingsModalOpen && activeSettingsTab === 'lexilab') {
      pane.innerHTML = renderSettingsPaneHTML('lexilab');
      bindSettingsPaneEvents(pane, modal);
    }
  });

  lexilabSyncNowBtn?.addEventListener('click', async () => {
    triggerHaptic('tap');
    lexilabSyncNowBtn.disabled = true;
    const prevLabel = lexilabSyncNowBtn.textContent;
    lexilabSyncNowBtn.textContent = 'Синхронизация...';
    try {
      const cloudRes = await syncCloudNow({ throwOnError: true });
      const items = await getAllVocab();
      const lexiRes = getSettings().lexilabAutoSync !== false
        ? await syncAllToLexiLab(items, { throwOnError: false }).catch(() => ({ gistSynced: false, localCount: 0 }))
        : { gistSynced: false, localCount: 0 };
      refreshLexiLabStatusInModal();
      const addedBooks = Number(cloudRes?.booksAdded || 0);
      const addedVocab = Number(cloudRes?.vocabAdded || 0);
      if (addedBooks > 0 || addedVocab > 0) {
        showToast(formatSyncDeltaToast(addedBooks, addedVocab), 'success');
      } else if (cloudRes?.synced || lexiRes.gistSynced) {
        showToast('Синхронизация завершена · всё актуально', 'success');
      } else if (lexiRes.localCount > 0) {
        showToast(`Синхронизировано локально: ${lexiRes.localCount} слов`, 'success');
      } else {
        showToast('Вставьте код LL1:... для синхронизации между устройствами', 'info');
      }
    } catch (err) {
      showToast(err?.message || 'Ошибка облачной синхронизации', 'error');
    } finally {
      lexilabSyncNowBtn.disabled = false;
      lexilabSyncNowBtn.textContent = prevLabel;
    }
  });

  copyPairingBtn?.addEventListener('click', async () => {
    triggerHaptic('tap');
    const code = encodeSyncPairingCode();
    if (!code) {
      showToast('Сначала подключите облако на этом устройстве', 'info');
      return;
    }
    await copyTextToClipboard(code, 'Код скопирован — вставьте его в Folio на телефоне');
  });

  exportJsonBtn?.addEventListener('click', async () => {
    try {
      const jsonText = await exportVocabBackupJson();
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `folio-vocab-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Резервная копия словаря сохранена (JSON)', 'success');
    } catch (err) {
      showToast(err?.message || 'Не удалось экспортировать словарь', 'error');
    }
  });

  importJsonBtn?.addEventListener('click', () => {
    importJsonInput?.click();
  });

  importJsonInput?.addEventListener('change', async () => {
    const file = importJsonInput.files?.[0];
    importJsonInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importVocabBackupJson(text);
      const imported = Number(res?.imported ?? res?.added ?? 0);
      await refreshNavBadges();
      if (currentView === 'vocab') {
        await renderVocabView({
          onGoToLibrary: () => navigateTo('library'),
          onGoToFlashcards: () => navigateTo('flashcards'),
        });
      }
      showToast(`Импортировано слов: ${imported}`, 'success');
    } catch (err) {
      showToast(err?.message || 'Неверный формат JSON-резервной копии', 'error');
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
          : 'Авто: 3.5 Lite → 3.1 → Gemma 4';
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
  const buildInfo = `Folio v${APP_VERSION}${BUILD_NUMBER > 0 ? ` · #${BUILD_NUMBER}` : ''}`;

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

  const nativeUpdateBtn = pane.querySelector('#btn-check-native-update');
  nativeUpdateBtn?.addEventListener('click', () => {
    triggerHaptic('tap');
    nativeUpdateBtn.disabled = true;
    nativeUpdateBtn.textContent = 'Проверка...';
    try {
      triggerNativeUpdateCheck();
    } catch {
      nativeUpdateBtn.disabled = false;
      nativeUpdateBtn.textContent = 'Проверить обновления';
    }
    window.setTimeout(() => {
      if (nativeUpdateBtn.isConnected && nativeUpdateBtn.disabled) {
        nativeUpdateBtn.disabled = false;
        nativeUpdateBtn.textContent = 'Проверить обновления';
      }
    }, 8000);
  });
}

function formatCloudBannerTitle(cloud, lexi) {
  if (cloud?.syncing || cloud?.state === 'syncing' || lexi?.state === 'syncing') {
    return 'Синхронизация с облаком...';
  }
  if (cloud?.state === 'error' || lexi?.state === 'error') {
    return 'Ошибка синхронизации';
  }
  if (cloud?.connected || cloud?.hasGistToken || lexi?.hasGistToken) {
    return 'Облако подключено (GitHub Gist)';
  }
  if (lexi?.hasLocalOriginLexiLab) {
    return 'Локальный синк с LexiLab активен';
  }
  return 'Облако не подключено';
}

function formatCloudBannerSub(cloud, lexi) {
  if (cloud?.syncing || cloud?.state === 'syncing' || lexi?.state === 'syncing') {
    return 'Обмениваемся книгами, позицией чтения и словарём...';
  }
  if (cloud?.error) return cloud.error;
  if (lexi?.state === 'error' && lexi?.error) return lexi.error;

  let base = '';
  if (cloud?.connected || cloud?.hasGistToken || lexi?.hasGistToken) {
    base = 'Книги, закладки, прогресс и словарь синхронизируются автоматически';
  } else if (lexi?.hasLocalOriginLexiLab) {
    base = 'Общий домен github.io · вставьте код LL1:... для синхронизации с телефоном';
  } else {
    base = 'Вставьте код LL1:... с ПК или из LexiLab для синхронизации между устройствами';
  }

  const last = cloud?.lastSync || lexi?.lastSync;
  if (last) {
    try {
      const formatted = new Date(last).toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
      });
      return `${base} · ${formatted}`;
    } catch {
      return base;
    }
  }
  return base;
}

function formatSyncDeltaToast(booksAdded, vocabAdded) {
  const parts = [];
  if (booksAdded > 0) parts.push(`+${booksAdded} книг`);
  if (vocabAdded > 0) parts.push(`+${vocabAdded} слов`);
  return `Синхронизировано: ${parts.join(', ')}`;
}

function refreshLexiLabStatusInModal() {
  if (!settingsModalOpen || activeSettingsTab !== 'lexilab') return;
  const lexi = getLexiLabSyncStatus();
  const cloud = getCloudSyncStatus();
  const banner = document.getElementById('settings-lexilab-banner');
  const titleEl = document.getElementById('settings-lexilab-status-title');
  const subEl = document.getElementById('settings-lexilab-status');
  const copyBtn = document.getElementById('btn-copy-pairing-code');
  const connected = Boolean(cloud?.connected || cloud?.hasGistToken || lexi?.hasGistToken || lexi?.hasLocalOriginLexiLab);
  if (banner) {
    banner.classList.toggle('is-connected', connected);
  }
  if (titleEl) titleEl.textContent = formatCloudBannerTitle(cloud, lexi);
  if (subEl) subEl.textContent = formatCloudBannerSub(cloud, lexi);
  if (copyBtn) copyBtn.disabled = !encodeSyncPairingCode();
}

/* =========================================================================
 * Context Menu Icons & Utilities
 * ========================================================================= */

function ctxIconSpeaker() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;
}
function ctxIconBook() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`;
}
function ctxIconTranslate() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8l6 6"/><path d="M4 14l6-6 2-3"/><path d="M2 5h12"/><path d="M22 22l-5-10-5 10"/><path d="M14 18h6"/></svg>`;
}
function ctxIconStar() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
}
function ctxIconCopy() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
}
function ctxIconEdit() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
}
function ctxIconTrash() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;
}
function ctxIconList() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="15" y2="12"/><line x1="4" y1="18" x2="18" y2="18"/></svg>`;
}
function ctxIconBookmark() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
}
function ctxIconExpand() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
}
function ctxIconEye() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
}
function ctxIconSliders() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>`;
}
function ctxIconUpload() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;
}
function ctxIconRefresh() {
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`;
}

function truncateText(str, maxLen) {
  const s = String(str || '').trim();
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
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

  // 0. Native Android shell setup (safe insets + system back handler)
  window.__folioHandleBack = handleNativeBackNavigation;
  if (isNativeAndroid()) {
    document.documentElement.classList.add('is-native-android');
    applyNativeInsets();
    window.addEventListener('folio:insets-changed', (e) => applyNativeInsets(e.detail));
    window.addEventListener('folio:incoming-book', (e) => {
      handleIncomingAndroidBook(e.detail);
    });
    window.addEventListener('folio:native-update-status', (e) => {
      const btn = document.getElementById('btn-check-native-update');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Проверить обновления';
      }
      const st = e.detail?.status;
      if (st === 'up-to-date') {
        showToast('Установлена последняя версия Folio', 'success');
      } else if (st === 'offline') {
        showToast('Нет подключения к сети для проверки обновлений', 'info');
      } else if (st === 'error') {
        showToast('Не удалось проверить обновления', 'error');
      }
    });
  }

  // 0b. Check private local-only `#gemini=<KEY>` hash import & wipe URL hash immediately
  const hashSetupToast = handlePrivateHashSetup();

  // 1. Apply theme, color-scheme & typography immediately to prevent FOUC & hide offline pill
  applySettingsToDocument(getSettings());
  updateServerStatusBadge({ online: false });

  // 2. Eagerly warm offline quick dictionary & browser TTS voices (0ms word clicks!)
  preloadQuickDict().catch(() => {});
  preloadVoices();

  if (hashSetupToast) {
    showToast(hashSetupToast, 'success');
  }

  // 3. Wire header navigation, custom context menu, themed tooltips & global chrome
  initContextMenu();
  initThemedTooltips();

  document.getElementById('brand-home')?.addEventListener('click', () => {
    triggerHaptic('tap');
    navigateTo('library');
  });

  document.querySelectorAll('.nav-tab[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nav = btn.dataset.nav;
      if (nav) {
        triggerHaptic('tap');
        navigateTo(nav);
      }
    });
  });

  document.getElementById('btn-open-settings')?.addEventListener('click', () => {
    triggerHaptic('tap');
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

  window.addEventListener('folio:lexilab-status', () => {
    refreshLexiLabStatusInModal();
  });

  window.addEventListener('folio:cloud-sync-status', () => {
    refreshLexiLabStatusInModal();
  });

  window.addEventListener('folio:cloud-sync-applied', (e) => {
    const d = e.detail || {};
    refreshNavBadges();
    if (currentView === 'library') {
      renderLibraryView().catch(() => {});
    } else if (currentView === 'vocab') {
      renderVocabView({
        onGoToLibrary: () => navigateTo('library'),
        onGoToFlashcards: () => navigateTo('flashcards'),
      }).catch(() => {});
    }
    const booksAdded = Number(d.booksAdded || 0);
    const vocabAdded = Number(d.vocabAdded || 0);
    if (booksAdded > 0 || vocabAdded > 0) {
      showToast(formatSyncDeltaToast(booksAdded, vocabAdded), 'success');
    }
  });

  window.addEventListener('folio:open-settings', (e) => {
    openSettingsModal(e.detail?.tab || null);
  });

  window.addEventListener('folio:books-changed', () => {
    if (currentView === 'library') {
      renderLibraryView().catch(() => {});
    }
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

  // 6b. Start cross-device cloud sync lifecycle (Gist pull/push on online/focus/changes)
  try {
    initCloudSyncLifecycle();
  } catch {
    // Non-fatal
  }

  // 7. Render initial view & badges immediately
  await Promise.all([
    refreshNavBadges(),
    navigateTo('library'),
  ]);

  // 7b. Process any pending Android ACTION_VIEW / ACTION_SEND incoming book
  if (isNativeAndroid()) {
    try {
      const pendingBook = window.FolioApp?.getPendingIncomingBook?.();
      if (pendingBook) {
        handleIncomingAndroidBook(pendingBook);
      }
    } catch {
      // Ignore bridge error
    }
  }

  // 8. Detect optional Python backend & register auto-updating SW in background
  detectBackend().then((status) => updateServerStatusBadge(status));
  registerAppServiceWorker().catch(() => {});
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
