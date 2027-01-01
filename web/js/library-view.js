/**
 * Folio — Library Bookshelf (`#view-library`) & Dedicated Upload Studio (`#view-upload`)
 */

import { COVER_COLORS } from './config.js';
import {
  getAllBooks,
  getBook,
  saveBook,
  deleteBook,
  updateBookMetadata,
} from './storage.js';
import { parseBookFile, SUPPORTED_EXTENSIONS } from './parsers.js';
import { getReaderContextActions } from './reader-view.js';
import { showToast, showConfirmDialog } from './app.js';

const FORMAT_LABELS = ['PDF', 'EPUB', 'FB2', 'DOCX', 'TXT', 'MD'];

const FORMAT_CARDS = [
  {
    badge: 'PDF',
    name: 'Smart Reflow',
    desc: 'Убирает колонтитулы и номера страниц, склеивает переносы слов и строит удобные абзацы.',
  },
  {
    badge: 'EPUB',
    name: 'Электронная книга',
    desc: 'Сохраняет оглавление, структуру глав, заголовки, цитаты и оригинальную обложку.',
  },
  {
    badge: 'FB2',
    name: 'FictionBook XML',
    desc: 'Мгновенно извлекает секции, названия глав, эпиграфы, цитаты и встроенную обложку.',
  },
  {
    badge: 'DOCX',
    name: 'Microsoft Word',
    desc: 'Разбивает текст по стилям заголовков и аккуратно переносит все абзацы книги.',
  },
  {
    badge: 'TXT · MD',
    name: 'Текст и Markdown',
    desc: 'Автоматически находит главы по заголовкам и формирует сбалансированные разделы.',
  },
];

let cachedBooks = [];
let searchQuery = '';
let isUploading = false;
let currentCallbacks = {
  onOpenBook: () => {},
  onGoToUpload: () => {},
};

/* =========================================================================
 * 1. CLEAN LIBRARY VIEW (`#view-library`)
 * ========================================================================= */

export async function renderLibraryView(callbacks = {}) {
  if (callbacks.onOpenBook) currentCallbacks.onOpenBook = callbacks.onOpenBook;
  if (callbacks.onGoToUpload) currentCallbacks.onGoToUpload = callbacks.onGoToUpload;

  const container = document.getElementById('view-library');
  if (!container) return;

  try {
    cachedBooks = await getAllBooks();
  } catch (err) {
    console.error('[Folio] Failed to load books:', err);
    cachedBooks = [];
  }

  const recentBook = getFeaturedBook(cachedBooks);

  container.innerHTML = `
    <div class="library-page">
      <header class="library-hero">
        <div>
          <div class="library-hero__eyebrow">Личная библиотека</div>
          <h1 class="library-hero__title">Читайте английские книги с удовольствием</h1>
          <p class="library-hero__subtitle">
            Нажимайте на любое слово для мгновенного перевода, озвучки, разбора времён и сохранения в словарь.
          </p>
        </div>
        <div class="library-hero__actions">
          <button type="button" class="btn btn--primary" id="btn-library-go-upload">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19"/>
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            <span>Загрузить книгу</span>
          </button>
        </div>
      </header>

      ${recentBook ? renderContinueCardHTML(recentBook) : ''}

      <section aria-label="Книжная полка">
        <div class="library-section-header">
          <h2 class="library-section-title">
            Книжная полка
            <span class="library-count-pill" id="library-book-count">${cachedBooks.length}</span>
          </h2>
          ${cachedBooks.length > 0 ? `
            <div class="search-field library-search">
              <svg class="search-field__icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <circle cx="11" cy="11" r="8"/>
                <line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
              <input id="library-search-input" class="search-field__input" type="search"
                placeholder="Поиск книг и авторов..."
                value="${escapeAttr(searchQuery)}"
                aria-label="Поиск книг">
            </div>
          ` : ''}
        </div>

        <div id="library-books-mount" style="margin-top: 20px;">
          ${renderBooksGridHTML(filterBooks(cachedBooks, searchQuery))}
        </div>
      </section>
    </div>
  `;

  bindLibraryEvents(container);
}

/* =========================================================================
 * 2. DEDICATED UPLOAD STUDIO VIEW (`#view-upload`)
 * ========================================================================= */

export function renderUploadView(callbacksOrHandler = {}) {
  const onOpenBook =
    typeof callbacksOrHandler === 'function'
      ? callbacksOrHandler
      : callbacksOrHandler.onOpenBook || currentCallbacks.onOpenBook;
  if (onOpenBook) currentCallbacks.onOpenBook = onOpenBook;

  const container = document.getElementById('view-upload');
  if (!container) return;

  const acceptList = Array.isArray(SUPPORTED_EXTENSIONS)
    ? SUPPORTED_EXTENSIONS.join(',')
    : '.pdf,.epub,.fb2,.docx,.txt,.md';

  container.innerHTML = `
    <div class="upload-page">
      <header class="upload-hero">
        <div class="upload-hero__eyebrow">Импорт книг</div>
        <h1 class="upload-hero__title">Загрузите книгу на английском</h1>
        <p class="upload-hero__subtitle">
          Выберите файл с устройства или перетащите его сюда — книга аккуратно обработается и сразу откроется для чтения.
        </p>
      </header>

      <div class="upload-dropzone upload-dropzone--hero" id="book-dropzone" role="button" tabindex="0" aria-label="Загрузить книгу">
        <input id="book-file-input" type="file" accept="${escapeAttr(acceptList)}" hidden>
        <div class="upload-dropzone__icon" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="17 8 12 3 7 8"/>
            <line x1="12" y1="3" x2="12" y2="15"/>
          </svg>
        </div>
        <div class="upload-dropzone__title">Перетащите файл сюда или нажмите для выбора</div>
        <div class="upload-dropzone__hint">Поддерживаются популярные форматы электронных книг и документов</div>
        <div class="format-pills" aria-label="Поддерживаемые форматы">
          ${FORMAT_LABELS.map((fmt) => `<span class="format-pill">${fmt}</span>`).join('')}
        </div>
        <div class="upload-progress" id="upload-progress" hidden>
          <div class="upload-progress__label" id="upload-progress-label">Обработка книги...</div>
          <div class="progress-bar">
            <div class="progress-bar__fill" id="upload-progress-fill" style="width: 12%"></div>
          </div>
        </div>
      </div>

      <section class="upload-formats-section" aria-label="Возможности форматов">
        <h2 class="upload-formats-title">Умная обработка форматов (Smart Reflow)</h2>
        <div class="upload-formats-grid">
          ${FORMAT_CARDS.map(
            (card) => `
            <article class="upload-format-card">
              <div class="upload-format-card__head">
                <span class="upload-format-card__badge">${escapeHtml(card.badge)}</span>
                <span class="upload-format-card__name">${escapeHtml(card.name)}</span>
              </div>
              <p class="upload-format-card__desc">${escapeHtml(card.desc)}</p>
            </article>
          `
          ).join('')}
        </div>
      </section>

      <div class="upload-tip-banner">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink: 0; color: var(--accent);" aria-hidden="true">
          <circle cx="12" cy="12" r="10"/>
          <line x1="12" y1="16" x2="12" y2="12"/>
          <line x1="12" y1="8" x2="12.01" y2="8"/>
        </svg>
        <span>
          Все загруженные книги сохраняются локально прямо в вашем браузере (IndexedDB) и доступны для чтения офлайн.
        </span>
      </div>
    </div>
  `;

  bindUploadDropzoneEvents(container);
}

/* =========================================================================
 * Sub-renderers
 * ========================================================================= */

function getFeaturedBook(books) {
  if (!books || books.length === 0) return null;
  const started = books.find((b) => (b.progress?.percent || 0) > 0);
  return started || books[0];
}

function renderCoverHTML(book, compact = false) {
  const formatLabel = formatBadgeText(book.format);
  const coverColor = book.coverColor || '#7B4B3A';

  if (book.coverImage) {
    return `
      <div class="book-cover book-cover--image" style="--cover-color: ${escapeAttr(coverColor)}">
        <img class="book-cover__img" src="${escapeAttr(book.coverImage)}" alt="${escapeAttr(book.title)}" loading="lazy">
      </div>
    `;
  }

  return `
    <div class="book-cover" style="--cover-color: ${escapeAttr(coverColor)}">
      <div class="book-cover__top">
        <span class="book-cover__badge">${escapeHtml(formatLabel)}</span>
      </div>
      <div class="book-cover__content">
        <div class="book-cover__title" ${compact ? 'style="font-size: 13px; -webkit-line-clamp: 3;"' : ''}>${escapeHtml(book.title)}</div>
      </div>
      <div class="book-cover__author">${escapeHtml(book.author || 'Неизвестный автор')}</div>
    </div>
  `;
}

function renderContinueCardHTML(book) {
  const percent = clampPercent(book.progress?.percent);
  const chIdx = Math.max(0, Math.min(book.progress?.chapterIndex || 0, (book.chapters?.length || 1) - 1));
  const chapterTitle = book.chapters?.[chIdx]?.title || `Глава ${chIdx + 1}`;
  const isStarted = percent > 0 || (book.progress?.chapterIndex || 0) > 0;

  return `
    <article class="continue-card" data-open-book="${escapeAttr(book.id)}" tabindex="0" role="button" aria-label="Открыть книгу ${escapeAttr(book.title)}">
      <div class="continue-card__cover">
        ${renderCoverHTML(book, true)}
      </div>
      <div class="continue-card__body">
        <div class="continue-card__eyebrow">${isStarted ? 'Продолжить чтение' : 'Рекомендуем начать'}</div>
        <h2 class="continue-card__title">${escapeHtml(book.title)}</h2>
        <div class="continue-card__author">${escapeHtml(book.author || 'Неизвестный автор')}</div>
        <div class="continue-card__chapter">${escapeHtml(chapterTitle)}</div>
        <div class="continue-card__progress-row">
          <div class="progress-bar">
            <div class="progress-bar__fill" style="width: ${percent}%"></div>
          </div>
          <span class="continue-card__percent">${percent}%</span>
        </div>
      </div>
      <div class="continue-card__cta">
        <span class="btn btn--primary">${isStarted ? 'Продолжить чтение' : 'Читать'}</span>
      </div>
    </article>
  `;
}

function renderBooksGridHTML(books) {
  if (!books || books.length === 0) {
    if (searchQuery.trim()) {
      return `
        <div class="empty-state">
          <div class="empty-state__icon" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <circle cx="11" cy="11" r="8"/>
              <line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
          </div>
          <h3 class="empty-state__title">Ничего не найдено</h3>
          <p class="empty-state__text">По запросу «${escapeHtml(searchQuery.trim())}» книг на полке нет.</p>
        </div>
      `;
    }

    return `
      <div class="empty-state">
        <div class="empty-state__icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
          </svg>
        </div>
        <h3 class="empty-state__title">Книжная полка пока пуста</h3>
        <p class="empty-state__text">Загрузите книгу в формате PDF, EPUB, FB2, DOCX или TXT, чтобы начать чтение.</p>
        <button type="button" class="btn btn--primary" data-go-upload>Загрузить книгу</button>
      </div>
    `;
  }

  return `
    <div class="books-grid">
      ${books.map((book) => renderBookCardHTML(book)).join('')}
    </div>
  `;
}

function renderBookCardHTML(book) {
  const percent = clampPercent(book.progress?.percent);
  const wordsLabel = formatWordCount(book.wordCount);
  const formatLabel = formatBadgeText(book.format);

  return `
    <article class="book-card" data-open-book="${escapeAttr(book.id)}" data-book-id="${escapeAttr(book.id)}">
      <div style="position: relative;">
        ${renderCoverHTML(book, false)}
        <div class="book-card__actions">
          <button type="button" class="book-card__edit" data-edit-book="${escapeAttr(book.id)}"
            aria-label="Редактировать книгу ${escapeAttr(book.title)}" title="Редактировать книгу">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
          </button>
          <button type="button" class="book-card__delete" data-delete-book="${escapeAttr(book.id)}"
            aria-label="Удалить книгу ${escapeAttr(book.title)}" title="Удалить книгу">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              <path d="M10 11v6"/>
              <path d="M14 11v6"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="book-card__meta">
        <h3 class="book-card__title">${escapeHtml(book.title)}</h3>
        <div class="book-card__author">${escapeHtml(book.author || 'Неизвестный автор')}</div>
        <div class="book-card__footer">
          <span>${escapeHtml(formatLabel)} · ${escapeHtml(wordsLabel)}</span>
          <span>${percent}%</span>
        </div>
        <div class="book-card__progress">
          <div class="progress-bar">
            <div class="progress-bar__fill" style="width: ${percent}%"></div>
          </div>
        </div>
      </div>
    </article>
  `;
}

/* =========================================================================
 * Event Wiring
 * ========================================================================= */

function bindLibraryEvents(container) {
  container.querySelector('#btn-library-go-upload')?.addEventListener('click', () => {
    currentCallbacks.onGoToUpload();
  });

  const searchInput = container.querySelector('#library-search-input');
  searchInput?.addEventListener('input', () => {
    searchQuery = searchInput.value;
    const mount = container.querySelector('#library-books-mount');
    const filtered = filterBooks(cachedBooks, searchQuery);
    if (mount) {
      mount.innerHTML = renderBooksGridHTML(filtered);
    }
    const countPill = container.querySelector('#library-book-count');
    if (countPill) {
      countPill.textContent = String(filtered.length);
    }
  });

  container.onclick = async (e) => {
    if (e.target.closest('[data-go-upload]')) {
      currentCallbacks.onGoToUpload();
      return;
    }

    const editBtn = e.target.closest('[data-edit-book]');
    if (editBtn) {
      e.stopPropagation();
      const bookId = editBtn.dataset.editBook;
      if (bookId) openBookEditModal(bookId);
      return;
    }

    const deleteBtn = e.target.closest('[data-delete-book]');
    if (deleteBtn) {
      e.stopPropagation();
      const bookId = deleteBtn.dataset.deleteBook;
      const targetBook = cachedBooks.find((b) => b.id === bookId);
      const title = targetBook?.title || 'эту книгу';
      const confirmed = await showConfirmDialog({
        title: 'Удалить книгу?',
        message: `Книга «${title}» будет удалена из вашей библиотеки.`,
        confirmLabel: 'Удалить',
        cancelLabel: 'Отмена',
        danger: true,
      });
      if (!confirmed) return;

      try {
        await deleteBook(bookId);
        showToast('Книга удалена из библиотеки', 'info');
        await renderLibraryView();
      } catch (err) {
        console.error('[Folio] Delete book failed:', err);
        showToast('Не удалось удалить книгу', 'error');
      }
      return;
    }

    const card = e.target.closest('[data-open-book]');
    if (card) {
      const bookId = card.dataset.openBook;
      if (bookId) {
        currentCallbacks.onOpenBook(bookId);
      }
    }
  };

  container.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('.continue-card[data-open-book]');
      if (card) {
        e.preventDefault();
        currentCallbacks.onOpenBook(card.dataset.openBook);
      }
    }
  };
}

function bindUploadDropzoneEvents(container) {
  const dropzone = container.querySelector('#book-dropzone');
  const fileInput = container.querySelector('#book-file-input');
  if (!dropzone || !fileInput) return;

  dropzone.addEventListener('click', (e) => {
    if (isUploading) return;
    if (e.target === fileInput) return;
    fileInput.click();
  });

  dropzone.addEventListener('keydown', (e) => {
    if (isUploading) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) {
      handleBookUpload(file, container);
    }
    fileInput.value = '';
  });

  let dragDepth = 0;
  dropzone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (isUploading) return;
    dragDepth += 1;
    dropzone.classList.add('is-dragover');
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  dropzone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      dropzone.classList.remove('is-dragover');
    }
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropzone.classList.remove('is-dragover');
    if (isUploading) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleBookUpload(file, container);
    }
  });
}

/* =========================================================================
 * File Upload & Parsing Flow
 * ========================================================================= */

async function handleBookUpload(file, container) {
  const ext = getFileExtension(file.name);
  const allowed = Array.isArray(SUPPORTED_EXTENSIONS)
    ? SUPPORTED_EXTENSIONS
    : ['.pdf', '.epub', '.fb2', '.docx', '.txt', '.md'];

  if (!allowed.includes(ext)) {
    showToast(`Формат ${ext || 'файла'} не поддерживается. Используйте PDF, EPUB, FB2, DOCX, TXT или MD.`, 'error');
    return;
  }

  const dropzone = container.querySelector('#book-dropzone');
  const progressBox = container.querySelector('#upload-progress');
  const progressLabel = container.querySelector('#upload-progress-label');
  const progressFill = container.querySelector('#upload-progress-fill');

  isUploading = true;
  dropzone?.classList.add('is-loading');
  if (progressBox) progressBox.hidden = false;
  if (progressLabel) progressLabel.textContent = `Читаем «${file.name}»...`;
  if (progressFill) progressFill.style.width = '10%';

  const onProgress = (arg1, arg2) => {
    let percent = null;
    let label = null;

    if (typeof arg1 === 'number') {
      percent = arg1 <= 1 && arg1 > 0 ? Math.round(arg1 * 100) : Math.round(arg1);
      if (typeof arg2 === 'string') label = arg2;
    } else if (arg1 && typeof arg1 === 'object') {
      const p = arg1.percent ?? arg1.progress;
      if (typeof p === 'number') {
        percent = p <= 1 && p > 0 ? Math.round(p * 100) : Math.round(p);
      }
      label = arg1.message || arg1.stage || arg1.label || null;
    } else if (typeof arg1 === 'string') {
      label = arg1;
    }

    if (progressLabel && label) {
      progressLabel.textContent = label;
    }
    if (progressFill && percent !== null) {
      progressFill.style.width = `${Math.max(5, Math.min(100, percent))}%`;
    }
  };

  try {
    const parsedBook = await parseBookFile(file, onProgress);
    if (!parsedBook || !Array.isArray(parsedBook.chapters) || parsedBook.chapters.length === 0) {
      throw new Error('Не удалось извлечь текст из файла');
    }

    if (progressLabel) progressLabel.textContent = 'Сохраняем в библиотеку...';
    if (progressFill) progressFill.style.width = '96%';

    const saved = await saveBook(parsedBook);
    showToast(`Книга «${saved.title}» добавлена в библиотеку`, 'success');
    isUploading = false;
    currentCallbacks.onOpenBook(saved.id);
  } catch (err) {
    console.error('[Folio] Book parse failed:', err);
    isUploading = false;
    dropzone?.classList.remove('is-loading');
    if (progressBox) progressBox.hidden = true;
    showToast(err?.message || 'Ошибка при обработке книги', 'error');
  }
}

/* =========================================================================
 * Book Metadata & Cover Editor Modal (`#book-edit-modal`)
 * ========================================================================= */

export async function openBookEditModal(bookId) {
  const modal = document.getElementById('book-edit-modal');
  const backdrop = document.getElementById('book-edit-modal-backdrop');
  if (!modal || !backdrop || !bookId) return;

  const book = await getBook(bookId);
  if (!book) {
    showToast('Книга не найдена', 'error');
    return;
  }

  const draft = {
    title: String(book.title || ''),
    author: String(book.author || ''),
    coverColor: book.coverColor || COVER_COLORS[0] || '#7C4D3A',
    coverImage: book.coverImage || null,
    format: book.format || 'txt',
  };

  const closeModal = () => {
    modal.hidden = true;
    backdrop.hidden = true;
    modal.innerHTML = '';
    backdrop.onclick = null;
    document.removeEventListener('keydown', onKey, true);
  };

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeModal();
    }
  };

  const renderPreviewMarkup = () => renderCoverHTML(draft, true);

  modal.innerHTML = `
    <div class="dialog-modal__header">
      <h2 class="dialog-modal__title">Редактировать книгу</h2>
      <button type="button" class="icon-btn icon-btn--sm" id="btn-book-edit-close" aria-label="Закрыть">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>

    <div class="dialog-modal__body">
      <div class="book-edit-cover-row">
        <div class="book-edit-preview" id="book-edit-preview">
          ${renderPreviewMarkup()}
        </div>

        <div class="book-edit-cover-controls">
          <div class="setting-label" style="font-size: 12.5px;">Цвет переплёта</div>
          <div class="cover-swatches" role="radiogroup" aria-label="Цвет обложки">
            ${COVER_COLORS.map(
              (hex) => `
              <button type="button" class="cover-swatch ${draft.coverColor === hex && !draft.coverImage ? 'is-active' : ''}"
                data-cover-color="${escapeAttr(hex)}"
                style="background-color: ${escapeAttr(hex)};"
                aria-label="Цвет ${escapeAttr(hex)}"></button>
            `
            ).join('')}
          </div>

          <div class="book-edit-upload-row">
            <input type="file" id="book-edit-cover-input" accept="image/*" hidden>
            <button type="button" class="btn btn--secondary btn--sm" id="btn-book-edit-upload-cover">
              Своя обложка
            </button>
            <button type="button" class="btn btn--ghost btn--sm" id="btn-book-edit-reset-cover" ${draft.coverImage ? '' : 'hidden'}>
              Сбросить обложку
            </button>
          </div>
        </div>
      </div>

      <div class="setting-row setting-row--stack">
        <label class="setting-label" for="edit-book-title">Название книги</label>
        <input id="edit-book-title" class="setting-input" type="text" maxlength="160"
          value="${escapeAttr(draft.title)}" placeholder="Введите название">
      </div>

      <div class="setting-row setting-row--stack">
        <label class="setting-label" for="edit-book-author">Автор</label>
        <input id="edit-book-author" class="setting-input" type="text" maxlength="120"
          value="${escapeAttr(draft.author)}" placeholder="Неизвестный автор">
      </div>
    </div>

    <div class="dialog-modal__footer">
      <button type="button" class="btn btn--secondary btn--sm" id="btn-book-edit-cancel">Отмена</button>
      <button type="button" class="btn btn--primary btn--sm" id="btn-book-edit-save">Сохранить</button>
    </div>
  `;

  backdrop.hidden = false;
  modal.hidden = false;
  backdrop.onclick = closeModal;
  document.addEventListener('keydown', onKey, true);

  const previewEl = modal.querySelector('#book-edit-preview');
  const titleInput = modal.querySelector('#edit-book-title');
  const authorInput = modal.querySelector('#edit-book-author');
  const fileInput = modal.querySelector('#book-edit-cover-input');
  const resetCoverBtn = modal.querySelector('#btn-book-edit-reset-cover');

  const refreshPreview = () => {
    if (previewEl) previewEl.innerHTML = renderPreviewMarkup();
    if (resetCoverBtn) resetCoverBtn.hidden = !draft.coverImage;
  };

  modal.querySelector('#btn-book-edit-close')?.addEventListener('click', closeModal);
  modal.querySelector('#btn-book-edit-cancel')?.addEventListener('click', closeModal);

  titleInput?.addEventListener('input', () => {
    draft.title = titleInput.value;
    refreshPreview();
  });

  authorInput?.addEventListener('input', () => {
    draft.author = authorInput.value;
    refreshPreview();
  });

  modal.querySelectorAll('[data-cover-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      draft.coverColor = btn.dataset.coverColor;
      draft.coverImage = null;
      modal.querySelectorAll('[data-cover-color]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      refreshPreview();
    });
  });

  modal.querySelector('#btn-book-edit-upload-cover')?.addEventListener('click', () => {
    fileInput?.click();
  });

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      draft.coverImage = await resizeImageToDataUrl(file, 360, 0.82);
      modal.querySelectorAll('[data-cover-color]').forEach((b) => b.classList.remove('is-active'));
      refreshPreview();
    } catch {
      showToast('Не удалось загрузить изображение обложки', 'error');
    }
  });

  resetCoverBtn?.addEventListener('click', () => {
    draft.coverImage = null;
    modal.querySelectorAll('[data-cover-color]').forEach((b) =>
      b.classList.toggle('is-active', b.dataset.coverColor === draft.coverColor)
    );
    refreshPreview();
  });

  modal.querySelector('#btn-book-edit-save')?.addEventListener('click', async () => {
    const cleanTitle = draft.title.trim();
    if (!cleanTitle) {
      showToast('Введите название книги', 'error');
      titleInput?.focus();
      return;
    }

    try {
      const updated = await updateBookMetadata(bookId, {
        title: cleanTitle,
        author: draft.author.trim() || 'Неизвестный автор',
        coverColor: draft.coverColor,
        coverImage: draft.coverImage,
      });
      closeModal();
      getReaderContextActions()?.refreshBookTitle?.(updated);
      const libView = document.getElementById('view-library');
      if (libView && !libView.hidden) {
        await renderLibraryView();
      }
      showToast('Книга обновлена', 'success');
    } catch (err) {
      console.error('[Folio] Update book metadata failed:', err);
      showToast('Не удалось сохранить изменения', 'error');
    }
  });

  titleInput?.focus();
}

function resizeImageToDataUrl(file, maxDim = 360, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('FileReader error'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

/* =========================================================================
 * Helpers
 * ========================================================================= */

function filterBooks(books, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return books;
  return books.filter(
    (b) =>
      String(b.title || '').toLowerCase().includes(q) ||
      String(b.author || '').toLowerCase().includes(q)
  );
}

function getFileExtension(filename) {
  const idx = String(filename || '').lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

function formatBadgeText(format) {
  const f = String(format || 'txt').toLowerCase();
  if (f === 'demo') return 'DEMO';
  return f.toUpperCase();
}

function clampPercent(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function formatWordCount(count) {
  const n = Number(count) || 0;
  if (n <= 0) return 'книга';
  if (n >= 1000) {
    const k = (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace('.', ',');
    return `${k} тыс. слов`;
  }
  return `${n} слов`;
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
