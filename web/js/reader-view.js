/**
 * Folio — Interactive Literary Reader View (`#view-reader`)
 * - Word-level clickable tokenization (preserving contractions, hyphens & punctuation)
 * - Single-word popover lookup + accurate containing-sentence extraction
 * - Multi-word phrase selection bar with inline translation, TTS & save
 * - On-demand inline paragraph translation with English audio playback
 * - Two full reading modes: Scroll (chapter flow) & Paginated (CSS multi-column book paging)
 * - TOC & Bookmarks left slide-over drawer
 * - Live `.w--saved` highlight sync on `folio:vocab-changed`
 */

import { getSettings, saveSettings } from './config.js';
import {
  getBook,
  updateBookProgress,
  addBookmark,
  removeBookmark,
  getSavedWordSet,
  saveVocabItem,
} from './storage.js';
import { translateText } from './translate-api.js';
import { speakSentence, stopSpeech } from './tts.js';
import { normalizeWord, analyzeWordForm } from './morphology.js';
import {
  openWordPopover,
  closeWordPopover,
  closeAllWordOverlays,
} from './word-ui.js';
import { showToast, openSettingsModal } from './app.js';

const WORD_TOKEN_RE = /([A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-z]+)*(?:-[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-z]+)*)*)/g;
const ABBREV_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|e\.g|i\.e|No|Fig|Ch|Vol)\.$/i;

let active = false;
let currentBook = null;
let chapterIndex = 0;
let pageIndex = 0;
let totalPages = 1;
let readingMode = 'scroll';
let savedWordSet = new Set();
let tocOpen = false;
let tocTab = 'toc';
let paraTranslations = new Map(); // `${chIdx}:${pIdx}` -> { text, open }
let chapterWordOffsets = [];
let totalBookWords = 1;

let callbacks = {
  onBackToLibrary: () => {},
  onOpenSettings: () => openSettingsModal(),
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
  computeChapterWordOffsets(book);

  const settings = getSettings();
  readingMode = settings.readingMode === 'paginated' ? 'paginated' : 'scroll';
  savedWordSet = await getSavedWordSet();

  const maxChapter = Math.max(0, (book.chapters?.length || 1) - 1);
  chapterIndex = Math.max(0, Math.min(book.progress?.chapterIndex || 0, maxChapter));
  pageIndex = Math.max(0, book.progress?.pageIndex || 0);

  attachGlobalListeners();
  renderReaderShell();
  renderCurrentChapter({
    restoreScrollRatio: readingMode === 'scroll' ? (book.progress?.scrollRatio || 0) : 0,
    targetPageIndex: readingMode === 'paginated' ? pageIndex : 0,
  });
}

export function closeReaderView() {
  if (!active) return;
  active = false;
  tocOpen = false;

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
 * Reader Shell & Toolbar Rendering
 * ========================================================================= */

function renderReaderShell() {
  const container = document.getElementById('view-reader');
  if (!container || !currentBook) return;

  const settings = getSettings();
  const chapter = getCurrentChapter();
  const percent = computeOverallPercent();
  const bookmarked = hasBookmarkInCurrentChapter();

  container.innerHTML = `
    <div class="reader-shell ${settings.highlightSavedWords ? 'reader-show-saved' : ''}" id="reader-shell">
      <div class="reader-progress-track" aria-hidden="true">
        <div class="reader-progress-fill" id="reader-progress-fill" style="width: ${percent}%"></div>
      </div>

      <div class="reader-toolbar">
        <div class="reader-toolbar__inner">
          <div class="reader-toolbar__left">
            <button type="button" class="reader-back-btn" id="btn-reader-back" aria-label="Назад в библиотеку">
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
              <span class="reader-tool-btn__label">${readingMode === 'paginated' ? 'Страницы' : 'Лента'}</span>
            </button>

            <button type="button" class="reader-tool-btn ${settings.autoSpeak ? '' : 'is-muted'}" id="btn-reader-autospeak"
              title="${settings.autoSpeak ? 'Авто-озвучка включена (нажмите, чтобы выключить)' : 'Авто-озвучка выключена (нажмите, чтобы включить)'}"
              aria-label="Авто-озвучка">
              ${settings.autoSpeak ? iconSpeakerOn() : iconSpeakerOff()}
            </button>

            <button type="button" class="reader-tool-btn" id="btn-reader-appearance" title="Шрифт, тема и настройки" aria-label="Настройки чтения">
              <span style="font-family: var(--font-literata); font-weight: 700; font-size: 14px;">Aa</span>
            </button>

            <span class="reader-percent-pill" id="reader-percent-pill">${percent}%</span>
          </div>
        </div>
      </div>

      <div class="reader-stage ${readingMode === 'paginated' ? 'reader-stage--paginated' : ''}" id="reader-stage"></div>
    </div>
  `;

  bindToolbarEvents(container);
}

function bindToolbarEvents(container) {
  container.querySelector('#btn-reader-back')?.addEventListener('click', () => {
    saveProgressNow();
    callbacks.onBackToLibrary();
  });

  container.querySelector('#btn-reader-toc')?.addEventListener('click', () => {
    openTocDrawer('toc');
  });

  container.querySelector('#btn-reader-bookmark')?.addEventListener('click', async () => {
    await toggleCurrentBookmark();
  });

  container.querySelector('#btn-reader-mode')?.addEventListener('click', () => {
    const nextMode = readingMode === 'paginated' ? 'scroll' : 'paginated';
    saveSettings({ readingMode: nextMode });
  });

  container.querySelector('#btn-reader-autospeak')?.addEventListener('click', () => {
    const s = getSettings();
    const next = !s.autoSpeak;
    saveSettings({ autoSpeak: next });
    showToast(next ? 'Авто-озвучка слов включена' : 'Авто-озвучка слов выключена', 'info');
  });

  container.querySelector('#btn-reader-appearance')?.addEventListener('click', () => {
    callbacks.onOpenSettings();
  });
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

  stage.classList.toggle('reader-stage--paginated', readingMode === 'paginated');

  const contentHTML = buildChapterContentHTML(chapter, chapterIndex, chapters.length);

  if (readingMode === 'paginated') {
    stage.innerHTML = `
      <button type="button" class="page-nav-btn page-nav-btn--prev" id="btn-page-prev" aria-label="Предыдущая страница">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
      </button>

      <div class="reader-paginated-viewport" id="reader-paginated-viewport">
        <article class="reader-body reader-body--paginated" id="reader-body">
          ${contentHTML}
        </article>
      </div>

      <button type="button" class="page-nav-btn page-nav-btn--next" id="btn-page-next" aria-label="Следующая страница">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </button>

      <div class="reader-page-footer">
        <span class="reader-page-counter" id="reader-page-counter">Стр. 1 из 1</span>
        <div class="reader-page-footer__controls">
          <button type="button" class="btn btn--ghost btn--sm" id="btn-page-prev-footer">← Назад</button>
          <button type="button" class="btn btn--ghost btn--sm" id="btn-page-next-footer">Вперёд →</button>
        </div>
      </div>
    `;

    bindStageContentEvents(stage);
    bindPaginatedControls(stage);

    pageIndex = options.targetPageIndex ?? 0;
    window.scrollTo({ top: 0, behavior: 'instant' });

    // Wait a frame so viewport has layout width & height before computing columns
    window.requestAnimationFrame(() => {
      recalculatePagination({ targetPage: pageIndex, targetParagraphIndex: options.targetParagraphIndex });
    });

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
        if (active && readingMode === 'paginated') {
          recalculatePagination({ preserveRatio: true });
        }
      });
      resizeObserver.observe(viewport);
    }
  } else {
    const prevChapter = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
    const nextChapter = chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1] : null;

    stage.innerHTML = `
      <article class="reader-body" id="reader-body">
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

    // Restore scroll position or jump to target paragraph
    window.requestAnimationFrame(() => {
      if (Number.isFinite(options.targetParagraphIndex)) {
        const targetEl = stage.querySelector(`[data-para-index="${options.targetParagraphIndex}"]`);
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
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
}

function buildChapterContentHTML(chapter, chIdx, totalChapters) {
  if (!chapter) {
    return `<div class="empty-state"><h3 class="empty-state__title">Глава пуста</h3></div>`;
  }

  const headerHTML = `
    <header class="reader-chapter-header">
      <div class="reader-chapter-eyebrow">Глава ${chIdx + 1} из ${totalChapters}</div>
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
    // Fallback if morphology throws
  }
  return false;
}

function tokenizeParagraphToHTML(text, paraIndex, savedSet) {
  let out = '';
  let lastIdx = 0;
  WORD_TOKEN_RE.lastIndex = 0;

  let match;
  while ((match = WORD_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(text.slice(lastIdx, match.index));
    }
    const word = match[0];
    const saved = isWordSaved(word, savedSet);
    out += `<span class="w${saved ? ' w--saved' : ''}" data-word="${escapeAttr(word)}" data-p="${paraIndex}">${escapeHtml(word)}</span>`;
    lastIdx = match.index + word.length;
  }

  if (lastIdx < text.length) {
    out += escapeHtml(text.slice(lastIdx));
  }
  return out;
}

/**
 * Extract the exact full sentence containing `wordEl` from raw paragraph text.
 */
function extractSentenceForWord(wordEl, rawParagraphText) {
  if (!rawParagraphText) return '';

  const paraEl = wordEl.closest('.reader-para, .reader-quote, .reader-heading');
  let charOffset = 0;

  if (paraEl) {
    // Walk DOM inside paragraph up to wordEl to compute exact character offset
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

  // Scan backwards for sentence start
  let start = 0;
  for (let i = safeOffset - 1; i >= 0; i--) {
    const ch = rawParagraphText[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
      const snippetBefore = rawParagraphText.slice(Math.max(0, i - 10), i + 1);
      if (ch === '.' && ABBREV_RE.test(snippetBefore)) {
        continue;
      }
      // Check followed by space or closing quote + space
      let nextPos = i + 1;
      while (nextPos < len && /["'”’)\]]/.test(rawParagraphText[nextPos])) {
        nextPos += 1;
      }
      if (nextPos < len && /\s/.test(rawParagraphText[nextPos])) {
        start = nextPos;
        while (start < len && /\s/.test(rawParagraphText[start])) start += 1;
        break;
      }
    }
  }

  // Scan forwards for sentence end
  let end = len;
  for (let i = safeOffset + wordLen; i < len; i++) {
    const ch = rawParagraphText[i];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
      const snippetBefore = rawParagraphText.slice(Math.max(0, i - 10), i + 1);
      if (ch === '.' && ABBREV_RE.test(snippetBefore)) {
        continue;
      }
      end = i + 1;
      while (end < len && /["'”’)\]]/.test(rawParagraphText[end])) {
        end += 1;
      }
      if (end >= len || /\s/.test(rawParagraphText[end])) {
        break;
      }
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
 * Stage Interactions (Word Click, Paragraph Translation, Phrase Selection)
 * ========================================================================= */

function bindStageContentEvents(stage) {
  stage.onclick = async (e) => {
    // 1. Paragraph translate toggle
    const trBtn = e.target.closest('[data-para-tr]');
    if (trBtn) {
      e.stopPropagation();
      const pIdx = Number(trBtn.dataset.paraTr);
      await toggleParagraphTranslation(pIdx, trBtn);
      return;
    }

    // 2. Paragraph speak button
    const speakBtn = e.target.closest('[data-para-speak]');
    if (speakBtn) {
      e.stopPropagation();
      const pIdx = Number(speakBtn.dataset.paraSpeak);
      const para = getCurrentChapter()?.paragraphs?.[pIdx];
      if (para?.text) {
        speakSentence(para.text);
      }
      return;
    }

    // 3. Paragraph translation close button
    const closeTrBtn = e.target.closest('[data-para-tr-close]');
    if (closeTrBtn) {
      e.stopPropagation();
      const pIdx = Number(closeTrBtn.dataset.paraTrClose);
      closeParagraphTranslation(pIdx);
      return;
    }

    // 4. Click on a single word token
    const wordEl = e.target.closest('.w');
    if (wordEl) {
      // Ignore if user dragged a multi-word text selection
      const selText = window.getSelection()?.toString().trim() || '';
      if (selText.length > 0 && /\s/.test(selText)) {
        return;
      }

      e.stopPropagation();
      hideSelectionBar();

      const rawWord = wordEl.dataset.word || wordEl.textContent || '';
      const pIdx = Number(wordEl.dataset.p);
      const para = getCurrentChapter()?.paragraphs?.[pIdx];
      const sentence = extractSentenceForWord(wordEl, para?.text || '');

      openWordPopover(wordEl, rawWord, sentence, currentBook);
    }
  };

  // Multi-word selection detection (idempotent across chapter switches)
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
    if (readingMode === 'paginated') {
      recalculatePagination({ preserveRatio: true });
    }
    return;
  }

  if (existing && existing.text) {
    existing.open = true;
    btnEl.classList.add('is-active');
    if (slot) slot.innerHTML = renderParaTranslationHTML(existing.text, pIdx);
    if (readingMode === 'paginated') {
      recalculatePagination({ preserveRatio: true });
    }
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
    if (readingMode === 'paginated') {
      recalculatePagination({ preserveRatio: true });
    }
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

  if (readingMode === 'paginated') {
    recalculatePagination({ preserveRatio: true });
  }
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
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return;
  }

  const readerBody = document.getElementById('reader-body');
  if (!readerBody) return;

  const range = sel.getRangeAt(0);
  const ancestor = range.commonAncestorContainer;
  const ancestorEl = ancestor.nodeType === Node.ELEMENT_NODE ? ancestor : ancestor.parentElement;

  if (!ancestorEl || !readerBody.contains(ancestorEl)) {
    return;
  }
  // Do not trigger inside Russian paragraph translations
  if (ancestorEl.closest('.para-translation')) {
    return;
  }

  const text = sel.toString().replace(/\s+/g, ' ').trim();
  const words = text.match(/[A-Za-zÀ-ÖØ-öø-ÿ]+/g) || [];
  if (words.length < 2 || text.length > 260) {
    hideSelectionBar();
    return;
  }

  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return;
  }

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
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const barRect = bar.getBoundingClientRect();

  let left = anchorRect.left + anchorRect.width / 2 - barRect.width / 2;
  left = Math.max(margin, Math.min(left, vw - barRect.width - margin));

  let top = anchorRect.top - barRect.height - gap;
  if (top < 64) {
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
 * Paginated Book Mode Engine (Multi-column Exact Stepping)
 * ========================================================================= */

function bindPaginatedControls(stage) {
  const goPrev = () => stepPage(-1);
  const goNext = () => stepPage(1);

  stage.querySelector('#btn-page-prev')?.addEventListener('click', goPrev);
  stage.querySelector('#btn-page-next')?.addEventListener('click', goNext);
  stage.querySelector('#btn-page-prev-footer')?.addEventListener('click', goPrev);
  stage.querySelector('#btn-page-next-footer')?.addEventListener('click', goNext);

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

function recalculatePagination(options = {}) {
  const viewport = document.getElementById('reader-paginated-viewport');
  const body = document.getElementById('reader-body');
  if (!viewport || !body) return;

  const viewportWidth = Math.floor(viewport.clientWidth);
  const viewportHeight = Math.floor(viewport.clientHeight);
  if (viewportWidth <= 0) return;
  if (viewportHeight > 0) {
    body.style.height = `${viewportHeight}px`;
  }

  const gap = window.innerWidth <= 640 ? 24 : 48;
  const stride = viewportWidth + gap;

  const prevRatio = totalPages > 1 ? pageIndex / (totalPages - 1) : 0;

  body.style.setProperty('--page-col-width', `${viewportWidth}px`);
  body.style.setProperty('--page-gap', `${gap}px`);
  viewport.scrollLeft = 0;

  // Measure total multi-column width cleanly
  const prevTransition = body.style.transition;
  body.style.transition = 'none';
  body.style.transform = 'translateX(0px)';

  const scrollW = body.scrollWidth;
  let computedPages = 1;
  if (scrollW > viewportWidth + 4) {
    computedPages = Math.max(1, Math.round((scrollW + gap) / stride));
    // Ensure last page actually contains content
    while (computedPages > 1 && (computedPages - 1) * stride >= scrollW - 4) {
      computedPages -= 1;
    }
  }
  totalPages = computedPages;

  if (Number.isFinite(options.targetParagraphIndex)) {
    const paraEl = body.querySelector(`[data-para-index="${options.targetParagraphIndex}"]`);
    if (paraEl) {
      const vpRect = viewport.getBoundingClientRect();
      const elRect = paraEl.getBoundingClientRect();
      const offsetX = elRect.left - vpRect.left;
      pageIndex = Math.max(0, Math.min(totalPages - 1, Math.floor((offsetX + 4) / stride)));
    }
  } else if (options.preserveRatio) {
    pageIndex = Math.round(prevRatio * (totalPages - 1));
  } else if (options.targetPage !== undefined) {
    pageIndex = options.targetPage === Infinity ? totalPages - 1 : options.targetPage;
  }

  pageIndex = Math.max(0, Math.min(pageIndex, totalPages - 1));
  body.style.transform = `translateX(${-pageIndex * stride}px)`;

  // Force reflow before restoring smooth page transition
  void body.offsetHeight;
  body.style.transition = prevTransition || '';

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
    applyPageTransform();
    updatePaginatedUI();
    updateProgressUI();
    scheduleProgressSave();
    return;
  }

  if (delta > 0 && chapterIndex < chapters.length - 1) {
    chapterIndex += 1;
    renderCurrentChapter({ targetPageIndex: 0 });
    saveProgressNow();
  } else if (delta < 0 && chapterIndex > 0) {
    chapterIndex -= 1;
    renderCurrentChapter({ targetPageIndex: Infinity });
    saveProgressNow();
  }
}

function applyPageTransform() {
  const viewport = document.getElementById('reader-paginated-viewport');
  const body = document.getElementById('reader-body');
  if (!viewport || !body) return;

  const viewportWidth = Math.floor(viewport.clientWidth);
  const gap = window.innerWidth <= 640 ? 24 : 48;
  const stride = viewportWidth + gap;

  viewport.scrollLeft = 0;
  body.style.transform = `translateX(${-pageIndex * stride}px)`;
}

function updatePaginatedUI() {
  const counter = document.getElementById('reader-page-counter');
  if (counter) {
    counter.textContent = `Стр. ${pageIndex + 1} из ${totalPages}`;
  }

  const chapters = currentBook?.chapters || [];
  const atVeryStart = chapterIndex === 0 && pageIndex === 0;
  const atVeryEnd = chapterIndex >= chapters.length - 1 && pageIndex >= totalPages - 1;

  for (const id of ['btn-page-prev', 'btn-page-prev-footer']) {
    const el = document.getElementById(id);
    if (el) el.disabled = atVeryStart;
  }
  for (const id of ['btn-page-next', 'btn-page-next-footer']) {
    const el = document.getElementById(id);
    if (el) el.disabled = atVeryEnd;
  }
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
        <p class="empty-state__text" style="font-size: 13px;">Нажмите на значок закладки в верхней панели, чтобы отметить текущее место.</p>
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
    const vp = document.getElementById('reader-paginated-viewport');
    const vpLeft = vp ? vp.getBoundingClientRect().left : 0;
    for (const el of wraps) {
      const rect = el.getBoundingClientRect();
      if (rect.right > vpLeft + 10) {
        return Number(el.dataset.paraIndex) || 0;
      }
    }
    return 0;
  }

  const threshold = 130;
  for (const el of wraps) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom >= threshold) {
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
  const btn = document.getElementById('btn-reader-bookmark');
  if (!btn) return;
  const bookmarked = hasBookmarkInCurrentChapter();
  btn.classList.toggle('is-bookmarked', bookmarked);
  btn.title = bookmarked ? 'Удалить закладку' : 'Добавить закладку';
  const svg = btn.querySelector('svg');
  if (svg) svg.setAttribute('fill', bookmarked ? 'currentColor' : 'none');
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

function updateProgressUI() {
  const percent = computeOverallPercent();
  const fill = document.getElementById('reader-progress-fill');
  if (fill) fill.style.width = `${percent}%`;
  const pill = document.getElementById('reader-percent-pill');
  if (pill) pill.textContent = `${percent}%`;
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
  };
  currentBook.progress = progress;
  updateBookProgress(currentBook.id, progress).catch(() => {});
}

/* =========================================================================
 * Global Listeners (Settings Sync, Vocab Sync, Scroll, Keyboard, Click-Away)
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

  // Update auto-speak toolbar button
  const speakBtn = document.getElementById('btn-reader-autospeak');
  if (speakBtn) {
    speakBtn.classList.toggle('is-muted', !settings.autoSpeak);
    speakBtn.title = settings.autoSpeak
      ? 'Авто-озвучка включена (нажмите, чтобы выключить)'
      : 'Авто-озвучка выключена (нажмите, чтобы включить)';
    speakBtn.innerHTML = settings.autoSpeak ? iconSpeakerOn() : iconSpeakerOff();
  }

  // Handle scroll <-> paginated mode switch
  const desiredMode = settings.readingMode === 'paginated' ? 'paginated' : 'scroll';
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
      if (lbl) lbl.textContent = readingMode === 'paginated' ? 'Страницы' : 'Лента';
    }

    renderCurrentChapter({ targetParagraphIndex: pIdx });
    saveProgressNow();
    return;
  }

  if (readingMode === 'paginated') {
    window.requestAnimationFrame(() => recalculatePagination({ preserveRatio: true }));
  }
}

async function handleVocabChanged() {
  if (!active) return;
  savedWordSet = await getSavedWordSet();
  const spans = document.querySelectorAll('#reader-body .w');
  spans.forEach((span) => {
    const w = span.dataset.word || span.textContent || '';
    span.classList.toggle('w--saved', isWordSaved(w, savedWordSet));
  });
}

function handleKeyDown(e) {
  if (!active) return;

  if (e.key === 'Escape') {
    if (tocOpen) {
      closeTocDrawer();
      return;
    }
    hideSelectionBar();
    return;
  }

  // Don't hijack arrows when overlays or inputs are active
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (tocOpen) return;
  if (!document.getElementById('settings-modal')?.hidden) return;
  if (!document.getElementById('word-drawer')?.hidden) return;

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

function attachGlobalListeners() {
  window.addEventListener('scroll', handleWindowScroll, { passive: true });
  window.addEventListener('resize', handleWindowResize, { passive: true });
  window.addEventListener('folio:settings-changed', handleSettingsChanged);
  window.addEventListener('folio:vocab-changed', handleVocabChanged);
  document.addEventListener('keydown', handleKeyDown);
  document.addEventListener('mousedown', handleDocumentMouseDown);
  document.addEventListener('selectionchange', handleSelectionChange);
}

function detachGlobalListeners() {
  window.removeEventListener('scroll', handleWindowScroll);
  window.removeEventListener('resize', handleWindowResize);
  window.removeEventListener('folio:settings-changed', handleSettingsChanged);
  window.removeEventListener('folio:vocab-changed', handleVocabChanged);
  document.removeEventListener('keydown', handleKeyDown);
  document.removeEventListener('mousedown', handleDocumentMouseDown);
  document.removeEventListener('selectionchange', handleSelectionChange);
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
