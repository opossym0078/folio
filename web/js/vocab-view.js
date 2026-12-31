/**
 * Folio — Personal Vocabulary (`#view-vocab`) & SM-2 Flashcards Trainer (`#view-flashcards`)
 */

import {
  getAllVocab,
  getAllBooks,
  deleteVocabItem,
  getDueFlashcards,
  recordFlashcardReview,
} from './storage.js';
import { getSettings } from './config.js';
import { LEXILAB_URL, syncAllToLexiLab } from './lexilab-sync.js';
import { speakWord, stopSpeech } from './tts.js';
import { openWordDrawerForWord } from './word-ui.js';
import { showToast } from './app.js';

/* =========================================================================
 * Personal Vocabulary State
 * ========================================================================= */

let vocabItems = [];
let vocabSearch = '';
let vocabBookFilter = 'all';
let vocabStatusFilter = 'all';
let vocabCallbacks = {
  onGoToLibrary: () => {},
  onGoToFlashcards: () => {},
};

/* =========================================================================
 * Flashcards Session State
 * ========================================================================= */

let fcQueue = [];
let fcTotalInitial = 0;
let fcReviewedCount = 0;
let fcFlipped = false;
let fcPracticeAll = false;
let fcKeyHandler = null;
let fcCallbacks = {
  onGoToLibrary: () => {},
  onGoToVocab: () => {},
};

/* =========================================================================
 * 1. PERSONAL VOCABULARY VIEW (`#view-vocab`)
 * ========================================================================= */

export async function renderVocabView(callbacks = {}) {
  if (callbacks.onGoToLibrary) vocabCallbacks.onGoToLibrary = callbacks.onGoToLibrary;
  if (callbacks.onGoToFlashcards) vocabCallbacks.onGoToFlashcards = callbacks.onGoToFlashcards;

  const container = document.getElementById('view-vocab');
  if (!container) return;

  const [allVocab, allBooks, dueCards] = await Promise.all([
    getAllVocab(),
    getAllBooks(),
    getDueFlashcards(),
  ]);

  vocabItems = allVocab;

  const stats = {
    total: allVocab.length,
    learning: allVocab.filter((i) => i.status === 'new' || i.status === 'learning').length,
    mastered: allVocab.filter((i) => i.status === 'mastered').length,
    due: dueCards.length,
  };

  // Collect book titles for dropdown
  const bookMap = new Map();
  for (const b of allBooks) {
    if (b.id && b.title) bookMap.set(b.id, b.title);
  }
  for (const item of allVocab) {
    if (item.bookId && item.bookTitle && !bookMap.has(item.bookId)) {
      bookMap.set(item.bookId, item.bookTitle);
    }
  }
  const bookOptions = Array.from(bookMap.entries());

  const filtered = filterVocabItems(vocabItems);

  container.innerHTML = `
    <div class="vocab-page">
      <header class="vocab-header">
        <div>
          <h1 class="vocab-header__title">Мой словарь</h1>
          <p class="vocab-header__subtitle">Сохранённые слова и выражения с контекстом из ваших книг</p>
        </div>
        <div class="vocab-exports">
          <button type="button" class="btn btn--soft btn--sm" id="btn-vocab-sync-lexilab" ${allVocab.length === 0 ? 'disabled' : ''}>
            Синхр. с LexiLab
          </button>
          <a href="${escapeAttr(LEXILAB_URL)}" target="_blank" rel="noopener" class="btn btn--ghost btn--sm">
            LexiLab ↗
          </a>
          <button type="button" class="btn btn--secondary btn--sm" data-vocab-export="csv" ${allVocab.length === 0 ? 'disabled' : ''}>
            Экспорт CSV
          </button>
          <button type="button" class="btn btn--secondary btn--sm" data-vocab-export="anki" ${allVocab.length === 0 ? 'disabled' : ''}>
            Экспорт Anki (TSV)
          </button>
          ${dueCards.length > 0 ? `
            <button type="button" class="btn btn--primary btn--sm" id="btn-vocab-start-fc">
              Повторить (${dueCards.length})
            </button>
          ` : ''}
        </div>
      </header>

      <section class="vocab-stats" aria-label="Статистика словаря">
        <div class="vocab-stat-card">
          <div class="vocab-stat-value">${stats.total}</div>
          <div class="vocab-stat-label">Всего слов</div>
        </div>
        <div class="vocab-stat-card">
          <div class="vocab-stat-value">${stats.learning}</div>
          <div class="vocab-stat-label">Изучаются</div>
        </div>
        <div class="vocab-stat-card vocab-stat-card--sage">
          <div class="vocab-stat-value">${stats.mastered}</div>
          <div class="vocab-stat-label">Выучено</div>
        </div>
        <div class="vocab-stat-card vocab-stat-card--accent">
          <div class="vocab-stat-value">${stats.due}</div>
          <div class="vocab-stat-label">На повторение сегодня</div>
        </div>
      </section>

      ${allVocab.length > 0 ? `
        <div class="vocab-toolbar">
          <div class="vocab-filters-left">
            <div class="search-field vocab-search">
              <svg class="search-field__icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <circle cx="11" cy="11" r="8"/>
                <line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
              <input id="vocab-search-input" class="search-field__input" type="search"
                placeholder="Поиск слова или перевода..."
                value="${escapeAttr(vocabSearch)}"
                aria-label="Поиск по словарю">
            </div>

            <select id="vocab-book-select" class="vocab-book-select" aria-label="Фильтр по книге">
              <option value="all" ${vocabBookFilter === 'all' ? 'selected' : ''}>Все книги</option>
              ${bookOptions
                .map(
                  ([id, title]) =>
                    `<option value="${escapeAttr(id)}" ${vocabBookFilter === id ? 'selected' : ''}>${escapeHtml(title)}</option>`
                )
                .join('')}
            </select>
          </div>

          <div class="filter-chips" role="group" aria-label="Фильтр по статусу">
            ${renderFilterChip('all', 'Все')}
            ${renderFilterChip('new', 'Новые')}
            ${renderFilterChip('learning', 'В процессе')}
            ${renderFilterChip('mastered', 'Выучено')}
          </div>
        </div>
      ` : ''}

      <div id="vocab-list-mount">
        ${renderVocabListHTML(filtered, allVocab.length)}
      </div>
    </div>
  `;

  bindVocabEvents(container);
}

function renderFilterChip(value, label) {
  return `
    <button type="button" class="filter-chip ${vocabStatusFilter === value ? 'is-active' : ''}" data-vocab-status="${value}">
      ${label}
    </button>
  `;
}

function renderVocabListHTML(items, totalCount) {
  if (totalCount === 0) {
    return `
      <div class="empty-state">
        <div class="empty-state__icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
          </svg>
        </div>
        <h3 class="empty-state__title">Ваш словарь пока пуст</h3>
        <p class="empty-state__text">Откройте любую книгу в библиотеке, нажмите на незнакомое слово и сохраните его звёздочкой — оно появится здесь и в карточках.</p>
        <button type="button" class="btn btn--primary" data-vocab-action="go-library">Открыть библиотеку</button>
      </div>
    `;
  }

  if (items.length === 0) {
    return `
      <div class="empty-state">
        <h3 class="empty-state__title">Нет подходящих слов</h3>
        <p class="empty-state__text">Попробуйте изменить поисковый запрос или сбросить фильтры.</p>
      </div>
    `;
  }

  return `
    <div class="vocab-list">
      ${items.map((item) => renderVocabCardHTML(item)).join('')}
    </div>
  `;
}

function renderVocabCardHTML(item) {
  const status = item.status || 'new';
  const statusLabel =
    status === 'mastered' ? 'Выучено' : status === 'learning' ? 'В процессе' : 'Новое';
  const showLemma = item.lemma && item.lemma.toLowerCase() !== String(item.word || '').toLowerCase();

  return `
    <article class="vocab-card" data-vocab-id="${escapeAttr(item.id)}">
      <div class="vocab-card__top">
        <div class="vocab-card__word-group">
          <button type="button" class="vocab-card__word" data-vocab-open="${escapeAttr(item.id)}" title="Открыть подробную карточку слова">
            ${escapeHtml(item.word)}
          </button>
          ${item.phonetic ? `<span class="vocab-card__ipa">${escapeHtml(item.phonetic)}</span>` : ''}
        </div>
        <div class="vocab-card__actions">
          <button type="button" class="icon-btn icon-btn--sm" data-vocab-speak="${escapeAttr(item.id)}" title="Озвучить" aria-label="Озвучить слово">
            ${iconSpeaker(15)}
          </button>
          <button type="button" class="icon-btn icon-btn--sm" data-vocab-delete="${escapeAttr(item.id)}" title="Удалить из словаря" aria-label="Удалить слово">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
            </svg>
          </button>
        </div>
      </div>

      ${(item.formNote || showLemma) ? `
        <div>
          <span class="form-badge">${escapeHtml(item.formNote || `форма от ${item.lemma}`)}</span>
        </div>
      ` : ''}

      <div class="vocab-card__translation">${escapeHtml(item.translation || '—')}</div>

      ${item.contextSentence ? `
        <div class="vocab-card__quote">
          <div>${highlightWordInText(item.contextSentence, item.word)}</div>
          ${item.contextTranslation ? `<div class="vocab-card__quote-ru">${escapeHtml(item.contextTranslation)}</div>` : ''}
        </div>
      ` : ''}

      <div class="vocab-card__footer">
        <span class="vocab-card__book" title="${escapeAttr(item.bookTitle || 'Без книги')}">
          ${escapeHtml(item.bookTitle || 'Личный словарь')}
        </span>
        <span class="vocab-status vocab-status--${escapeAttr(status)}">${statusLabel}</span>
      </div>
    </article>
  `;
}

function filterVocabItems(items) {
  const q = vocabSearch.trim().toLowerCase();
  return items.filter((item) => {
    if (vocabBookFilter !== 'all' && item.bookId !== vocabBookFilter) {
      return false;
    }
    if (vocabStatusFilter !== 'all' && (item.status || 'new') !== vocabStatusFilter) {
      return false;
    }
    if (q) {
      const hay = `${item.word || ''} ${item.lemma || ''} ${item.translation || ''} ${item.contextSentence || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function bindVocabEvents(container) {
  const searchInput = container.querySelector('#vocab-search-input');
  searchInput?.addEventListener('input', () => {
    vocabSearch = searchInput.value;
    updateVocabListOnly(container);
  });

  const bookSelect = container.querySelector('#vocab-book-select');
  bookSelect?.addEventListener('change', () => {
    vocabBookFilter = bookSelect.value;
    updateVocabListOnly(container);
  });

  container.querySelector('#btn-vocab-start-fc')?.addEventListener('click', () => {
    vocabCallbacks.onGoToFlashcards();
  });

  const syncLexiBtn = container.querySelector('#btn-vocab-sync-lexilab');
  syncLexiBtn?.addEventListener('click', async () => {
    syncLexiBtn.disabled = true;
    const prevLabel = syncLexiBtn.textContent;
    syncLexiBtn.textContent = 'Синхронизация...';
    try {
      const items = await getAllVocab();
      const res = await syncAllToLexiLab(items, { throwOnError: true });
      if (res.gistSynced) {
        showToast(`Синхронизировано с LexiLab (${items.length} ${pluralWord(items.length)})`, 'success');
      } else if (res.localCount > 0) {
        showToast(`Синхронизировано с LexiLab (${res.localCount} ${pluralWord(res.localCount)})`, 'success');
      } else {
        showToast(`Синхронизировано локально (${items.length} ${pluralWord(items.length)}). Для других устройств укажите код LL1:... в Настройках`, 'info');
      }
    } catch (err) {
      showToast(err?.message || 'Ошибка синхронизации с LexiLab', 'error');
    } finally {
      syncLexiBtn.disabled = false;
      syncLexiBtn.textContent = prevLabel;
    }
  });

  container.onclick = async (e) => {
    const goLib = e.target.closest('[data-vocab-action="go-library"]');
    if (goLib) {
      vocabCallbacks.onGoToLibrary();
      return;
    }

    const chip = e.target.closest('[data-vocab-status]');
    if (chip) {
      vocabStatusFilter = chip.dataset.vocabStatus;
      container.querySelectorAll('[data-vocab-status]').forEach((c) =>
        c.classList.toggle('is-active', c.dataset.vocabStatus === vocabStatusFilter)
      );
      updateVocabListOnly(container);
      return;
    }

    const exportBtn = e.target.closest('[data-vocab-export]');
    if (exportBtn) {
      const kind = exportBtn.dataset.vocabExport;
      const toExport = filterVocabItems(vocabItems);
      if (toExport.length === 0) {
        showToast('Нет слов для экспорта', 'info');
        return;
      }
      if (kind === 'csv') {
        exportVocabCSV(toExport);
      } else if (kind === 'anki') {
        exportVocabAnkiTSV(toExport);
      }
      return;
    }

    const openBtn = e.target.closest('[data-vocab-open]');
    if (openBtn) {
      const item = vocabItems.find((i) => i.id === openBtn.dataset.vocabOpen);
      if (item) {
        openWordDrawerForWord(item.word, {
          sentence: item.contextSentence || '',
          sentenceTranslation: item.contextTranslation || '',
          bookId: item.bookId,
          bookTitle: item.bookTitle,
        });
      }
      return;
    }

    const speakBtn = e.target.closest('[data-vocab-speak]');
    if (speakBtn) {
      const item = vocabItems.find((i) => i.id === speakBtn.dataset.vocabSpeak);
      if (item) {
        speakWord(item.word, { audioUrl: item.audioUrl || null });
      }
      return;
    }

    const delBtn = e.target.closest('[data-vocab-delete]');
    if (delBtn) {
      const id = delBtn.dataset.vocabDelete;
      try {
        await deleteVocabItem(id);
        showToast('Слово удалено из словаря', 'info');
        await renderVocabView();
      } catch {
        showToast('Не удалось удалить слово', 'error');
      }
    }
  };
}

function updateVocabListOnly(container) {
  const mount = container.querySelector('#vocab-list-mount');
  if (mount) {
    mount.innerHTML = renderVocabListHTML(filterVocabItems(vocabItems), vocabItems.length);
  }
}

/* --- Export Helpers (CSV with UTF-8 BOM & Anki TSV) --- */

function exportVocabCSV(items) {
  const headers = [
    'Word',
    'Lemma',
    'Transcription',
    'Translation',
    'PartOfSpeech',
    'FormNote',
    'ContextEN',
    'ContextRU',
    'Book',
    'Status',
  ];

  const csvCell = (val) => {
    const s = String(val ?? '').replace(/\r?\n/g, ' ');
    return `"${s.replace(/"/g, '""')}"`;
  };

  const rows = [
    headers.join(','),
    ...items.map((item) =>
      [
        item.word,
        item.lemma,
        item.phonetic,
        item.translation,
        item.partOfSpeech,
        item.formNote,
        item.contextSentence,
        item.contextTranslation,
        item.bookTitle,
        item.status,
      ]
        .map(csvCell)
        .join(',')
    ),
  ];

  const bom = '\uFEFF';
  triggerDownload(bom + rows.join('\r\n'), 'folio-vocabulary.csv', 'text/csv;charset=utf-8');
  showToast(`Экспортировано слов в CSV: ${items.length}`, 'success');
}

function exportVocabAnkiTSV(items) {
  const cleanField = (str) =>
    String(str ?? '')
      .replace(/\t/g, ' ')
      .replace(/\r?\n/g, '<br>')
      .trim();

  const lines = items.map((item) => {
    const frontParts = [`<b>${escapeHtml(item.word)}</b>`];
    if (item.phonetic) frontParts.push(`<span style="color:#666">${escapeHtml(item.phonetic)}</span>`);
    if (item.contextSentence) frontParts.push(`<i>${escapeHtml(item.contextSentence)}</i>`);

    const backParts = [`<b>${escapeHtml(item.translation || '')}</b>`];
    if (item.formNote) backParts.push(`[${escapeHtml(item.formNote)}]`);
    else if (item.lemma && item.lemma !== item.word?.toLowerCase()) backParts.push(`lemma: ${escapeHtml(item.lemma)}`);
    if (item.contextTranslation) backParts.push(`<i>${escapeHtml(item.contextTranslation)}</i>`);
    if (item.bookTitle) backParts.push(`<small>${escapeHtml(item.bookTitle)}</small>`);

    return `${cleanField(frontParts.join('<br>'))}\t${cleanField(backParts.join('<br>'))}`;
  });

  triggerDownload(lines.join('\n'), 'folio-anki-cards.tsv', 'text/tab-separated-values;charset=utf-8');
  showToast(`Экспортировано карточек для Anki: ${items.length}`, 'success');
}

function triggerDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* =========================================================================
 * 2. FLASHCARDS TRAINER VIEW (`#view-flashcards`)
 * ========================================================================= */

export async function renderFlashcardsView(callbacks = {}) {
  if (callbacks.onGoToLibrary) fcCallbacks.onGoToLibrary = callbacks.onGoToLibrary;
  if (callbacks.onGoToVocab) fcCallbacks.onGoToVocab = callbacks.onGoToVocab;

  cleanupFlashcardsListeners();
  fcPracticeAll = false;

  await startFlashcardsSession(false);
}

export function cleanupFlashcardsListeners() {
  stopSpeech();
  if (fcKeyHandler) {
    document.removeEventListener('keydown', fcKeyHandler);
    fcKeyHandler = null;
  }
}

async function startFlashcardsSession(practiceAll = false) {
  const container = document.getElementById('view-flashcards');
  if (!container) return;

  fcPracticeAll = practiceAll;
  const [due, all] = await Promise.all([getDueFlashcards(), getAllVocab()]);

  if (all.length === 0) {
    container.innerHTML = `
      <div class="fc-page">
        <div class="empty-state">
          <div class="empty-state__icon" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <rect x="3" y="4" width="18" height="14" rx="2"/>
              <line x1="8" y1="21" x2="16" y2="21"/>
              <line x1="12" y1="18" x2="12" y2="21"/>
            </svg>
          </div>
          <h3 class="empty-state__title">Нет карточек для повторения</h3>
          <p class="empty-state__text">Добавляйте слова в словарь во время чтения книг — здесь появится умный тренажёр с интервальным повторением.</p>
          <button type="button" class="btn btn--primary" id="fc-go-library">Перейти в библиотеку</button>
        </div>
      </div>
    `;
    container.querySelector('#fc-go-library')?.addEventListener('click', () => fcCallbacks.onGoToLibrary());
    return;
  }

  const source = practiceAll ? shuffleArray([...all]) : due;

  if (source.length === 0) {
    renderFlashcardsEmptyDue(container, all.length);
    return;
  }

  fcQueue = [...source];
  fcTotalInitial = source.length;
  fcReviewedCount = 0;
  fcFlipped = false;

  attachFlashcardsKeyboard();
  renderActiveFlashcard(container);
}

function renderFlashcardsEmptyDue(container, totalWords) {
  cleanupFlashcardsListeners();
  container.innerHTML = `
    <div class="fc-page">
      <div class="fc-complete">
        <div class="fc-complete__badge" aria-hidden="true">✓</div>
        <h2 class="fc-complete__title">На сегодня всё повторено!</h2>
        <p class="fc-complete__text">
          Все запланированные карточки пройдены. В вашем словаре ${totalWords} ${pluralWord(totalWords)} — вы можете провести свободную тренировку прямо сейчас.
        </p>
        <div class="fc-complete__actions">
          <button type="button" class="btn btn--primary" id="fc-practice-all">Повторить все слова</button>
          <button type="button" class="btn btn--secondary" id="fc-open-vocab">Открыть словарь</button>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#fc-practice-all')?.addEventListener('click', () => {
    startFlashcardsSession(true);
  });
  container.querySelector('#fc-open-vocab')?.addEventListener('click', () => {
    fcCallbacks.onGoToVocab();
  });
}

function renderFlashcardsSessionComplete(container) {
  cleanupFlashcardsListeners();
  container.innerHTML = `
    <div class="fc-page">
      <div class="fc-complete">
        <div class="fc-complete__badge" aria-hidden="true">★</div>
        <h2 class="fc-complete__title">Отличная тренировка!</h2>
        <p class="fc-complete__text">
          Вы повторили ${fcReviewedCount} ${pluralCard(fcReviewedCount)}. Алгоритм интервального повторения обновил расписание.
        </p>
        <div class="fc-complete__actions">
          <button type="button" class="btn btn--primary" id="fc-again-all">Повторить все слова</button>
          <button type="button" class="btn btn--secondary" id="fc-back-vocab">Мой словарь</button>
          <button type="button" class="btn btn--ghost" id="fc-back-lib">К книгам</button>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#fc-again-all')?.addEventListener('click', () => startFlashcardsSession(true));
  container.querySelector('#fc-back-vocab')?.addEventListener('click', () => fcCallbacks.onGoToVocab());
  container.querySelector('#fc-back-lib')?.addEventListener('click', () => fcCallbacks.onGoToLibrary());
}

function renderActiveFlashcard(container) {
  if (fcQueue.length === 0) {
    renderFlashcardsSessionComplete(container);
    return;
  }

  const card = fcQueue[0];
  fcFlipped = false;

  const progressPct = Math.min(100, Math.round((fcReviewedCount / Math.max(1, fcTotalInitial)) * 100));
  const intervals = previewNextIntervals(card);
  const examples = Array.isArray(card.examples) ? card.examples.slice(0, 2) : [];

  container.innerHTML = `
    <div class="fc-page">
      <header class="fc-header">
        <div class="fc-header__top">
          <h1 class="fc-title">${fcPracticeAll ? 'Повторение всех слов' : 'Карточки на сегодня'}</h1>
          <span class="fc-counter">Осталось: ${fcQueue.length}</span>
        </div>
        <div class="fc-progress">
          <div class="fc-progress__fill" style="width: ${progressPct}%"></div>
        </div>
      </header>

      <div class="fc-scene">
        <div class="fc-card" id="fc-card" role="button" tabindex="0" aria-label="Перевернуть карточку">
          <div class="fc-face fc-face--front">
            <div class="fc-eyebrow">Вспомните перевод</div>
            <div class="fc-word">${escapeHtml(card.word)}</div>
            ${card.phonetic ? `<div class="fc-ipa">${escapeHtml(card.phonetic)}</div>` : ''}
            <button type="button" class="fc-speak-btn" id="fc-speak-btn">
              ${iconSpeaker(15)}
              <span>Озвучить</span>
            </button>
            ${card.contextSentence ? `
              <div class="fc-context">${highlightWordInText(card.contextSentence, card.word)}</div>
            ` : ''}
            <div class="fc-flip-hint">Нажмите на карточку или Пробел, чтобы показать ответ</div>
          </div>

          <div class="fc-face fc-face--back">
            <div class="fc-eyebrow">${escapeHtml(card.word)}${card.phonetic ? ` · ${escapeHtml(card.phonetic)}` : ''}</div>
            <div class="fc-translation">${escapeHtml(card.translation || '—')}</div>
            ${card.formNote ? `<span class="form-badge">${escapeHtml(card.formNote)}</span>` : ''}
            ${card.contextTranslation ? `<div class="fc-context-ru">${escapeHtml(card.contextTranslation)}</div>` : ''}
            ${examples.length > 0 ? `
              <div class="fc-examples">
                ${examples
                  .map(
                    (ex) => `
                    <div class="example-card">
                      <div class="example-card__text">
                        <div class="example-en">${escapeHtml(ex.en || '')}</div>
                        ${ex.ru ? `<div class="example-ru">${escapeHtml(ex.ru)}</div>` : ''}
                      </div>
                    </div>
                  `
                  )
                  .join('')}
              </div>
            ` : ''}
            ${card.bookTitle ? `<div class="fc-book-tag">Из книги «${escapeHtml(card.bookTitle)}»</div>` : ''}
          </div>
        </div>
      </div>

      <div class="fc-ratings is-hidden" id="fc-ratings" aria-label="Оценка запоминания">
        <button type="button" class="fc-rate-btn fc-rate-btn--again" data-fc-quality="0">
          <span class="fc-rate-btn__label">Снова</span>
          <span class="fc-rate-btn__interval">Сейчас</span>
          <span class="fc-rate-btn__key">1</span>
        </button>
        <button type="button" class="fc-rate-btn fc-rate-btn--hard" data-fc-quality="3">
          <span class="fc-rate-btn__label">Трудно</span>
          <span class="fc-rate-btn__interval">${intervals.hard}</span>
          <span class="fc-rate-btn__key">2</span>
        </button>
        <button type="button" class="fc-rate-btn fc-rate-btn--good" data-fc-quality="4">
          <span class="fc-rate-btn__label">Хорошо</span>
          <span class="fc-rate-btn__interval">${intervals.good}</span>
          <span class="fc-rate-btn__key">3</span>
        </button>
        <button type="button" class="fc-rate-btn fc-rate-btn--easy" data-fc-quality="5">
          <span class="fc-rate-btn__label">Легко</span>
          <span class="fc-rate-btn__interval">${intervals.easy}</span>
          <span class="fc-rate-btn__key">4</span>
        </button>
      </div>
    </div>
  `;

  // Auto-speak front word if enabled
  if (getSettings().autoSpeak) {
    speakWord(card.word, { audioUrl: card.audioUrl || null }).catch(() => {});
  }

  const cardEl = container.querySelector('#fc-card');
  const speakBtn = container.querySelector('#fc-speak-btn');

  speakBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    speakWord(card.word, { audioUrl: card.audioUrl || null });
  });

  cardEl?.addEventListener('click', () => {
    toggleCardFlip();
  });

  container.querySelectorAll('[data-fc-quality]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = Number(btn.dataset.fcQuality);
      rateCurrentCard(q, container);
    });
  });
}

function toggleCardFlip() {
  const cardEl = document.getElementById('fc-card');
  const ratingsEl = document.getElementById('fc-ratings');
  if (!cardEl) return;
  fcFlipped = !fcFlipped;
  cardEl.classList.toggle('is-flipped', fcFlipped);
  if (ratingsEl && fcFlipped) {
    ratingsEl.classList.remove('is-hidden');
  }
}

async function rateCurrentCard(quality, container) {
  if (!fcQueue.length) return;
  const card = fcQueue.shift();

  try {
    const updated = await recordFlashcardReview(card.id, quality);
    if (quality === 0) {
      // Re-insert failed card 2 slots later so user reviews it again in this session
      const insertAt = Math.min(2, fcQueue.length);
      fcQueue.splice(insertAt, 0, updated || card);
    } else {
      fcReviewedCount += 1;
    }
  } catch (err) {
    console.error('[Folio] Flashcard review save failed:', err);
    showToast('Не удалось сохранить результат повторения', 'error');
  }

  renderActiveFlashcard(container);
}

function attachFlashcardsKeyboard() {
  if (fcKeyHandler) {
    document.removeEventListener('keydown', fcKeyHandler);
  }

  fcKeyHandler = (e) => {
    const view = document.getElementById('view-flashcards');
    if (!view || view.hidden) return;
    if (!document.getElementById('settings-modal')?.hidden) return;
    if (!document.getElementById('word-drawer')?.hidden) return;

    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'Space') {
      e.preventDefault();
      toggleCardFlip();
      return;
    }

    if (e.key === 'r' || e.key === 'R' || e.key === 'к' || e.key === 'К') {
      const card = fcQueue[0];
      if (card) speakWord(card.word, { audioUrl: card.audioUrl || null });
      return;
    }

    if (!fcFlipped) return;

    const keyQuality = { '1': 0, '2': 3, '3': 4, '4': 5 };
    if (e.key in keyQuality) {
      e.preventDefault();
      rateCurrentCard(keyQuality[e.key], view);
    }
  };

  document.addEventListener('keydown', fcKeyHandler);
}

function previewNextIntervals(card) {
  const srs = card.srs || { easeFactor: 2.5, intervalDays: 0, repetitions: 0 };
  const calc = (q) => {
    let ef = typeof srs.easeFactor === 'number' ? srs.easeFactor : 2.5;
    let interval = typeof srs.intervalDays === 'number' ? srs.intervalDays : 0;
    const reps = typeof srs.repetitions === 'number' ? srs.repetitions : 0;
    const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
    ef = Math.max(1.3, ef + delta);

    if (reps === 0) interval = q === 5 ? 4 : 1;
    else if (reps === 1) interval = q === 3 ? 3 : q === 5 ? 8 : 6;
    else {
      const scaled = Math.round(interval * ef);
      if (q === 3) interval = Math.max(interval + 1, Math.round(interval * 1.2));
      else if (q === 5) interval = Math.max(scaled + 1, Math.round(scaled * 1.3));
      else interval = Math.max(1, scaled);
    }
    return formatDays(interval);
  };

  return {
    hard: calc(3),
    good: calc(4),
    easy: calc(5),
  };
}

/* =========================================================================
 * Helpers
 * ========================================================================= */

function formatDays(days) {
  if (days <= 1) return '1 дн.';
  if (days < 30) return `${days} дн.`;
  const months = Math.round(days / 30);
  return `${months} мес.`;
}

function pluralWord(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'слово';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'слова';
  return 'слов';
}

function pluralCard(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'карточку';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'карточки';
  return 'карточек';
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function highlightWordInText(sentence, targetWord) {
  const safe = escapeHtml(sentence);
  const cleanTarget = String(targetWord || '').trim();
  if (!cleanTarget) return safe;
  const escapedRe = escapeHtml(cleanTarget).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return safe.replace(new RegExp(`(${escapedRe})`, 'i'), '<mark>$1</mark>');
  } catch {
    return safe;
  }
}

function iconSpeaker(size = 15) {
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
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
