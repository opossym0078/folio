/**
 * Folio — Compact Word Popover (`#word-popover`) & Slide-Over Detailed Word Drawer (`#word-drawer`)
 * Provides instant click-to-translate popover, inline sentence translation, US/UK pronunciation,
 * save-to-vocabulary toggle, full meanings + Russian examples, complete verb conjugation &
 * 12+4 tenses table, phrasal verbs, clickable synonyms/antonyms, and optional AI context.
 */

import { getSettings } from './config.js';
import {
  getVocabByLemma,
  saveVocabItem,
  deleteVocabItem,
} from './storage.js';
import {
  normalizeWord,
  analyzeWordForm,
  buildVerbGrammar,
  buildNounGrammar,
  buildAdjectiveGrammar,
  getPhrasalVerbs,
} from './morphology.js';
import {
  lookupWord,
  translateText,
  explainWordWithAI,
} from './translate-api.js';
import { speakWord, speakSentence } from './tts.js';
import { showToast, openSettingsModal } from './app.js';

let initialized = false;
let activeWordEl = null;
let currentContext = {
  word: '',
  lemma: '',
  sentence: '',
  bookId: null,
  bookTitle: '',
};
let currentData = null;
let sentenceTranslation = null;
let sentenceLoading = false;
let isSaved = false;
let savedVocabId = null;
let drawerOpen = false;
let activeTab = 'meanings';
let aiState = { loading: false, data: null, error: null, forWord: '' };
let lookupSeq = 0;

let uiCallbacks = {
  onOpenSettings: () => openSettingsModal(),
};

/* =========================================================================
 * Initialization & Overlay Lifecycle
 * ========================================================================= */

export function initWordUI(callbacks = {}) {
  if (callbacks.onOpenSettings) {
    uiCallbacks.onOpenSettings = callbacks.onOpenSettings;
  }
  if (initialized) return;
  initialized = true;

  document.addEventListener('mousedown', (e) => {
    const popover = document.getElementById('word-popover');
    if (popover && !popover.hidden) {
      if (!popover.contains(e.target) && !e.target.closest('.w')) {
        closeWordPopover();
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (drawerOpen) {
        closeWordDrawer();
      } else {
        closeWordPopover();
      }
    }
  });

  document.getElementById('word-drawer-backdrop')?.addEventListener('click', () => {
    closeWordDrawer();
  });

  window.addEventListener('resize', () => {
    const popover = document.getElementById('word-popover');
    if (popover && !popover.hidden && activeWordEl && document.body.contains(activeWordEl)) {
      positionPopover(popover, activeWordEl);
    }
  }, { passive: true });
}

export function clearActiveWordHighlight() {
  if (activeWordEl) {
    activeWordEl.classList.remove('w--active');
    activeWordEl = null;
  }
  document.querySelectorAll('.w--active').forEach((el) => el.classList.remove('w--active'));
}

export function closeWordPopover({ keepHighlight = false } = {}) {
  const popover = document.getElementById('word-popover');
  if (popover) {
    popover.hidden = true;
    popover.innerHTML = '';
  }
  if (!keepHighlight && !drawerOpen) {
    clearActiveWordHighlight();
  }
}

export function closeWordDrawer() {
  drawerOpen = false;
  const drawer = document.getElementById('word-drawer');
  const backdrop = document.getElementById('word-drawer-backdrop');
  if (drawer) drawer.hidden = true;
  if (backdrop) backdrop.hidden = true;
  clearActiveWordHighlight();
}

export function closeAllWordOverlays() {
  closeWordPopover();
  closeWordDrawer();
}

/* =========================================================================
 * Compact Floating Word Popover (`#word-popover`)
 * ========================================================================= */

export async function openWordPopover(wordEl, rawWord, sentence = '', book = null) {
  const popover = document.getElementById('word-popover');
  if (!popover || !wordEl) return;

  const clean = normalizeWord(rawWord);
  if (!clean) return;

  clearActiveWordHighlight();
  activeWordEl = wordEl;
  activeWordEl.classList.add('w--active');

  const seq = ++lookupSeq;
  const morph = safeAnalyzeForm(rawWord);

  currentContext = {
    word: rawWord.trim(),
    lemma: morph.lemma || clean,
    sentence: String(sentence || '').trim(),
    bookId: book?.id || null,
    bookTitle: book?.title || '',
  };
  currentData = null;
  sentenceTranslation = null;
  sentenceLoading = false;
  isSaved = false;
  savedVocabId = null;
  activeTab = 'meanings';
  aiState = { loading: false, data: null, error: null, forWord: '' };

  // Auto-speak right away if enabled in settings
  const settings = getSettings();
  if (settings.autoSpeak) {
    speakWord(clean).catch(() => {});
  }

  // Show loading popover immediately
  popover.innerHTML = `
    <div class="word-popover__arrow" aria-hidden="true"></div>
    <div class="word-popover__header">
      <div class="word-popover__title-group">
        <div class="word-popover__word">${escapeHtml(currentContext.word)}</div>
      </div>
      <div class="word-popover__actions">
        <button type="button" class="pop-icon-btn" data-pop-action="speak" title="Озвучить" aria-label="Озвучить слово">
          ${iconSpeaker(16)}
        </button>
      </div>
    </div>
    <div class="word-popover__loading">
      <div class="shimmer" style="height: 18px; width: 70%;"></div>
      <div class="shimmer" style="height: 13px; width: 52%;"></div>
    </div>
  `;
  popover.hidden = false;
  positionPopover(popover, wordEl);

  try {
    const [lookupResult, existingVocab] = await Promise.all([
      lookupWord(rawWord, currentContext.sentence),
      getVocabByLemma(currentContext.lemma),
    ]);

    if (seq !== lookupSeq) return; // Stale request

    currentData = enrichLookupData(lookupResult, morph, rawWord);
    currentContext.lemma = currentData.lemma || currentContext.lemma;

    // Also re-check saved status by resolved lemma if it changed
    let vocabMatch = existingVocab;
    if (!vocabMatch && currentContext.lemma !== (morph.lemma || clean)) {
      vocabMatch = await getVocabByLemma(currentContext.lemma);
    }
    if (seq !== lookupSeq) return;

    isSaved = Boolean(vocabMatch);
    savedVocabId = vocabMatch?.id || null;

    if (!popover.hidden) {
      renderPopoverContent(popover);
      positionPopover(popover, wordEl);
    }
    if (drawerOpen) {
      renderWordDrawer();
    }
  } catch (err) {
    if (seq !== lookupSeq) return;
    console.error('[Folio] Word lookup failed:', err);
    currentData = enrichLookupData(null, morph, rawWord);
    if (!popover.hidden) {
      renderPopoverContent(popover);
      positionPopover(popover, wordEl);
    }
  }
}

function renderPopoverContent(popover) {
  const data = currentData;
  if (!data) return;

  const ipa = data.phonetic || data.phonetics?.us || data.phonetics?.uk || '';
  const quickTr = data.quickTranslation || 'Перевод не найден';
  const altTranslations = collectAltTranslations(data, quickTr);

  popover.innerHTML = `
    <div class="word-popover__arrow" aria-hidden="true"></div>
    <div class="word-popover__header">
      <div class="word-popover__title-group">
        <div class="word-popover__word">${escapeHtml(currentContext.word)}</div>
        ${ipa ? `<div class="word-popover__ipa">${escapeHtml(ipa)}</div>` : ''}
      </div>
      <div class="word-popover__actions">
        <button type="button" class="pop-icon-btn" data-pop-action="speak" title="Озвучить слово" aria-label="Озвучить слово">
          ${iconSpeaker(16)}
        </button>
        <button type="button" class="pop-icon-btn ${isSaved ? 'is-saved' : ''}" data-pop-action="save"
          title="${isSaved ? 'Удалить из словаря' : 'Сохранить в словарь'}" aria-label="Сохранить в словарь">
          ${iconStar(16, isSaved)}
        </button>
      </div>
    </div>

    ${data.formNote ? `<div class="word-popover__form-note">${escapeHtml(data.formNote)}</div>` : ''}

    <div class="word-popover__body" data-pop-action="open-drawer" title="Нажмите для подробного разбора слова">
      <div class="word-popover__translation">${escapeHtml(quickTr)}</div>
      ${altTranslations.length > 0 ? `<div class="word-popover__alt">${escapeHtml(altTranslations.join(', '))}</div>` : ''}
    </div>

    ${renderPopoverSentenceBlock()}

    <div class="word-popover__footer">
      ${currentContext.sentence
        ? `<button type="button" class="pop-sentence-btn" data-pop-action="translate-sentence">
             ${sentenceTranslation ? 'Скрыть перевод' : 'Перевести предложение'}
           </button>`
        : `<span></span>`}
      <button type="button" class="pop-more-btn" data-pop-action="open-drawer">
        Подробнее →
      </button>
    </div>
  `;

  popover.onclick = async (e) => {
    e.stopPropagation();
    const target = e.target.closest('[data-pop-action]');
    if (!target) return;

    const action = target.dataset.popAction;
    if (action === 'speak') {
      speakWord(currentContext.word, { audioUrl: currentData?.audioUrl || null });
      return;
    }

    if (action === 'speak-sentence') {
      if (currentContext.sentence) speakSentence(currentContext.sentence);
      return;
    }

    if (action === 'save') {
      await toggleSaveCurrentWord();
      renderPopoverContent(popover);
      if (activeWordEl) positionPopover(popover, activeWordEl);
      return;
    }

    if (action === 'translate-sentence') {
      if (sentenceTranslation) {
        sentenceTranslation = null;
        renderPopoverContent(popover);
        if (activeWordEl) positionPopover(popover, activeWordEl);
        return;
      }
      if (sentenceLoading || !currentContext.sentence) return;
      sentenceLoading = true;
      renderPopoverContent(popover);
      if (activeWordEl) positionPopover(popover, activeWordEl);

      try {
        const res = await translateText(currentContext.sentence, 'en', 'ru');
        sentenceTranslation = res?.translation || 'Перевод недоступен';
      } catch {
        sentenceTranslation = 'Не удалось перевести предложение';
      } finally {
        sentenceLoading = false;
        if (!popover.hidden) {
          renderPopoverContent(popover);
          if (activeWordEl) positionPopover(popover, activeWordEl);
        }
      }
      return;
    }

    if (action === 'open-drawer') {
      activeTab = 'meanings';
      closeWordPopover({ keepHighlight: true });
      openWordDrawer();
    }
  };
}

function renderPopoverSentenceBlock() {
  if (sentenceLoading) {
    return `
      <div class="word-popover__sentence">
        <div class="shimmer" style="height: 15px; width: 100%;"></div>
      </div>
    `;
  }
  if (!sentenceTranslation) return '';
  return `
    <div class="word-popover__sentence">
      <span>${escapeHtml(sentenceTranslation)}</span>
      <button type="button" class="icon-btn icon-btn--sm" data-pop-action="speak-sentence" title="Озвучить предложение" aria-label="Озвучить предложение">
        ${iconSpeaker(14)}
      </button>
    </div>
  `;
}

function positionPopover(popover, anchorEl) {
  const margin = 12;
  const gap = 10;
  const rect = anchorEl.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const anchorCenterX = rect.left + rect.width / 2;
  let left = anchorCenterX - popRect.width / 2;
  left = Math.max(margin, Math.min(left, vw - popRect.width - margin));

  const spaceAbove = rect.top - 64;
  const spaceBelow = vh - rect.bottom;
  let placeAbove = spaceAbove >= popRect.height + gap || (spaceAbove > spaceBelow && spaceBelow < popRect.height + gap);

  let top = placeAbove
    ? rect.top - popRect.height - gap
    : rect.bottom + gap;

  if (top < margin) {
    top = margin;
    placeAbove = false;
  } else if (top + popRect.height > vh - margin) {
    top = Math.max(margin, vh - popRect.height - margin);
  }

  const arrowLeft = Math.max(20, Math.min(popRect.width - 20, anchorCenterX - left));

  popover.classList.toggle('word-popover--above', placeAbove);
  popover.classList.toggle('word-popover--below', !placeAbove);
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
  popover.style.setProperty('--arrow-left', `${Math.round(arrowLeft)}px`);
}

/* =========================================================================
 * Detailed Slide-Over Word Drawer / Mobile Bottom Sheet (`#word-drawer`)
 * ========================================================================= */

/**
 * Open the detailed word drawer directly for any word (e.g. from Vocabulary or Synonym chip).
 */
export async function openWordDrawerForWord(rawWord, opts = {}) {
  const clean = normalizeWord(rawWord);
  if (!clean) return;

  const seq = ++lookupSeq;
  const morph = safeAnalyzeForm(rawWord);

  currentContext = {
    word: String(rawWord).trim(),
    lemma: morph.lemma || clean,
    sentence: String(opts.sentence || '').trim(),
    bookId: opts.bookId || null,
    bookTitle: opts.bookTitle || '',
  };
  currentData = null;
  sentenceTranslation = opts.sentenceTranslation || null;
  sentenceLoading = false;
  isSaved = false;
  savedVocabId = null;
  activeTab = opts.initialTab || 'meanings';
  aiState = { loading: false, data: null, error: null, forWord: '' };

  openWordDrawer();

  try {
    const [lookupResult, existingVocab] = await Promise.all([
      lookupWord(rawWord, currentContext.sentence),
      getVocabByLemma(currentContext.lemma),
    ]);
    if (seq !== lookupSeq) return;

    currentData = enrichLookupData(lookupResult, morph, rawWord);
    currentContext.lemma = currentData.lemma || currentContext.lemma;

    let vocabMatch = existingVocab;
    if (!vocabMatch && currentContext.lemma !== (morph.lemma || clean)) {
      vocabMatch = await getVocabByLemma(currentContext.lemma);
    }
    if (seq !== lookupSeq) return;

    isSaved = Boolean(vocabMatch);
    savedVocabId = vocabMatch?.id || null;

    if (drawerOpen) {
      renderWordDrawer();
    }
  } catch (err) {
    if (seq !== lookupSeq) return;
    console.error('[Folio] Drawer lookup failed:', err);
    currentData = enrichLookupData(null, morph, rawWord);
    if (drawerOpen) renderWordDrawer();
  }
}

function openWordDrawer() {
  const drawer = document.getElementById('word-drawer');
  const backdrop = document.getElementById('word-drawer-backdrop');
  if (!drawer || !backdrop) return;

  drawerOpen = true;
  backdrop.hidden = false;
  drawer.hidden = false;

  renderWordDrawer();

  // Lazily translate context sentence for the drawer card if missing
  if (currentContext.sentence && !sentenceTranslation && !sentenceLoading) {
    const targetSentence = currentContext.sentence;
    const seq = lookupSeq;
    sentenceLoading = true;
    translateText(targetSentence, 'en', 'ru')
      .then((res) => {
        if (seq !== lookupSeq) return;
        sentenceTranslation = res?.translation || null;
        sentenceLoading = false;
        if (drawerOpen && activeTab === 'meanings') {
          const ruEl = document.getElementById('drawer-context-ru');
          if (ruEl && sentenceTranslation) {
            ruEl.textContent = sentenceTranslation;
            ruEl.hidden = false;
          }
        }
      })
      .catch(() => {
        sentenceLoading = false;
      });
  }
}

function renderWordDrawer() {
  const drawer = document.getElementById('word-drawer');
  if (!drawer) return;

  if (!currentData) {
    drawer.innerHTML = `
      <div class="drawer-drag-handle" aria-hidden="true"></div>
      <div class="word-drawer__header">
        <div class="word-drawer__title-row">
          <h2 class="word-drawer__word">${escapeHtml(currentContext.word)}</h2>
          <button type="button" class="icon-btn" data-drawer-action="close" aria-label="Закрыть">
            ${iconClose(20)}
          </button>
        </div>
      </div>
      <div class="word-drawer__body">
        <div class="shimmer" style="height: 24px; width: 60%;"></div>
        <div class="shimmer" style="height: 88px; width: 100%;"></div>
        <div class="shimmer" style="height: 120px; width: 100%;"></div>
      </div>
    `;
    drawer.querySelector('[data-drawer-action="close"]')?.addEventListener('click', closeWordDrawer);
    return;
  }

  const data = currentData;
  const wordDisplay = currentContext.word;
  const lemma = data.lemma || currentContext.lemma;
  const showLemmaArrow = lemma && lemma.toLowerCase() !== normalizeWord(wordDisplay);
  const ipaUS = data.phonetics?.us || data.phonetic || '';
  const ipaUK = data.phonetics?.uk && data.phonetics.uk !== ipaUS ? data.phonetics.uk : '';
  const ipaText = ipaUS && ipaUK ? `US ${ipaUS} · UK ${ipaUK}` : (ipaUS || ipaUK || '');

  drawer.innerHTML = `
    <div class="drawer-drag-handle" aria-hidden="true"></div>

    <div class="word-drawer__header">
      <div class="word-drawer__title-row">
        <h2 class="word-drawer__word">
          ${escapeHtml(wordDisplay)}${showLemmaArrow ? ` <span style="font-weight: 400; font-size: 0.68em; color: var(--ink-muted);">→ ${escapeHtml(lemma)}</span>` : ''}
        </h2>
        <button type="button" class="icon-btn" data-drawer-action="close" aria-label="Закрыть карточку">
          ${iconClose(20)}
        </button>
      </div>

      <div class="word-drawer__lemma-line">
        ${data.formNote ? `<span class="form-badge">${escapeHtml(data.formNote)}</span>` : ''}
        ${ipaText ? `<span class="word-drawer__ipa">${escapeHtml(ipaText)}</span>` : ''}
      </div>

      <div class="word-drawer__quick-tr">${escapeHtml(data.quickTranslation || 'Перевод не найден')}</div>

      <div class="word-drawer__controls">
        <div class="accent-pills">
          <button type="button" class="accent-btn" data-drawer-speak-accent="us" title="Произношение (США)">
            ${iconSpeaker(14)} <span>US</span>
          </button>
          <button type="button" class="accent-btn" data-drawer-speak-accent="uk" title="Произношение (Великобритания)">
            ${iconSpeaker(14)} <span>UK</span>
          </button>
        </div>

        <button type="button" class="drawer-save-btn ${isSaved ? 'is-saved' : ''}" data-drawer-action="save">
          ${iconStar(14, isSaved)}
          <span>${isSaved ? 'В словаре' : 'В словарь'}</span>
        </button>
      </div>
    </div>

    <div class="drawer-tabs" role="tablist">
      <button type="button" class="drawer-tab ${activeTab === 'meanings' ? 'is-active' : ''}" data-drawer-tab="meanings" role="tab">Значения</button>
      <button type="button" class="drawer-tab ${activeTab === 'grammar' ? 'is-active' : ''}" data-drawer-tab="grammar" role="tab">Грамматика и времена</button>
      <button type="button" class="drawer-tab ${activeTab === 'phrasal' ? 'is-active' : ''}" data-drawer-tab="phrasal" role="tab">Фразовые</button>
      <button type="button" class="drawer-tab ${activeTab === 'ai' ? 'is-active' : ''}" data-drawer-tab="ai" role="tab">AI-контекст</button>
    </div>

    <div class="word-drawer__body" id="word-drawer-body">
      ${renderActiveTabHTML(data)}
    </div>
  `;

  bindDrawerEvents(drawer);
}

function renderActiveTabHTML(data) {
  if (activeTab === 'grammar') return renderGrammarTabHTML(data);
  if (activeTab === 'phrasal') return renderPhrasalAndSynonymsTabHTML(data);
  if (activeTab === 'ai') return renderAiTabHTML();
  return renderMeaningsTabHTML(data);
}

/* --- Tab 1: Meanings & Examples --- */

function renderMeaningsTabHTML(data) {
  const parts = [];

  if (currentContext.sentence) {
    parts.push(`
      <section class="context-card">
        <div class="context-card__top">
          <span class="context-card__label">В этой книге${currentContext.bookTitle ? ` · ${escapeHtml(currentContext.bookTitle)}` : ''}</span>
          <button type="button" class="icon-btn icon-btn--sm" data-speak-text="${escapeAttr(currentContext.sentence)}" title="Озвучить предложение" aria-label="Озвучить предложение">
            ${iconSpeaker(14)}
          </button>
        </div>
        <div class="context-card__en">${highlightWordInSentence(currentContext.sentence, currentContext.word)}</div>
        <div class="context-card__ru" id="drawer-context-ru" ${sentenceTranslation ? '' : 'hidden'}>${escapeHtml(sentenceTranslation || '')}</div>
      </section>
    `);
  }

  const renderedExampleEns = new Set();
  const meanings = Array.isArray(data.meanings) ? data.meanings : [];

  if (meanings.length > 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Значения по частям речи</h3>
        ${meanings
          .map((m) => {
            const posRu = m.partOfSpeechRu || mapPosToRussian(m.partOfSpeech);
            const translations = Array.isArray(m.translations) ? m.translations.filter(Boolean) : [];
            const defs = Array.isArray(m.definitions) ? m.definitions.slice(0, 5) : [];

            return `
              <div class="meaning-group">
                <div class="meaning-group__header">
                  <span class="pos-badge">${escapeHtml(posRu)}</span>
                  ${translations.length ? `<span class="meaning-translations">${escapeHtml(translations.slice(0, 6).join(', '))}</span>` : ''}
                </div>
                ${defs.length > 0 ? `
                  <ul class="def-list">
                    ${defs
                      .map((d) => {
                        const exEn = d.exampleEn || d.example || '';
                        const exRu = d.exampleRu || '';
                        if (exEn) renderedExampleEns.add(exEn.trim().toLowerCase());
                        return `
                          <li class="def-item">
                            ${d.en ? `<div class="def-en">${escapeHtml(d.en)}</div>` : ''}
                            ${d.ru ? `<div class="def-ru">${escapeHtml(d.ru)}</div>` : ''}
                            ${exEn ? renderExampleCardHTML(exEn, exRu) : ''}
                          </li>
                        `;
                      })
                      .join('')}
                  </ul>
                ` : ''}
              </div>
            `;
          })
          .join('')}
      </section>
    `);
  } else {
    parts.push(`
      <div class="meaning-group">
        <div class="meaning-group__header">
          <span class="pos-badge">перевод</span>
          <span class="meaning-translations">${escapeHtml(data.quickTranslation || 'Перевод не найден')}</span>
        </div>
      </div>
    `);
  }

  // Extra examples not already shown inside definitions
  const extraExamples = (Array.isArray(data.examples) ? data.examples : []).filter(
    (ex) => ex?.en && !renderedExampleEns.has(ex.en.trim().toLowerCase())
  );

  if (extraExamples.length > 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Примеры употребления</h3>
        ${extraExamples.slice(0, 6).map((ex) => renderExampleCardHTML(ex.en, ex.ru)).join('')}
      </section>
    `);
  }

  return parts.join('');
}

function renderExampleCardHTML(en, ru) {
  return `
    <div class="example-card">
      <div class="example-card__text">
        <div class="example-en">${escapeHtml(en)}</div>
        ${ru ? `<div class="example-ru">${escapeHtml(ru)}</div>` : ''}
      </div>
      <button type="button" class="icon-btn icon-btn--sm" data-speak-text="${escapeAttr(en)}" title="Озвучить пример" aria-label="Озвучить пример">
        ${iconSpeaker(14)}
      </button>
    </div>
  `;
}

/* --- Tab 2: Grammar & 12+4 Tenses --- */

function renderGrammarTabHTML(data) {
  const parts = [];
  const grammar = data.grammar || {};
  const clickedClean = normalizeWord(currentContext.word);

  if (grammar.verb) {
    const v = normalizeVerbGrammar(grammar.verb);
    const cells = [
      { label: 'V1 Base', value: v.base },
      { label: 'V2 Past', value: v.past },
      { label: 'V3 Participle', value: v.participle },
      { label: 'V-ing', value: v.gerund },
      { label: '3rd Person', value: v.thirdPerson },
    ].filter((c) => c.value);

    parts.push(`
      <section class="drawer-section">
        <div class="verb-type-row">
          <h3 class="drawer-section__title">Основные формы глагола</h3>
          <span class="${v.isIrregular ? 'irregular-badge' : 'regular-badge'}">
            ${v.isIrregular ? 'Неправильный глагол' : 'Правильный глагол'}
          </span>
        </div>

        <div class="verb-forms-strip">
          ${cells
            .map((cell) => {
              const vals = String(cell.value).toLowerCase().split('/').map((s) => s.trim());
              const hi = vals.includes(clickedClean);
              return `
                <div class="verb-form-cell ${hi ? 'is-highlight' : ''}">
                  <span class="verb-form-label">${escapeHtml(cell.label)}</span>
                  <span class="verb-form-value">${escapeHtml(cell.value)}</span>
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    `);

    if (v.conjugationPresent.length || v.conjugationPast.length) {
      parts.push(`
        <section class="drawer-section">
          <h3 class="drawer-section__title">Спряжение по лицам</h3>
          <div class="conjugation-grid">
            ${renderConjugationCard('Present Simple', v.conjugationPresent)}
            ${renderConjugationCard('Past Simple', v.conjugationPast)}
          </div>
        </section>
      `);
    }

    if (v.tenses.length > 0) {
      const groups = [
        { key: 'Present', cls: 'present', label: 'Present · Настоящее время' },
        { key: 'Past', cls: 'past', label: 'Past · Прошедшее время' },
        { key: 'Future', cls: 'future', label: 'Future · Будущее время' },
        { key: 'Passive', cls: 'passive', label: 'Passive Voice · Страдательный залог' },
      ];

      parts.push(`
        <section class="drawer-section">
          <h3 class="drawer-section__title">Все времена глагола «${escapeHtml(v.base)}»</h3>
          <div class="tenses-section">
            ${groups
              .map((g) => {
                const rows = v.tenses.filter((t) => String(t.group || '').toLowerCase() === g.key.toLowerCase());
                if (!rows.length) return '';
                return `
                  <div class="tense-group tense-group--${g.cls}">
                    <div class="tense-group__header">
                      <span>${g.label}</span>
                      <span>${rows.length}</span>
                    </div>
                    ${rows
                      .map(
                        (row) => `
                        <div class="tense-row">
                          <div class="tense-row__top">
                            <span class="tense-name">${escapeHtml(row.name)}</span>
                            ${row.formula ? `<span class="tense-formula">${escapeHtml(row.formula)}</span>` : ''}
                          </div>
                          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                            <div class="tense-example">${escapeHtml(row.example)}</div>
                            <button type="button" class="icon-btn icon-btn--sm" data-speak-text="${escapeAttr(row.example)}" title="Озвучить" aria-label="Озвучить пример">
                              ${iconSpeaker(13)}
                            </button>
                          </div>
                          ${row.ru ? `<div class="tense-note">${escapeHtml(row.ru)}</div>` : ''}
                        </div>
                      `
                      )
                      .join('')}
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>
      `);
    }
  }

  if (grammar.noun) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Формы существительного</h3>
        <div class="grammar-cards">
          <div class="grammar-card">
            <span class="grammar-card__label">Единственное число</span>
            <span class="grammar-card__value">${escapeHtml(grammar.noun.singular || data.lemma)}</span>
          </div>
          <div class="grammar-card">
            <span class="grammar-card__label">Множественное число</span>
            <span class="grammar-card__value">${escapeHtml(grammar.noun.plural || '')}</span>
          </div>
        </div>
        ${grammar.noun.note ? `<div class="def-ru">${escapeHtml(grammar.noun.note)}</div>` : ''}
      </section>
    `);
  }

  if (grammar.adjective) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Степени сравнения прилагательного</h3>
        <div class="grammar-cards">
          <div class="grammar-card">
            <span class="grammar-card__label">Базовая</span>
            <span class="grammar-card__value">${escapeHtml(grammar.adjective.base || data.lemma)}</span>
          </div>
          <div class="grammar-card">
            <span class="grammar-card__label">Сравнительная</span>
            <span class="grammar-card__value">${escapeHtml(grammar.adjective.comparative || '')}</span>
          </div>
          <div class="grammar-card">
            <span class="grammar-card__label">Превосходная</span>
            <span class="grammar-card__value">${escapeHtml(grammar.adjective.superlative || '')}</span>
          </div>
        </div>
      </section>
    `);
  }

  if (parts.length === 0) {
    parts.push(`
      <div class="meaning-group">
        <div class="meaning-group__header">
          <span class="pos-badge">${escapeHtml(mapPosToRussian(data.partOfSpeechPrimary || 'word'))}</span>
          <span class="meaning-translations">${escapeHtml(data.lemma || currentContext.word)}</span>
        </div>
        <div class="def-ru">
          ${data.formNote
            ? escapeHtml(data.formNote)
            : 'Для этой части речи неизменяемая форма — таблица времён и степеней сравнения не требуется.'}
        </div>
      </div>
    `);
  }

  return parts.join('');
}

function renderConjugationCard(title, rows) {
  if (!rows.length) return '';
  return `
    <div class="conjugation-card">
      <div class="conjugation-card__title">${escapeHtml(title)}</div>
      ${rows
        .map(
          (r) => `
          <div class="conjugation-row">
            <span class="conjugation-pronoun">${escapeHtml(r.pronoun)}</span>
            <span class="conjugation-verb">${escapeHtml(r.form)}</span>
          </div>
        `
        )
        .join('')}
    </div>
  `;
}

/* --- Tab 3: Phrasal Verbs & Synonyms/Antonyms --- */

function renderPhrasalAndSynonymsTabHTML(data) {
  const parts = [];
  const phrasals = Array.isArray(data.phrasalVerbs) ? data.phrasalVerbs : [];
  const { synonyms, antonyms } = collectSynsAndAnts(data);

  if (phrasals.length > 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Фразовые глаголы</h3>
        <div class="phrasal-list">
          ${phrasals
            .map(
              (pv) => `
              <div class="phrasal-card">
                <div class="phrasal-head">
                  <span class="phrasal-verb">${escapeHtml(pv.phrase)}</span>
                  <button type="button" class="icon-btn icon-btn--sm" data-speak-text="${escapeAttr(pv.phrase)}" title="Озвучить" aria-label="Озвучить фразовый глагол">
                    ${iconSpeaker(14)}
                  </button>
                </div>
                <div class="phrasal-meaning">${escapeHtml(pv.ru || '')}</div>
                ${pv.exampleEn ? renderExampleCardHTML(pv.exampleEn, pv.exampleRu || '') : ''}
              </div>
            `
            )
            .join('')}
        </div>
      </section>
    `);
  }

  if (synonyms.length > 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Синонимы (нажмите для разбора)</h3>
        <div class="chip-list">
          ${synonyms.slice(0, 18).map((s) => `<button type="button" class="syn-chip" data-lookup-word="${escapeAttr(s)}">${escapeHtml(s)}</button>`).join('')}
        </div>
      </section>
    `);
  }

  if (antonyms.length > 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Антонимы</h3>
        <div class="chip-list">
          ${antonyms.slice(0, 14).map((a) => `<button type="button" class="ant-chip" data-lookup-word="${escapeAttr(a)}">${escapeHtml(a)}</button>`).join('')}
        </div>
      </section>
    `);
  }

  if (parts.length === 0) {
    parts.push(`
      <div class="ai-empty-card">
        <div class="ai-empty-card__title">Нет фразовых глаголов и синонимов</div>
        <div class="ai-empty-card__text">Для слова «${escapeHtml(data.lemma || currentContext.word)}» в словаре не найдено устойчивых фразовых сочетаний или синонимов.</div>
      </div>
    `);
  }

  return parts.join('');
}

/* --- Tab 4: Optional AI Context --- */

function renderAiTabHTML() {
  const settings = getSettings();
  const hasAi = settings.aiProvider && settings.aiProvider !== 'none' && Boolean(settings.aiApiKey);

  if (!hasAi) {
    return `
      <div class="ai-empty-card">
        <div class="ai-empty-card__title">AI-разбор в контексте предложения</div>
        <p class="ai-empty-card__text">
          Подключите собственный API-ключ Google Gemini или OpenAI, чтобы получать тонкие смысловые оттенки, разбор роли слова именно в этом предложении книги и дополнительные примеры. Это полностью опционально.
        </p>
        <button type="button" class="btn btn--primary btn--sm" data-drawer-action="open-settings">
          Указать API-ключ в настройках
        </button>
      </div>
    `;
  }

  if (aiState.loading) {
    return `
      <div class="ai-card">
        <div class="shimmer" style="height: 18px; width: 55%;"></div>
        <div class="shimmer" style="height: 54px; width: 100%;"></div>
        <div class="shimmer" style="height: 54px; width: 92%;"></div>
      </div>
    `;
  }

  if (aiState.error) {
    return `
      <div class="ai-empty-card">
        <div class="ai-empty-card__title">Не удалось получить AI-разбор</div>
        <p class="ai-empty-card__text">${escapeHtml(aiState.error)}</p>
        <button type="button" class="btn btn--secondary btn--sm" data-drawer-action="run-ai">Повторить</button>
      </div>
    `;
  }

  if (!aiState.data || aiState.forWord !== currentContext.word) {
    return `
      <div class="ai-empty-card">
        <div class="ai-empty-card__title">Готово к разбору с ${escapeHtml(settings.aiProvider === 'openai' ? 'OpenAI' : 'Gemini')}</div>
        <p class="ai-empty-card__text">
          Разобрать точное значение и грамматическую роль слова «${escapeHtml(currentContext.word)}» в текущем предложении книги.
        </p>
        <button type="button" class="btn btn--primary btn--sm" data-drawer-action="run-ai">
          Объяснить в контексте
        </button>
      </div>
    `;
  }

  const ai = aiState.data;
  const aiExamples = Array.isArray(ai.examples) ? ai.examples : [];

  return `
    <div class="ai-card">
      ${ai.contextualMeaning ? `
        <div class="ai-block">
          <div class="ai-block__label">Значение в этом контексте</div>
          <div class="ai-block__text">${escapeHtml(ai.contextualMeaning)}</div>
        </div>
      ` : ''}
      ${ai.grammarInSentence ? `
        <div class="ai-block">
          <div class="ai-block__label">Грамматическая роль</div>
          <div class="ai-block__text">${escapeHtml(ai.grammarInSentence)}</div>
        </div>
      ` : ''}
      ${ai.nuance ? `
        <div class="ai-block">
          <div class="ai-block__label">Нюансы и оттенки</div>
          <div class="ai-block__text">${escapeHtml(ai.nuance)}</div>
        </div>
      ` : ''}
      ${aiExamples.length > 0 ? `
        <div class="ai-block">
          <div class="ai-block__label">Дополнительные примеры</div>
          ${aiExamples.map((ex) => renderExampleCardHTML(ex.en, ex.ru)).join('')}
        </div>
      ` : ''}
    </div>
  `;
}

async function runAiExplanation() {
  const settings = getSettings();
  const word = currentContext.word;
  const sentence = currentContext.sentence || `Example using the word "${word}".`;
  const seq = lookupSeq;

  aiState = { loading: true, data: null, error: null, forWord: word };
  updateDrawerBodyOnly();

  try {
    const res = await explainWordWithAI(word, sentence, settings);
    if (seq !== lookupSeq) return;
    aiState = { loading: false, data: res, error: null, forWord: word };
  } catch (err) {
    if (seq !== lookupSeq) return;
    aiState = {
      loading: false,
      data: null,
      error: err?.message || 'Ошибка обращения к AI-сервису',
      forWord: word,
    };
  }
  if (drawerOpen && activeTab === 'ai') {
    updateDrawerBodyOnly();
  }
}

function updateDrawerBodyOnly() {
  const body = document.getElementById('word-drawer-body');
  if (body && currentData) {
    body.innerHTML = renderActiveTabHTML(currentData);
  }
}

function bindDrawerEvents(drawer) {
  drawer.onclick = async (e) => {
    const closeBtn = e.target.closest('[data-drawer-action="close"]');
    if (closeBtn) {
      closeWordDrawer();
      return;
    }

    const tabBtn = e.target.closest('[data-drawer-tab]');
    if (tabBtn) {
      const nextTab = tabBtn.dataset.drawerTab;
      if (nextTab && nextTab !== activeTab) {
        activeTab = nextTab;
        drawer.querySelectorAll('[data-drawer-tab]').forEach((b) =>
          b.classList.toggle('is-active', b.dataset.drawerTab === activeTab)
        );
        updateDrawerBodyOnly();
        // Auto-trigger AI explanation if key is configured and not yet fetched
        if (activeTab === 'ai') {
          const s = getSettings();
          if (s.aiProvider !== 'none' && s.aiApiKey && aiState.forWord !== currentContext.word && !aiState.loading) {
            runAiExplanation();
          }
        }
      }
      return;
    }

    const accentBtn = e.target.closest('[data-drawer-speak-accent]');
    if (accentBtn) {
      const accent = accentBtn.dataset.drawerSpeakAccent;
      const accentAudio =
        currentData?.audioUrls?.[accent] ||
        (accent === getSettings().accent ? currentData?.audioUrl || null : null);
      speakWord(currentContext.word, {
        accent,
        audioUrl: accentAudio,
      });
      return;
    }

    const speakTextBtn = e.target.closest('[data-speak-text]');
    if (speakTextBtn) {
      const text = speakTextBtn.dataset.speakText;
      if (text) speakSentence(text);
      return;
    }

    const saveBtn = e.target.closest('[data-drawer-action="save"]');
    if (saveBtn) {
      await toggleSaveCurrentWord();
      saveBtn.classList.toggle('is-saved', isSaved);
      saveBtn.innerHTML = `${iconStar(14, isSaved)}<span>${isSaved ? 'В словаре' : 'В словарь'}</span>`;
      return;
    }

    const lookupChip = e.target.closest('[data-lookup-word]');
    if (lookupChip) {
      const nextWord = lookupChip.dataset.lookupWord;
      if (nextWord) {
        openWordDrawerForWord(nextWord, {
          bookId: currentContext.bookId,
          bookTitle: currentContext.bookTitle,
          initialTab: 'meanings',
        });
      }
      return;
    }

    const settingsBtn = e.target.closest('[data-drawer-action="open-settings"]');
    if (settingsBtn) {
      uiCallbacks.onOpenSettings();
      return;
    }

    const runAiBtn = e.target.closest('[data-drawer-action="run-ai"]');
    if (runAiBtn) {
      runAiExplanation();
    }
  };
}

/* =========================================================================
 * Save / Remove Vocabulary Toggle
 * ========================================================================= */

async function toggleSaveCurrentWord() {
  if (!currentData) return;

  if (isSaved && savedVocabId) {
    try {
      await deleteVocabItem(savedVocabId);
      isSaved = false;
      savedVocabId = null;
      showToast('Слово удалено из словаря', 'info');
    } catch {
      showToast('Не удалось удалить слово', 'error');
    }
    return;
  }

  try {
    const lemma = currentData.lemma || currentContext.lemma || normalizeWord(currentContext.word);
    const forms = [normalizeWord(currentContext.word), lemma];
    const vg = currentData.grammar?.verb;
    if (vg) {
      for (const f of [vg.base, vg.past, vg.participle, vg.gerund, vg.thirdPerson]) {
        if (f) {
          String(f)
            .split('/')
            .forEach((part) => forms.push(part.trim().toLowerCase()));
        }
      }
    }

    const saved = await saveVocabItem({
      word: currentContext.word,
      lemma,
      forms,
      translation: currentData.quickTranslation || '',
      phonetic: currentData.phonetic || currentData.phonetics?.us || '',
      audioUrl: currentData.audioUrl || null,
      partOfSpeech: currentData.partOfSpeechPrimary || currentData.meanings?.[0]?.partOfSpeech || '',
      formNote: currentData.formNote || '',
      contextSentence: currentContext.sentence || '',
      contextTranslation: sentenceTranslation || '',
      bookId: currentContext.bookId,
      bookTitle: currentContext.bookTitle,
      examples: (currentData.examples || []).slice(0, 3),
    });

    isSaved = true;
    savedVocabId = saved.id;
    showToast(`«${currentContext.word}» добавлено в словарь`, 'success');
  } catch (err) {
    console.error('[Folio] Save vocab failed:', err);
    showToast('Не удалось сохранить слово', 'error');
  }
}

/* =========================================================================
 * Linguistic Normalization Helpers (defensive against backend/client shapes)
 * ========================================================================= */

function safeAnalyzeForm(rawWord) {
  try {
    return analyzeWordForm(rawWord) || { original: rawWord, clean: normalizeWord(rawWord), lemma: normalizeWord(rawWord) };
  } catch {
    const clean = normalizeWord(rawWord);
    return { original: rawWord, clean, lemma: clean };
  }
}

function enrichLookupData(result, morph, rawWord) {
  const base = result && typeof result === 'object' ? { ...result } : {};
  const lemma = base.lemma || morph.lemma || normalizeWord(rawWord);
  base.lemma = lemma;
  if (!base.formNote && morph.formNote) {
    base.formNote = morph.formNote;
  }

  const meanings = Array.isArray(base.meanings) ? base.meanings : [];
  const posList = meanings.map((m) => String(m.partOfSpeech || '').toLowerCase());
  const isVerb = posList.includes('verb') || morph.posHint === 'verb';
  const isNoun = posList.includes('noun') || morph.posHint === 'noun';
  const isAdj = posList.includes('adjective') || morph.posHint === 'adjective';

  base.grammar = { ...(base.grammar || {}) };
  if (isVerb && !base.grammar.verb) {
    try {
      base.grammar.verb = buildVerbGrammar(lemma);
    } catch {
      // ignore
    }
  }
  if (isNoun && !base.grammar.noun) {
    try {
      base.grammar.noun = buildNounGrammar(lemma);
    } catch {
      // ignore
    }
  }
  if (isAdj && !base.grammar.adjective) {
    try {
      base.grammar.adjective = buildAdjectiveGrammar(lemma);
    } catch {
      // ignore
    }
  }

  if (!Array.isArray(base.phrasalVerbs) || base.phrasalVerbs.length === 0) {
    try {
      base.phrasalVerbs = getPhrasalVerbs(lemma) || [];
    } catch {
      base.phrasalVerbs = [];
    }
  }

  return base;
}

function normalizeVerbGrammar(v) {
  const forms = v.forms || v;
  const toRowArray = (conj) => {
    if (Array.isArray(conj)) {
      return conj.map((item) => ({
        pronoun: item.pronoun || item.subject || item[0] || '',
        form: item.form || item.verb || item.value || item[1] || '',
      }));
    }
    if (conj && typeof conj === 'object') {
      return Object.entries(conj).map(([pronoun, form]) => ({ pronoun, form: String(form) }));
    }
    return [];
  };

  return {
    base: forms.base || forms.v1 || v.base || '',
    past: forms.past || forms.v2 || v.past || '',
    participle: forms.participle || forms.v3 || v.participle || '',
    gerund: forms.gerund || forms.ing || v.gerund || '',
    thirdPerson: forms.thirdPerson || forms.s || v.thirdPerson || '',
    isIrregular: Boolean(v.isIrregular),
    conjugationPresent: toRowArray(v.conjugationPresent),
    conjugationPast: toRowArray(v.conjugationPast),
    tenses: Array.isArray(v.tenses) ? v.tenses : [],
  };
}

function collectAltTranslations(data, quickTr) {
  const primaryNorm = String(quickTr || '').trim().toLowerCase();
  const seen = new Set([primaryNorm]);
  const out = [];

  for (const m of data.meanings || []) {
    for (const tr of m.translations || []) {
      const clean = String(tr || '').trim();
      const lower = clean.toLowerCase();
      if (clean && !seen.has(lower)) {
        seen.add(lower);
        out.push(clean);
        if (out.length >= 3) return out;
      }
    }
  }
  return out;
}

function collectSynsAndAnts(data) {
  const synSet = new Set();
  const antSet = new Set();
  const selfWord = normalizeWord(currentContext.word);
  const selfLemma = normalizeWord(data.lemma);

  const pushUnique = (set, list) => {
    for (const item of list || []) {
      const w = String(item || '').trim();
      const l = w.toLowerCase();
      if (w && l !== selfWord && l !== selfLemma) {
        set.add(w);
      }
    }
  };

  pushUnique(synSet, data.synonyms);
  pushUnique(antSet, data.antonyms);
  for (const m of data.meanings || []) {
    pushUnique(synSet, m.synonyms);
    pushUnique(antSet, m.antonyms);
  }

  return {
    synonyms: Array.from(synSet),
    antonyms: Array.from(antSet),
  };
}

function mapPosToRussian(pos) {
  const map = {
    noun: 'существительное',
    verb: 'глагол',
    adjective: 'прилагательное',
    adverb: 'наречие',
    pronoun: 'местоимение',
    preposition: 'предлог',
    conjunction: 'союз',
    interjection: 'междометие',
    exclamation: 'междометие',
    determiner: 'определитель',
    article: 'артикль',
    numeral: 'числительное',
    phrase: 'фраза',
  };
  const key = String(pos || '').toLowerCase().trim();
  return map[key] || key || 'слово';
}

function highlightWordInSentence(sentence, targetWord) {
  const safeSentence = escapeHtml(sentence);
  const cleanTarget = String(targetWord || '').trim();
  if (!cleanTarget) return safeSentence;

  const escapedRegex = escapeHtml(cleanTarget).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    const re = new RegExp(`(${escapedRegex})`, 'i');
    return safeSentence.replace(re, '<mark>$1</mark>');
  } catch {
    return safeSentence;
  }
}

/* =========================================================================
 * SVG Icons & HTML Escaping
 * ========================================================================= */

function iconSpeaker(size = 16) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
    </svg>
  `;
}

function iconStar(size = 16, filled = false) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
    </svg>
  `;
}

function iconClose(size = 20) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <line x1="18" y1="6" x2="6" y2="18"/>
      <line x1="6" y1="6" x2="18" y2="18"/>
    </svg>
  `;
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
