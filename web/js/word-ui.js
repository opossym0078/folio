/**
 * Folio — Instant 0ms Translation & 3-Click In-Place Expanding Word Popover (`#word-popover`)
 *
 * State machine on any book word element:
 *  - Click 1 on word X: synchronously speaks X (0ms) + instant compact popover via offline quick-dict,
 *    while preloading full dictionary/examples/audio in the background.
 *  - Click 2 on SAME word X (or clicking "Подробнее ↓" / translation area): expands `#word-popover`
 *    in-place right next to word X with 4 tabs (Значения, Грамматика, Фразовые, AI-контекст).
 *  - Click 3 on SAME word X: closes `#word-popover` cleanly.
 *  - Centered mode (`openWordDrawer`) opens expanded `#word-popover` centered with `#word-popover-backdrop`
 *    for Personal Vocabulary & clickable synonym inspection.
 */

import { getSettings, isBackendOnline, getBackendFeatures } from './config.js';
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
  getQuickWordSync,
  fetchQuickTranslationFast,
  lookupWord,
  translateText,
  explainWordWithAI,
} from './translate-api.js';
import { speakWord, speakSentence } from './tts.js';
import { showToast, openSettingsModal } from './app.js';

let initialized = false;
let activeAnchorEl = null;
let activeState = 'closed'; // 'closed' | 'compact' | 'expanded'
let isCenteredMode = false;

let currentContext = {
  word: '',
  lemma: '',
  sentence: '',
  bookId: null,
  bookTitle: '',
};
let activeWordData = null;
let activeDetailPromise = null;
let activeDetailsLoaded = false;
let quickLoading = false;

let sentenceTranslation = null;
let sentenceLoading = false;
let isSaved = false;
let savedVocabId = null;
let activeTab = 'meanings';
let activeTenseFilter = 'core';
let aiState = { loading: false, data: null, error: null, forKey: '' };
const aiSessionCache = new Map();
let lookupSeq = 0;
let activePopAnim = null;

const CORE_TENSE_NAMES = new Set([
  'present simple',
  'present continuous',
  'past simple',
  'past continuous',
  'present perfect',
  'future simple',
]);

let uiCallbacks = {
  onOpenSettings: (tab) => openSettingsModal(tab),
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
    if (!popover || popover.hidden) return;
    if (popover.contains(e.target)) return;
    // Allow Click 2 / Click 3 on the same word (or Click 1 on another word) to reach reader-view click handler
    if (!isCenteredMode && e.target.closest('.w')) return;
    closeWordPopover();
  });

  document.getElementById('word-popover-backdrop')?.addEventListener('click', () => {
    closeWordPopover();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeState !== 'closed') {
      closeWordPopover();
    }
  });

  window.addEventListener('resize', () => {
    const popover = document.getElementById('word-popover');
    if (
      popover &&
      !popover.hidden &&
      !isCenteredMode &&
      activeAnchorEl &&
      document.body.contains(activeAnchorEl)
    ) {
      positionPopover(popover, activeAnchorEl, activeState === 'expanded');
    }
  }, { passive: true });
}

export function clearActiveWordHighlight() {
  if (activeAnchorEl) {
    activeAnchorEl.classList.remove('w--active');
    activeAnchorEl = null;
  }
  document.querySelectorAll('.w--active').forEach((el) => el.classList.remove('w--active'));
}

function cancelPopoverAnim() {
  if (activePopAnim) {
    try {
      activePopAnim.cancel();
    } catch {
      // Ignore already finished/cancelled animations
    }
    activePopAnim = null;
  }
}

function shouldAnimatePopover(popover) {
  if (!popover || typeof popover.animate !== 'function') return false;
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch {
    // ignore
  }
  return true;
}

function animatePopoverOpen(popover, placeAbove = true) {
  cancelPopoverAnim();
  if (!shouldAnimatePopover(popover)) return;

  const dy = placeAbove ? 7 : -7;
  popover.style.transformOrigin = placeAbove ? 'center bottom' : 'center top';
  const anim = popover.animate(
    [
      { opacity: 0, transform: `translate3d(0, ${dy}px, 0) scale(0.965)` },
      { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
    ],
    { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
  );
  activePopAnim = anim;
  anim.onfinish = () => {
    if (activePopAnim === anim) activePopAnim = null;
  };
  anim.oncancel = () => {
    if (activePopAnim === anim) activePopAnim = null;
  };
}

function animatePopoverMorph(popover, beforeRect, afterRect) {
  cancelPopoverAnim();
  if (!shouldAnimatePopover(popover)) return;
  if (!beforeRect || !afterRect || beforeRect.width <= 0 || afterRect.width <= 0) return;

  const rawDx = (beforeRect.left + beforeRect.width / 2) - (afterRect.left + afterRect.width / 2);
  const rawDy = (beforeRect.top + beforeRect.height / 2) - (afterRect.top + afterRect.height / 2);
  const dx = Math.max(-44, Math.min(44, rawDx * 0.55));
  const dy = Math.max(-36, Math.min(36, rawDy * 0.55));
  const isExpanding = afterRect.width >= beforeRect.width;
  const startScale = isExpanding ? 0.93 : 1.04;

  popover.style.transformOrigin = 'center center';
  const anim = popover.animate(
    [
      { opacity: 0.55, transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${startScale})` },
      { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
    ],
    { duration: 250, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
  );
  activePopAnim = anim;
  anim.onfinish = () => {
    if (activePopAnim === anim) activePopAnim = null;
  };
  anim.oncancel = () => {
    if (activePopAnim === anim) activePopAnim = null;
  };
}

export function closeWordPopover() {
  lookupSeq += 1;
  activeState = 'closed';
  isCenteredMode = false;
  activeDetailPromise = null;

  const popover = document.getElementById('word-popover');
  const backdrop = document.getElementById('word-popover-backdrop');
  cancelPopoverAnim();
  if (popover) {
    popover.hidden = true;
    popover.classList.remove('word-popover--expanded', 'word-popover--centered', 'word-popover--above', 'word-popover--below');
    popover.style.removeProperty('--exp-width');
    popover.style.left = '';
    popover.style.top = '';
    popover.style.transformOrigin = '';
    popover.innerHTML = '';
  }
  if (backdrop) {
    backdrop.hidden = true;
  }
  clearActiveWordHighlight();
}

export function closeWordDrawer() {
  closeWordPopover();
}

export function closeAllWordOverlays() {
  closeWordPopover();
}

/* =========================================================================
 * 3-Click Instant Popover Entry Point (`openWordPopover`)
 * ========================================================================= */

export function openWordPopover(wordEl, rawWord, sentence = '', book = null) {
  const popover = document.getElementById('word-popover');
  if (!popover || !wordEl) return;

  // --- CLICK 2 / CLICK 3 on the SAME word element ---
  if (wordEl === activeAnchorEl && !isCenteredMode) {
    if (activeState === 'compact') {
      expandCurrentPopover();
      return;
    }
    if (activeState === 'expanded') {
      closeWordPopover();
      return;
    }
  }

  // --- CLICK 1 on word X (or switching from word A to word B) ---
  const clean = normalizeWord(rawWord);
  if (!clean) return;

  // 1) IMMEDIATELY & SYNCHRONOUSLY pronounce the word (0ms, preserves user gesture!)
  const settings = getSettings();
  if (settings.autoSpeak) {
    speakWord(clean).catch(() => {});
  }

  clearActiveWordHighlight();
  activeAnchorEl = wordEl;
  activeAnchorEl.classList.add('w--active');

  const seq = ++lookupSeq;
  const morph = safeAnalyzeForm(rawWord);

  activeState = 'compact';
  isCenteredMode = false;
  activeTab = 'meanings';
  activeTenseFilter = 'core';
  sentenceTranslation = null;
  sentenceLoading = false;
  isSaved = false;
  savedVocabId = null;
  aiState = { loading: false, data: null, error: null, forKey: '' };

  currentContext = {
    word: String(rawWord).trim(),
    lemma: morph.lemma || clean,
    sentence: String(sentence || '').trim(),
    bookId: book?.id || null,
    bookTitle: book?.title || '',
  };

  // Hide backdrop, cancel any prior animation so new word snaps cleanly, ensure compact classes
  const backdrop = document.getElementById('word-popover-backdrop');
  if (backdrop) backdrop.hidden = true;
  cancelPopoverAnim();
  popover.classList.remove('word-popover--expanded', 'word-popover--centered');
  popover.style.removeProperty('--exp-width');

  // 2) Synchronous 0ms lookup from RAM / offline quick-dict.json!
  const quickSync = safeQuickWordSync(rawWord);
  const quickSyncHasIpa = Boolean(
    quickSync && (quickSync.phonetic || quickSync.phonetics?.us || quickSync.phonetics?.uk)
  );
  const hasQuickComplete = Boolean(
    quickSync && (quickSync.hasCompleteQuick || (quickSync.quickTranslation && quickSyncHasIpa))
  );

  if (hasQuickComplete) {
    activeWordData = enrichLookupData(quickSync, morph, rawWord);
    activeDetailsLoaded = Boolean(quickSync.detailsLoaded);
    quickLoading = false;
  } else {
    activeWordData = enrichLookupData(
      { quickTranslation: '', quickAlts: [], phonetic: '', isInstant: false, detailsLoaded: false },
      morph,
      rawWord
    );
    activeDetailsLoaded = false;
    quickLoading = true;
  }
  currentContext.lemma = activeWordData.lemma || currentContext.lemma;

  // Render compact popover IMMEDIATELY (0ms!) and animate GPU open cleanly
  renderCompactPopover(popover);
  popover.hidden = false;
  const openPos = positionPopover(popover, wordEl, false);
  animatePopoverOpen(popover, openPos ? openPos.placeAbove : true);

  // Fast complete fallback (~160ms parallel Google + Datamuse) ONLY when word lacked translation or IPA in RAM
  if (quickLoading) {
    fetchQuickTranslationFast(rawWord)
      .then((fastRes) => {
        if (seq !== lookupSeq) return;
        quickLoading = false;
        const fastObj = fastRes && typeof fastRes === 'object' ? fastRes : { translation: String(fastRes || '') };
        const fastTr = String(fastObj.translation || '').trim() || String(quickSync?.quickTranslation || '').trim();
        const fastAlts = Array.isArray(fastObj.alts) && fastObj.alts.length > 0
          ? fastObj.alts.filter(Boolean)
          : (Array.isArray(quickSync?.quickAlts) ? quickSync.quickAlts.filter(Boolean) : []);
        const fastIpa = String(fastObj.ipa || '').trim() || String(quickSync?.phonetic || '').trim();
        const fastGloss = String(fastObj.shortGloss || '').trim() || String(quickSync?.shortGloss || '').trim();
        const fastProper = Boolean(fastObj.isProperName || quickSync?.isProperName);

        if (fastTr && !activeWordData.quickTranslation) {
          activeWordData.quickTranslation = fastTr;
        }
        if (fastAlts.length > 0 && (!Array.isArray(activeWordData.quickAlts) || activeWordData.quickAlts.length === 0)) {
          activeWordData.quickAlts = fastAlts;
        }
        if (fastIpa && !activeWordData.phonetic) {
          activeWordData.phonetic = fastIpa;
          activeWordData.phonetics = {
            ...(activeWordData.phonetics || {}),
            us: activeWordData.phonetics?.us || fastIpa,
          };
        }
        if (fastGloss && !activeWordData.shortGloss) {
          activeWordData.shortGloss = fastGloss;
        }
        if (fastProper && !activeWordData.isProperName) {
          activeWordData.isProperName = true;
        }

        if (activeState === 'compact' && !popover.hidden) {
          renderCompactPopover(popover);
          positionPopover(popover, wordEl, false);
        } else if (activeState === 'expanded' && !popover.hidden) {
          updateExpandedInPlace(popover);
        }
      })
      .catch(() => {
        if (seq !== lookupSeq) return;
        quickLoading = false;
        if (quickSync?.quickTranslation && !activeWordData.quickTranslation) {
          activeWordData = enrichLookupData(quickSync, morph, rawWord);
        }
        if (activeState === 'compact' && !popover.hidden) {
          renderCompactPopover(popover);
          positionPopover(popover, wordEl, false);
        }
      });
  }

  // Check saved status in IndexedDB asynchronously
  getVocabByLemma(currentContext.lemma)
    .then((vocabMatch) => {
      if (seq !== lookupSeq) return;
      isSaved = Boolean(vocabMatch);
      savedVocabId = vocabMatch?.id || null;
      syncSavedButtonsInPopover(popover);
    })
    .catch(() => {});

  // 3) Simultaneously preload full definitions, EN+RU examples & native audio in background for Click 2!
  activeDetailPromise = lookupWord(rawWord, currentContext.sentence)
    .then(async (fullResult) => {
      if (seq !== lookupSeq) return null;

      const prevData = activeWordData || {};
      const prevQuick = prevData.quickTranslation || '';
      const prevQuickAlts = Array.isArray(prevData.quickAlts) ? prevData.quickAlts : [];
      const hadQuickTranslation = Boolean(prevQuick);
      const hadQuickAlts = collectAltTranslations(prevData, prevQuick).length > 0;
      const hadIpa = Boolean(prevData.phonetic || prevData.phonetics?.us || prevData.phonetics?.uk);
      const hadGloss = Boolean(prevData.shortGloss);
      const hadProper = Boolean(prevData.isProperName);

      const merged = enrichLookupData(fullResult, morph, rawWord);
      // Preserve displayed instant translation & alts so compact card never jumps/changes mid-read
      if (prevQuick) {
        merged.quickTranslation = prevQuick;
      }
      if (prevQuickAlts.length > 0) {
        merged.quickAlts = prevQuickAlts;
      }
      if (!merged.shortGloss && prevData.shortGloss) {
        merged.shortGloss = prevData.shortGloss;
      }
      if (!merged.isProperName && prevData.isProperName) {
        merged.isProperName = prevData.isProperName;
      }
      activeWordData = merged;
      activeDetailsLoaded = true;
      quickLoading = false;

      if (merged.lemma && merged.lemma !== currentContext.lemma) {
        currentContext.lemma = merged.lemma;
        const vocabMatch = await getVocabByLemma(merged.lemma).catch(() => null);
        if (seq !== lookupSeq) return null;
        if (vocabMatch) {
          isSaved = true;
          savedVocabId = vocabMatch.id;
        }
      }

      if (activeState === 'compact' && !popover.hidden) {
        if (!hadQuickTranslation) {
          renderCompactPopover(popover);
          if (activeAnchorEl) positionPopover(popover, activeAnchorEl, false);
        } else {
          // Rock-steady compact card: NEVER re-render/jump translation or alts once displayed.
          // Only silently patch missing gloss/proper badge if card had NEITHER alts NOR gloss.
          syncSavedButtonsInPopover(popover);
          let patchedLayout = false;
          if (!hadIpa) {
            const nextIpa = activeWordData.phonetic || activeWordData.phonetics?.us || activeWordData.phonetics?.uk || '';
            if (nextIpa) {
              const titleGroup = popover.querySelector('.word-popover__title-group');
              let ipaEl = titleGroup?.querySelector('.word-popover__ipa');
              if (!ipaEl && titleGroup) {
                ipaEl = document.createElement('div');
                ipaEl.className = 'word-popover__ipa';
                titleGroup.appendChild(ipaEl);
                patchedLayout = true;
              }
              if (ipaEl) ipaEl.textContent = nextIpa;
            }
          }
          if (!hadProper && activeWordData.isProperName && !hadQuickAlts) {
            const headerEl = popover.querySelector('.word-popover__header');
            if (headerEl && !popover.querySelector('.word-popover__proper-badge')) {
              const badge = document.createElement('span');
              badge.className = 'word-popover__proper-badge';
              badge.textContent = 'Имя собственное';
              headerEl.insertAdjacentElement('afterend', badge);
              patchedLayout = true;
            }
          }
          if (!hadQuickAlts && !hadGloss && activeWordData.shortGloss) {
            const bodyEl = popover.querySelector('.word-popover__body');
            if (bodyEl && !bodyEl.querySelector('.word-popover__gloss') && !bodyEl.querySelector('.word-popover__alt')) {
              const glossEl = document.createElement('div');
              glossEl.className = 'word-popover__gloss';
              glossEl.textContent = activeWordData.shortGloss;
              bodyEl.appendChild(glossEl);
              patchedLayout = true;
            }
          }
          if (patchedLayout && activeAnchorEl) {
            positionPopover(popover, activeAnchorEl, false);
          }
        }
      } else if (activeState === 'expanded' && !popover.hidden) {
        updateExpandedInPlace(popover);
      }
      return activeWordData;
    })
    .catch(() => {
      if (seq !== lookupSeq) return null;
      activeDetailsLoaded = true;
      quickLoading = false;
      if (activeState === 'compact' && !popover.hidden) {
        renderCompactPopover(popover);
      } else if (activeState === 'expanded' && !popover.hidden) {
        updateExpandedBodyOnly();
      }
      return activeWordData;
    });
}

/* =========================================================================
 * Centered Detailed Popover (for Vocabulary View & Synonym Chips)
 * ========================================================================= */

export async function openWordDrawer(rawWord, opts = {}) {
  const popover = document.getElementById('word-popover');
  const backdrop = document.getElementById('word-popover-backdrop');
  if (!popover) return;

  const clean = normalizeWord(rawWord);
  if (!clean) return;

  const keepAnchor = Boolean(opts.keepAnchor && activeAnchorEl && !isCenteredMode);
  if (!keepAnchor) {
    clearActiveWordHighlight();
    isCenteredMode = true;
  }

  const seq = ++lookupSeq;
  const morph = safeAnalyzeForm(rawWord);

  activeState = 'expanded';
  activeTab = opts.initialTab || 'meanings';
  activeTenseFilter = 'core';
  sentenceTranslation = opts.sentenceTranslation || null;
  sentenceLoading = false;
  isSaved = false;
  savedVocabId = null;
  aiState = { loading: false, data: null, error: null, forKey: '' };

  currentContext = {
    word: String(rawWord).trim(),
    lemma: morph.lemma || clean,
    sentence: String(opts.sentence || '').trim(),
    bookId: opts.bookId || null,
    bookTitle: opts.bookTitle || '',
  };

  const quickSync = safeQuickWordSync(rawWord);
  activeWordData = enrichLookupData(quickSync || {}, morph, rawWord);
  activeDetailsLoaded = Boolean(quickSync?.detailsLoaded);
  currentContext.lemma = activeWordData.lemma || currentContext.lemma;

  popover.classList.add('word-popover--expanded');
  popover.classList.toggle('word-popover--centered', isCenteredMode);
  if (isCenteredMode) {
    popover.style.left = '';
    popover.style.top = '';
    if (backdrop) backdrop.hidden = false;
  } else if (backdrop) {
    backdrop.hidden = true;
  }

  renderExpandedPopover(popover);
  popover.hidden = false;
  if (!isCenteredMode && activeAnchorEl) {
    positionPopover(popover, activeAnchorEl, true);
  }

  lazyTranslateContextSentence(seq);
  maybePreloadAiInBackground();

  try {
    const [fullResult, vocabMatch] = await Promise.all([
      lookupWord(rawWord, currentContext.sentence),
      getVocabByLemma(currentContext.lemma),
    ]);
    if (seq !== lookupSeq) return;

    const prevQuick = activeWordData?.quickTranslation || '';
    activeWordData = enrichLookupData(fullResult, morph, rawWord);
    if (!activeWordData.quickTranslation && prevQuick) {
      activeWordData.quickTranslation = prevQuick;
    }
    activeDetailsLoaded = true;

    let match = vocabMatch;
    if (!match && activeWordData.lemma && activeWordData.lemma !== currentContext.lemma) {
      currentContext.lemma = activeWordData.lemma;
      match = await getVocabByLemma(activeWordData.lemma).catch(() => null);
    }
    if (seq !== lookupSeq) return;

    isSaved = Boolean(match);
    savedVocabId = match?.id || null;

    if (activeState === 'expanded' && !popover.hidden) {
      updateExpandedInPlace(popover);
    }
  } catch {
    if (seq !== lookupSeq) return;
    activeDetailsLoaded = true;
    if (activeState === 'expanded' && !popover.hidden) {
      updateExpandedInPlace(popover);
    }
  }
}

export { openWordDrawer as openWordDrawerForWord };

/* =========================================================================
 * Expand / Collapse GPU Transitions
 * ========================================================================= */

function capturePopoverBox(popover) {
  cancelPopoverAnim();
  const rect = popover.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: popover.offsetWidth || rect.width,
    height: popover.offsetHeight || rect.height,
  };
}

function expandCurrentPopover() {
  const popover = document.getElementById('word-popover');
  if (!popover || !activeWordData) return;

  const beforeRect = capturePopoverBox(popover);

  activeState = 'expanded';
  activeTab = 'meanings';
  popover.classList.add('word-popover--expanded');
  popover.classList.remove('word-popover--centered');

  renderExpandedPopover(popover);
  const afterPos = activeAnchorEl ? positionPopover(popover, activeAnchorEl, true) : null;
  if (afterPos) {
    animatePopoverMorph(popover, beforeRect, afterPos);
  } else if (window.innerWidth <= 600) {
    animatePopoverOpen(popover, true);
  }

  lazyTranslateContextSentence(lookupSeq);
  maybePreloadAiInBackground();
}

function maybePreloadAiInBackground() {
  if (!hasAiConfigured()) return;
  const aiKey = getCurrentAiKey();
  if (
    aiSessionCache.has(aiKey) ||
    (aiState.data && aiState.forKey === aiKey) ||
    (aiState.loading && aiState.forKey === aiKey)
  ) {
    return;
  }
  runAiExplanation({ background: true });
}

function collapseCurrentPopover() {
  const popover = document.getElementById('word-popover');
  if (!popover || isCenteredMode || !activeAnchorEl) {
    closeWordPopover();
    return;
  }

  const beforeRect = capturePopoverBox(popover);

  activeState = 'compact';
  popover.classList.remove('word-popover--expanded', 'word-popover--centered');
  popover.style.removeProperty('--exp-width');
  renderCompactPopover(popover);
  const afterPos = positionPopover(popover, activeAnchorEl, false);
  if (afterPos) {
    animatePopoverMorph(popover, beforeRect, afterPos);
  }
}

function lazyTranslateContextSentence(seq) {
  if (!currentContext.sentence || sentenceTranslation || sentenceLoading) return;
  const targetSentence = currentContext.sentence;
  sentenceLoading = true;

  translateText(targetSentence, 'en', 'ru')
    .then((res) => {
      if (seq !== lookupSeq) return;
      sentenceTranslation = res?.translation || null;
      sentenceLoading = false;
      if (activeState === 'expanded' && activeTab === 'meanings') {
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

/* =========================================================================
 * Compact Popover Rendering
 * ========================================================================= */

function renderCompactPopover(popover) {
  const data = activeWordData || {};
  const ipa = data.phonetic || data.phonetics?.us || data.phonetics?.uk || '';
  const quickTr = data.quickTranslation || '';
  const altTranslations = quickTr ? collectAltTranslations(data, quickTr) : [];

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

    ${data.isProperName ? `<span class="word-popover__proper-badge">Имя собственное</span>` : ''}
    ${data.formNote ? `<div class="word-popover__form-note">${escapeHtml(data.formNote)}</div>` : ''}

    <div class="word-popover__body" data-pop-action="expand" title="Нажмите ещё раз на слово или сюда для подробного разбора">
      ${quickTr
        ? `<div class="word-popover__translation">${escapeHtml(quickTr)}</div>`
        : quickLoading
          ? `<div class="word-popover__inline-loading"><span class="inline-spinner" aria-hidden="true"></span><span>Переводим...</span></div>`
          : `<div class="word-popover__translation">Перевод не найден</div>`}
      ${altTranslations.length > 0
        ? `<div class="word-popover__alt">${escapeHtml(altTranslations.join(', '))}</div>`
        : data.shortGloss
          ? `<div class="word-popover__gloss">${escapeHtml(data.shortGloss)}</div>`
          : ''}
    </div>

    ${renderPopoverSentenceBlock()}

    <div class="word-popover__footer">
      ${currentContext.sentence
        ? `<button type="button" class="pop-sentence-btn" data-pop-action="translate-sentence">
             ${sentenceTranslation ? 'Скрыть перевод' : 'Перевести предложение'}
           </button>`
        : `<span></span>`}
      <button type="button" class="pop-more-btn" data-pop-action="expand">
        Подробнее ↓
      </button>
    </div>
  `;

  bindPopoverEvents(popover);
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

/* =========================================================================
 * Smart Adaptive Tabs & Content-Adaptive Width (480px..590px)
 * ========================================================================= */

function getVisibleTabs(data) {
  const tabs = [{ id: 'meanings', label: 'Значения' }];
  const g = data?.grammar || {};
  const hasGrammar = Boolean(g.verb || g.noun || g.adjective || data?.formNote);
  if (hasGrammar) {
    tabs.push({ id: 'grammar', label: 'Грамматика' });
  }
  const pvCount = Array.isArray(data?.phrasalVerbs) ? data.phrasalVerbs.length : 0;
  if (pvCount > 0) {
    tabs.push({ id: 'phrasal', label: 'Фразовые', count: pvCount });
  }
  tabs.push({ id: 'ai', label: '✦ AI' });
  return tabs;
}

function isVerbPrimaryForData(data) {
  const primaryPos = String(
    data?.partOfSpeechPrimary || data?.meanings?.[0]?.partOfSpeech || ''
  ).toLowerCase();
  return (
    primaryPos === 'verb' ||
    data?.posHint === 'verb' ||
    Boolean(data?.isIrregular && (!primaryPos || primaryPos === 'verb'))
  );
}

function computeWordExpandedWidth(data) {
  if (data?.grammar?.verb) {
    const v = normalizeVerbGrammar(data.grammar.verb);
    const forms = [v.base, v.past, v.participle, v.gerund, v.thirdPerson]
      .filter(Boolean)
      .map((s) => String(s));
    const maxFormLen = forms.reduce((acc, f) => Math.max(acc, f.length), 0);
    return Math.max(480, Math.min(600, Math.max(540, 400 + maxFormLen * 15)));
  }

  const hasRichContent =
    (Array.isArray(data?.meanings) && data.meanings.length > 0) ||
    (Array.isArray(data?.examples) && data.examples.length > 0) ||
    (Array.isArray(data?.phrasalVerbs) && data.phrasalVerbs.length > 0);

  return hasRichContent ? 540 : 500;
}

function applyExpandedWidth(popover) {
  if (!popover || activeState !== 'expanded') return 540;
  const width = computeWordExpandedWidth(activeWordData);
  popover.style.setProperty('--exp-width', `${width}px`);
  return width;
}

function renderTabsMarkup(tabs) {
  const aiKey = getCurrentAiKey();
  const aiReady = Boolean(
    aiSessionCache.has(aiKey) || (aiState.data && aiState.forKey === aiKey)
  );
  return tabs
    .map(
      (t) => `
      <button type="button" class="drawer-tab ${activeTab === t.id ? 'is-active' : ''}" data-pop-tab="${t.id}" role="tab">
        ${escapeHtml(t.label)}${t.count ? `<span class="drawer-tab__count">${t.count}</span>` : ''}${t.id === 'ai' && aiReady ? `<span class="drawer-tab__dot" title="AI-разбор готов"></span>` : ''}
      </button>
    `
    )
    .join('');
}

/**
 * Quietly hydrate expanded popover in-place when background `lookupWord()` finishes,
 * without re-rendering the header, altering width/position, or triggering any jump.
 */
function updateExpandedInPlace(popover) {
  if (!popover || popover.hidden || activeState !== 'expanded') return;
  const data = activeWordData || {};

  // Update tab strip cleanly if available tabs/counts changed
  const tabs = getVisibleTabs(data);
  if (!tabs.some((t) => t.id === activeTab)) {
    activeTab = 'meanings';
  }
  const tabsEl = popover.querySelector('.drawer-tabs');
  if (tabsEl) {
    const nextTabsHTML = renderTabsMarkup(tabs);
    if (tabsEl.innerHTML !== nextTabsHTML) {
      tabsEl.innerHTML = nextTabsHTML;
    }
  }

  // Fill in missing translation / IPA / lemma / saved state quietly
  const trEl = popover.querySelector('.word-popover__exp-tr');
  if (trEl && data.quickTranslation && (!trEl.textContent || trEl.textContent === 'Переводим...' || trEl.textContent === 'Перевод не найден')) {
    trEl.textContent = data.quickTranslation;
  }

  const ipaUS = data.phonetics?.us || data.phonetic || '';
  const ipaUK = data.phonetics?.uk && data.phonetics.uk !== ipaUS ? data.phonetics.uk : '';
  const ipaText = ipaUS && ipaUK ? `US ${ipaUS} · UK ${ipaUK}` : (ipaUS || ipaUK || '');
  if (ipaText) {
    const subRow = popover.querySelector('.word-popover__exp-sub');
    let ipaEl = subRow?.querySelector('.word-popover__exp-ipa');
    if (!ipaEl && subRow) {
      ipaEl = document.createElement('span');
      ipaEl.className = 'word-popover__exp-ipa';
      const badgeEl = subRow.querySelector('.form-badge');
      if (badgeEl) subRow.insertBefore(ipaEl, badgeEl);
      else subRow.appendChild(ipaEl);
    }
    if (ipaEl && !ipaEl.textContent) {
      ipaEl.textContent = ipaText;
    }
  }

  if (data.isProperName) {
    const subRow = popover.querySelector('.word-popover__exp-sub');
    if (subRow && !subRow.querySelector('.word-popover__proper-badge')) {
      const badge = document.createElement('span');
      badge.className = 'word-popover__proper-badge';
      badge.textContent = 'Имя собственное';
      subRow.appendChild(badge);
    }
  }

  syncSavedButtonsInPopover(popover);
  updateExpandedBodyOnly();
}

/* =========================================================================
 * Expanded In-Place Popover Rendering (2-Row Edge-Case-Safe Header + Adaptive Tabs)
 * ========================================================================= */

function renderExpandedPopover(popover) {
  const data = activeWordData || {};
  const tabs = getVisibleTabs(data);
  if (!tabs.some((t) => t.id === activeTab)) {
    activeTab = 'meanings';
  }

  const wordDisplay = currentContext.word;
  const lemma = data.lemma || currentContext.lemma;
  const showLemmaArrow = lemma && lemma.toLowerCase() !== normalizeWord(wordDisplay);
  const ipaUS = data.phonetics?.us || data.phonetic || '';
  const ipaUK = data.phonetics?.uk && data.phonetics.uk !== ipaUS ? data.phonetics.uk : '';
  const ipaText = ipaUS && ipaUK ? `US ${ipaUS} · UK ${ipaUK}` : (ipaUS || ipaUK || '');
  const quickTr = data.quickTranslation || (quickLoading ? 'Переводим...' : 'Перевод не найден');

  applyExpandedWidth(popover);

  popover.innerHTML = `
    <div class="word-popover__exp-header">
      <div class="word-popover__exp-top">
        <div class="word-popover__exp-main">
          <div class="word-popover__exp-title">
            <span class="word-popover__exp-word">${escapeHtml(wordDisplay)}</span>
            ${showLemmaArrow ? `<span class="word-popover__exp-lemma">→ ${escapeHtml(lemma)}</span>` : ''}
          </div>
          <div class="word-popover__exp-actions">
            <button type="button" class="accent-btn" data-pop-speak-accent="us" title="Произношение (США)">
              ${iconSpeaker(13)} <span>US</span>
            </button>
            <button type="button" class="accent-btn" data-pop-speak-accent="uk" title="Произношение (Великобритания)">
              ${iconSpeaker(13)} <span>UK</span>
            </button>
            <button type="button" class="drawer-save-btn ${isSaved ? 'is-saved' : ''}" data-pop-action="save">
              ${iconStar(14, isSaved)}
              <span>${isSaved ? 'В словаре' : 'В словарь'}</span>
            </button>
          </div>
        </div>
        <div class="word-popover__exp-nav">
          ${!isCenteredMode ? `
            <button type="button" class="icon-btn icon-btn--sm" data-pop-action="collapse" title="Свернуть карточку" aria-label="Свернуть">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="18 15 12 9 6 15"/>
              </svg>
            </button>
          ` : ''}
          <button type="button" class="icon-btn icon-btn--sm" data-pop-action="close" title="Закрыть (Esc)" aria-label="Закрыть">
            ${iconClose(17)}
          </button>
        </div>
      </div>

      <div class="word-popover__exp-sub">
        <span class="word-popover__exp-tr">${escapeHtml(quickTr)}</span>
        ${ipaText ? `<span class="word-popover__exp-ipa">${escapeHtml(ipaText)}</span>` : ''}
        ${data.isProperName ? `<span class="word-popover__proper-badge">Имя собственное</span>` : ''}
        ${data.formNote ? `<span class="form-badge">${escapeHtml(data.formNote)}</span>` : ''}
      </div>
    </div>

    <div class="drawer-tabs" role="tablist">
      ${renderTabsMarkup(tabs)}
    </div>

    <div class="word-popover__exp-body" id="word-popover-exp-body">
      ${renderActiveTabHTML(data)}
    </div>
  `;

  bindPopoverEvents(popover);
}

function updateExpandedBodyOnly() {
  const body = document.getElementById('word-popover-exp-body');
  if (body && activeWordData) {
    body.innerHTML = renderActiveTabHTML(activeWordData);
  }
}

function syncSavedButtonsInPopover(popover) {
  if (!popover || popover.hidden) return;
  const popStar = popover.querySelector('.pop-icon-btn[data-pop-action="save"]');
  if (popStar) {
    popStar.classList.toggle('is-saved', isSaved);
    popStar.title = isSaved ? 'Удалить из словаря' : 'Сохранить в словарь';
    popStar.innerHTML = iconStar(16, isSaved);
  }
  const expSave = popover.querySelector('.drawer-save-btn[data-pop-action="save"]');
  if (expSave) {
    expSave.classList.toggle('is-saved', isSaved);
    expSave.innerHTML = `${iconStar(14, isSaved)}<span>${isSaved ? 'В словаре' : 'В словарь'}</span>`;
  }
}

/* =========================================================================
 * Expanded Tabs Content
 * ========================================================================= */

function renderActiveTabHTML(data) {
  if (activeTab === 'grammar') return renderGrammarTabHTML(data);
  if (activeTab === 'phrasal') return renderPhrasalAndSynonymsTabHTML(data);
  if (activeTab === 'ai') return renderAiTabHTML();
  return renderMeaningsTabHTML(data);
}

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

  const meanings = Array.isArray(data.meanings) ? data.meanings : [];
  const renderedExampleEns = new Set();

  if (!activeDetailsLoaded && meanings.length === 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Загружаем значения и примеры...</h3>
        <div class="meaning-group">
          <div class="shimmer" style="height: 16px; width: 45%;"></div>
          <div class="shimmer" style="height: 14px; width: 92%;"></div>
          <div class="shimmer" style="height: 44px; width: 100%;"></div>
        </div>
      </section>
    `);
    return parts.join('');
  }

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

  const extraExamples = (Array.isArray(data.examples) ? data.examples : []).filter(
    (ex) => ex?.en && !renderedExampleEns.has(ex.en.trim().toLowerCase())
  );

  const hasAnyDefs = meanings.some((m) => Array.isArray(m.definitions) && m.definitions.length > 0);
  if (!activeDetailsLoaded && !hasAnyDefs && extraExamples.length === 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Загружаем определения и примеры...</h3>
        <div class="meaning-group">
          <div class="shimmer" style="height: 14px; width: 90%;"></div>
          <div class="shimmer" style="height: 40px; width: 100%;"></div>
        </div>
      </section>
    `);
  }

  if (extraExamples.length > 0) {
    parts.push(`
      <section class="drawer-section">
        <h3 class="drawer-section__title">Примеры употребления</h3>
        ${extraExamples.slice(0, 6).map((ex) => renderExampleCardHTML(ex.en, ex.ru)).join('')}
      </section>
    `);
  }

  // If word has no separate Phrasal tab, show compact inline synonyms/antonyms right here
  const hasPhrasalTab = Array.isArray(data.phrasalVerbs) && data.phrasalVerbs.length > 0;
  if (!hasPhrasalTab) {
    const { synonyms, antonyms } = collectSynsAndAnts(data);
    if (synonyms.length > 0) {
      parts.push(`
        <div class="inline-related-row">
          <span class="inline-related-row__label">Синонимы:</span>
          ${synonyms.slice(0, 8).map((s) => `<button type="button" class="syn-chip" data-lookup-word="${escapeAttr(s)}">${escapeHtml(s)}</button>`).join('')}
        </div>
      `);
    }
    if (antonyms.length > 0) {
      parts.push(`
        <div class="inline-related-row">
          <span class="inline-related-row__label">Антонимы:</span>
          ${antonyms.slice(0, 6).map((a) => `<button type="button" class="ant-chip" data-lookup-word="${escapeAttr(a)}">${escapeHtml(a)}</button>`).join('')}
        </div>
      `);
    }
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

function renderGrammarTabHTML(data) {
  const grammar = data.grammar || {};
  const clickedClean = normalizeWord(currentContext.word);
  const primaryPos = String(
    data.partOfSpeechPrimary || data.meanings?.[0]?.partOfSpeech || ''
  ).toLowerCase();
  const verbIsPrimary = isVerbPrimaryForData(data);

  const buildVerbInnerHTML = (isSecondary = false) => {
    if (!grammar.verb) return '';
    const v = normalizeVerbGrammar(grammar.verb);
    const cells = [
      { label: 'V1', value: v.base },
      { label: 'V2', value: v.past },
      { label: 'V3', value: v.participle },
      { label: '-ing', value: v.gerund },
      { label: 'he·she·it', value: v.thirdPerson },
    ].filter((c) => c.value);

    const blocks = [];
    blocks.push(`
      <section class="drawer-section">
        <div class="verb-type-row">
          <h3 class="drawer-section__title">
            ${isSecondary ? 'Формы глагола' : 'Основные формы глагола'}
          </h3>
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

        ${String(v.base || '').toLowerCase() === 'be' ? `
          <div class="verb-be-strip">
            <strong>Present:</strong> I am · you/we/they are · he/she/it is &nbsp;|&nbsp;
            <strong>Past:</strong> I/he/she/it was · you/we/they were
          </div>
        ` : ''}
      </section>
    `);

    if (v.tenses.length > 0) {
      const filters = [
        { id: 'core', label: 'Основные' },
        { id: 'Present', label: 'Present' },
        { id: 'Past', label: 'Past' },
        { id: 'Future', label: 'Future' },
        { id: 'Passive', label: 'Passive' },
        { id: 'all', label: `Все (${v.tenses.length})` },
      ];

      const visibleTenses = filterVerbTenses(v.tenses, activeTenseFilter);

      blocks.push(`
        <section class="drawer-section">
          <h3 class="drawer-section__title">Времена глагола «${escapeHtml(v.base)}»</h3>
          <div class="tense-filter-bar" role="tablist" aria-label="Фильтр времён">
            ${filters
              .map(
                (f) => `
                <button type="button" class="tense-filter-pill ${activeTenseFilter === f.id ? 'is-active' : ''}" data-tense-filter="${f.id}">
                  ${escapeHtml(f.label)}
                </button>
              `
              )
              .join('')}
          </div>
          <div class="tense-list-compact">
            ${visibleTenses
              .map((row) => {
                const grpCls = String(row.group || 'present').toLowerCase();
                return `
                  <div class="tense-item tense-item--${escapeAttr(grpCls)}">
                    <div class="tense-item__top">
                      <div class="tense-item__meta">
                        <span class="tense-item__name">${escapeHtml(row.name)}</span>
                        ${row.formula ? `<span class="tense-item__formula">${escapeHtml(row.formula)}</span>` : ''}
                      </div>
                      <button type="button" class="icon-btn icon-btn--sm" data-speak-text="${escapeAttr(row.example)}" title="Озвучить" aria-label="Озвучить пример">
                        ${iconSpeaker(13)}
                      </button>
                    </div>
                    <div class="tense-item__example">${escapeHtml(row.example)}</div>
                    ${row.ru ? `<div class="tense-item__note">${escapeHtml(row.ru)}</div>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>
      `);
    }

    return blocks.join('');
  };

  const buildVerbHTML = (isSecondary = false) => {
    if (!grammar.verb) return '';
    const inner = buildVerbInnerHTML(isSecondary);
    if (!isSecondary) return inner;
    return `
      <details class="secondary-verb-details">
        <summary>Также употребляется как глагол (редко)</summary>
        <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 12px;">
          ${inner}
        </div>
      </details>
    `;
  };

  const buildNounHTML = () => {
    if (!grammar.noun) return '';
    return `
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
    `;
  };

  const buildAdjHTML = () => {
    if (!grammar.adjective) return '';
    return `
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
    `;
  };

  const parts = [];
  if (verbIsPrimary) {
    parts.push(buildVerbHTML(false), buildNounHTML(), buildAdjHTML());
  } else if (primaryPos === 'adjective') {
    parts.push(buildAdjHTML(), buildNounHTML(), buildVerbHTML(Boolean(grammar.adjective || grammar.noun)));
  } else {
    parts.push(buildNounHTML(), buildAdjHTML(), buildVerbHTML(Boolean(grammar.noun || grammar.adjective)));
  }

  const nonEmpty = parts.filter(Boolean);

  if (nonEmpty.length === 0) {
    nonEmpty.push(`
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

  return nonEmpty.join('');
}

function filterVerbTenses(tenses, filterKey) {
  if (!Array.isArray(tenses)) return [];
  if (filterKey === 'all') return tenses;
  if (filterKey === 'core') {
    const core = tenses.filter((t) => CORE_TENSE_NAMES.has(String(t.name || '').trim().toLowerCase()));
    return core.length > 0 ? core : tenses.slice(0, 6);
  }
  const target = String(filterKey || '').toLowerCase();
  const matched = tenses.filter((t) => String(t.group || '').toLowerCase() === target);
  return matched.length > 0 ? matched : tenses;
}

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

function hasAiConfigured(settings = getSettings()) {
  const hasLocalKey = Boolean(
    settings.aiProvider && settings.aiProvider !== 'none' && settings.aiApiKey
  );
  const hasServerKey = Boolean(isBackendOnline() && getBackendFeatures()?.ai);
  return hasLocalKey || hasServerKey;
}

function getCurrentAiKey() {
  return `${normalizeWord(currentContext.word)}|${String(currentContext.sentence || '').trim()}`;
}

function renderAiTabHTML() {
  const settings = getSettings();
  const hasAi = hasAiConfigured(settings);

  if (!hasAi) {
    return `
      <div class="ai-empty-card">
        <div class="ai-empty-card__title">AI-разбор в контексте предложения</div>
        <p class="ai-empty-card__text">
          Подключите собственный API-ключ Google Gemini или OpenAI, чтобы получать точный оттенок смысла именно в этом предложении книги и дополнительные примеры.
        </p>
        <button type="button" class="btn btn--primary btn--sm" data-pop-action="open-settings">
          Указать API-ключ в настройках
        </button>
      </div>
    `;
  }

  const aiKey = getCurrentAiKey();
  const cachedData =
    aiState.data && aiState.forKey === aiKey
      ? aiState.data
      : aiSessionCache.get(aiKey) || null;

  if (aiState.loading && aiState.forKey === aiKey) {
    return `
      <div class="ai-card">
        <div class="shimmer" style="height: 18px; width: 55%;"></div>
        <div class="shimmer" style="height: 54px; width: 100%;"></div>
        <div class="shimmer" style="height: 54px; width: 92%;"></div>
      </div>
    `;
  }

  if (aiState.error && aiState.forKey === aiKey) {
    return `
      <div class="ai-empty-card">
        <div class="ai-empty-card__title">Не удалось получить AI-разбор</div>
        <p class="ai-empty-card__text">${escapeHtml(aiState.error)}</p>
        <button type="button" class="btn btn--secondary btn--sm" data-pop-action="run-ai">Повторить</button>
      </div>
    `;
  }

  if (!cachedData) {
    return `
      <div class="ai-empty-card">
        <div class="ai-empty-card__title">Разбор в контексте с ${escapeHtml(settings.aiProvider === 'openai' ? 'OpenAI' : 'Gemini')}</div>
        ${currentContext.sentence ? `
          <div class="context-card" style="width: 100%; text-align: left; margin: 2px 0 4px;">
            <div class="context-card__en">${highlightWordInSentence(currentContext.sentence, currentContext.word)}</div>
          </div>
        ` : `
          <p class="ai-empty-card__text">
            Разобрать точное значение, оттенки и примеры употребления слова «${escapeHtml(currentContext.word)}».
          </p>
        `}
        <button type="button" class="btn btn--primary btn--sm" data-pop-action="run-ai">
          ✦ Разобрать контекст с AI
        </button>
      </div>
    `;
  }

  const ai = cachedData;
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
      ${ai.modelUsed ? `
        <div style="padding-top: 8px; border-top: 1px solid var(--border-subtle); font-size: 11.5px; color: var(--ink-muted); display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <span>Модель: <code style="font-family: var(--font-mono); font-size: 11px;">${escapeHtml(ai.modelUsed)}</code></span>
        </div>
      ` : ''}
    </div>
  `;
}

async function runAiExplanation({ background = false } = {}) {
  const settings = getSettings();
  const word = currentContext.word;
  const sentence = currentContext.sentence || `Example using the word "${word}".`;
  const aiKey = getCurrentAiKey();
  const seq = lookupSeq;

  aiState = { loading: true, data: null, error: null, forKey: aiKey };
  if (!background && activeState === 'expanded' && activeTab === 'ai') {
    updateExpandedBodyOnly();
  }

  try {
    const res = await explainWordWithAI(word, sentence, settings);
    if (seq !== lookupSeq) return;
    aiSessionCache.set(aiKey, res);
    aiState = { loading: false, data: res, error: null, forKey: aiKey };
  } catch (err) {
    if (seq !== lookupSeq) return;
    aiState = {
      loading: false,
      data: null,
      error: err?.message || 'Ошибка обращения к AI-сервису',
      forKey: aiKey,
    };
  }
  if (activeState === 'expanded') {
    const popover = document.getElementById('word-popover');
    const tabsEl = popover?.querySelector('.drawer-tabs');
    if (tabsEl && activeWordData) {
      tabsEl.innerHTML = renderTabsMarkup(getVisibleTabs(activeWordData));
    }
    if (activeTab === 'ai') {
      updateExpandedBodyOnly();
    }
  }
}

/* =========================================================================
 * Unified Popover Event Delegation
 * ========================================================================= */

function bindPopoverEvents(popover) {
  popover.onclick = async (e) => {
    e.stopPropagation();

    const tenseFilterBtn = e.target.closest('[data-tense-filter]');
    if (tenseFilterBtn) {
      const nextFilter = tenseFilterBtn.dataset.tenseFilter;
      if (nextFilter && nextFilter !== activeTenseFilter) {
        const insideSecondary = Boolean(tenseFilterBtn.closest('.secondary-verb-details'));
        activeTenseFilter = nextFilter;
        updateExpandedBodyOnly();
        if (insideSecondary) {
          const det = popover.querySelector('.secondary-verb-details');
          if (det) det.open = true;
        }
      }
      return;
    }

    const tabBtn = e.target.closest('[data-pop-tab]');
    if (tabBtn) {
      const nextTab = tabBtn.dataset.popTab;
      if (nextTab && nextTab !== activeTab) {
        activeTab = nextTab;
        popover.querySelectorAll('[data-pop-tab]').forEach((b) =>
          b.classList.toggle('is-active', b.dataset.popTab === activeTab)
        );
        // Outer card width & position remain 100% locked across tabs; only inner body crossfades
        updateExpandedBodyOnly();
        // Auto-run AI immediately ONLY when user explicitly clicks into the ✦ AI tab
        if (activeTab === 'ai' && hasAiConfigured()) {
          const aiKey = getCurrentAiKey();
          const alreadyHave =
            aiSessionCache.has(aiKey) ||
            (aiState.data && aiState.forKey === aiKey) ||
            (aiState.loading && aiState.forKey === aiKey);
          if (!alreadyHave) {
            runAiExplanation();
          }
        }
      }
      return;
    }

    const accentBtn = e.target.closest('[data-pop-speak-accent]');
    if (accentBtn) {
      const accent = accentBtn.dataset.popSpeakAccent;
      const accentAudio =
        activeWordData?.audioUrls?.[accent] ||
        (accent === getSettings().accent ? activeWordData?.audioUrl || null : null);
      speakWord(currentContext.word, {
        accent,
        audioUrl: accentAudio,
        preferNativeAudio: true,
      });
      return;
    }

    const speakTextBtn = e.target.closest('[data-speak-text]');
    if (speakTextBtn) {
      const text = speakTextBtn.dataset.speakText;
      if (text) speakSentence(text);
      return;
    }

    const lookupChip = e.target.closest('[data-lookup-word]');
    if (lookupChip) {
      const nextWord = lookupChip.dataset.lookupWord;
      if (nextWord) {
        openWordDrawer(nextWord, {
          bookId: currentContext.bookId,
          bookTitle: currentContext.bookTitle,
          initialTab: 'meanings',
          keepAnchor: !isCenteredMode,
        });
      }
      return;
    }

    const actionEl = e.target.closest('[data-pop-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.popAction;

    if (action === 'close') {
      closeWordPopover();
      return;
    }

    if (action === 'collapse') {
      collapseCurrentPopover();
      return;
    }

    if (action === 'expand') {
      expandCurrentPopover();
      return;
    }

    if (action === 'speak') {
      speakWord(currentContext.word, {
        audioUrl: activeWordData?.audioUrl || null,
        preferNativeAudio: Boolean(activeWordData?.audioUrl),
      });
      return;
    }

    if (action === 'speak-sentence') {
      if (currentContext.sentence) speakSentence(currentContext.sentence);
      return;
    }

    if (action === 'save') {
      await toggleSaveCurrentWord();
      syncSavedButtonsInPopover(popover);
      return;
    }

    if (action === 'translate-sentence') {
      if (sentenceTranslation) {
        sentenceTranslation = null;
        renderCompactPopover(popover);
        if (activeAnchorEl) positionPopover(popover, activeAnchorEl, false);
        return;
      }
      if (sentenceLoading || !currentContext.sentence) return;
      sentenceLoading = true;
      renderCompactPopover(popover);
      if (activeAnchorEl) positionPopover(popover, activeAnchorEl, false);

      const seq = lookupSeq;
      try {
        const res = await translateText(currentContext.sentence, 'en', 'ru');
        if (seq !== lookupSeq) return;
        sentenceTranslation = res?.translation || 'Перевод недоступен';
      } catch {
        if (seq !== lookupSeq) return;
        sentenceTranslation = 'Не удалось перевести предложение';
      } finally {
        sentenceLoading = false;
        if (activeState === 'compact' && !popover.hidden) {
          renderCompactPopover(popover);
          if (activeAnchorEl) positionPopover(popover, activeAnchorEl, false);
        }
      }
      return;
    }

    if (action === 'open-settings') {
      uiCallbacks.onOpenSettings('advanced');
      return;
    }

    if (action === 'run-ai') {
      runAiExplanation();
    }
  };
}

/* =========================================================================
 * Smart Viewport Positioning (Compact & Expanded, Dock-Aware)
 * ========================================================================= */

function positionPopover(popover, anchorEl, expanded = false) {
  if (isCenteredMode) {
    popover.style.left = '';
    popover.style.top = '';
    return null;
  }

  // On narrow mobile screens, expanded popover docks cleanly via CSS above bottom dock
  if (expanded && window.innerWidth <= 600) {
    popover.style.left = '';
    popover.style.top = '';
    popover.classList.remove('word-popover--above', 'word-popover--below');
    return null;
  }

  // Cancel any active GPU transform animation so layout measurements are 100% exact
  cancelPopoverAnim();

  const margin = expanded ? 16 : 12;
  const gap = expanded ? 8 : 10;
  const isReading = document.body.classList.contains('is-reading');
  const isFocus = document.body.classList.contains('is-focus');
  const dockH = isReading && !isFocus ? (window.innerWidth <= 640 ? 58 : 62) : 0;
  const topBound = isReading ? 12 : 68;
  const bottomBound = window.innerHeight - dockH - 12;
  const vw = window.innerWidth;

  const rect = anchorEl.getBoundingClientRect();
  const popW = popover.offsetWidth;
  const popH = popover.offsetHeight;

  const anchorCenterX = rect.left + rect.width / 2;
  let left = anchorCenterX - popW / 2;
  left = Math.max(margin, Math.min(left, vw - popW - margin));

  const spaceAbove = rect.top - topBound;
  const spaceBelow = bottomBound - rect.bottom;

  let placeAbove;
  let top;

  if (expanded) {
    if (spaceBelow >= popH + gap) {
      placeAbove = false;
      top = rect.bottom + gap;
    } else if (spaceAbove >= popH + gap) {
      placeAbove = true;
      top = rect.top - popH - gap;
    } else if (spaceBelow >= spaceAbove) {
      placeAbove = false;
      top = Math.max(topBound, bottomBound - popH);
    } else {
      placeAbove = true;
      top = topBound;
    }
  } else {
    placeAbove = spaceAbove >= popH + gap || (spaceAbove > spaceBelow && spaceBelow < popH + gap);
    top = placeAbove ? rect.top - popH - gap : rect.bottom + gap;
  }

  top = Math.max(topBound, Math.min(top, Math.max(topBound, bottomBound - popH)));
  const finalLeft = Math.round(left);
  const finalTop = Math.round(top);
  const arrowLeft = Math.max(20, Math.min(popW - 20, anchorCenterX - finalLeft));

  popover.classList.toggle('word-popover--above', placeAbove);
  popover.classList.toggle('word-popover--below', !placeAbove);
  popover.style.left = `${finalLeft}px`;
  popover.style.top = `${finalTop}px`;
  popover.style.setProperty('--arrow-left', `${Math.round(arrowLeft)}px`);

  return { placeAbove, left: finalLeft, top: finalTop, width: popW, height: popH };
}

/**
 * Quick-save a word directly from the right-click context menu.
 */
export async function quickSaveWordFromContext(rawWord, sentence = '', book = null) {
  const clean = normalizeWord(rawWord);
  if (!clean) return;
  try {
    const morph = safeAnalyzeForm(rawWord);
    const quick = safeQuickWordSync(rawWord);
    const data = quick && quick.quickTranslation
      ? enrichLookupData(quick, morph, rawWord)
      : enrichLookupData(await lookupWord(rawWord, sentence).catch(() => ({})), morph, rawWord);
    const lemma = data.lemma || morph.lemma || clean;
    await saveVocabItem({
      word: String(rawWord).trim(),
      lemma,
      forms: [clean, lemma],
      translation: data.quickTranslation || '',
      phonetic: data.phonetic || data.phonetics?.us || '',
      audioUrl: data.audioUrl || null,
      partOfSpeech: data.partOfSpeechPrimary || data.meanings?.[0]?.partOfSpeech || '',
      formNote: data.formNote || '',
      contextSentence: String(sentence || '').trim(),
      contextTranslation: '',
      bookId: book?.id || null,
      bookTitle: book?.title || '',
      examples: (data.examples || []).slice(0, 3),
    });
    showToast(`«${String(rawWord).trim()}» добавлено в словарь`, 'success');
  } catch {
    showToast('Не удалось сохранить слово', 'error');
  }
}

/* =========================================================================
 * Save / Remove Vocabulary Toggle
 * ========================================================================= */

async function toggleSaveCurrentWord() {
  if (!activeWordData) return;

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
    const lemma = activeWordData.lemma || currentContext.lemma || normalizeWord(currentContext.word);
    const forms = [normalizeWord(currentContext.word), lemma];
    const vg = activeWordData.grammar?.verb;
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
      translation: activeWordData.quickTranslation || '',
      phonetic: activeWordData.phonetic || activeWordData.phonetics?.us || '',
      audioUrl: activeWordData.audioUrl || null,
      partOfSpeech: activeWordData.partOfSpeechPrimary || activeWordData.meanings?.[0]?.partOfSpeech || '',
      formNote: activeWordData.formNote || '',
      contextSentence: currentContext.sentence || '',
      contextTranslation: sentenceTranslation || '',
      bookId: currentContext.bookId,
      bookTitle: currentContext.bookTitle,
      examples: (activeWordData.examples || []).slice(0, 3),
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
 * Linguistic Normalization Helpers
 * ========================================================================= */

function safeQuickWordSync(rawWord) {
  try {
    return getQuickWordSync(rawWord);
  } catch {
    return null;
  }
}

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
  const primaryParts = String(quickTr || '')
    .split(/[,;]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const seen = new Set([String(quickTr || '').trim().toLowerCase(), ...primaryParts]);
  const out = [];

  const pushTerm = (raw) => {
    const clean = String(raw || '').trim();
    const lower = clean.toLowerCase();
    if (clean && !seen.has(lower)) {
      seen.add(lower);
      out.push(clean);
    }
  };

  if (Array.isArray(data?.quickAlts)) {
    for (const alt of data.quickAlts) {
      pushTerm(alt);
      if (out.length >= 4) return out;
    }
  }

  for (const m of data?.meanings || []) {
    for (const tr of m.translations || []) {
      pushTerm(tr);
      if (out.length >= 4) return out;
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
