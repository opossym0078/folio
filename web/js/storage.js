/**
 * Folio IndexedDB persistence layer (`folio_reader_db` v1)
 * Stores:
 *  - `books` (keyPath: `id`)
 *  - `vocab` (keyPath: `id`)
 *  - `cache` (keyPath: `key`) — 14-day TTL for dictionary & translation lookups
 */

import { getDemoBooks } from './demo-books.js';
import { getSettings } from './config.js';
import { pushWordToLexiLab, removeWordFromLexiLab } from './lexilab-sync.js';

const DB_NAME = 'folio_reader_db';
const DB_VERSION = 1;
const STORE_BOOKS = 'books';
const STORE_VOCAB = 'vocab';
const STORE_CACHE = 'cache';
const DEMOS_CLEARED_KEY = 'folio_demos_cleared';
const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let dbPromise = null;

function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function dispatchEventSafe(name, detail) {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    }
  } catch {
    // Ignore outside browser context.
  }
}

function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        const booksStore = db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
        booksStore.createIndex('lastReadAt', 'lastReadAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_VOCAB)) {
        const vocabStore = db.createObjectStore(STORE_VOCAB, { keyPath: 'id' });
        vocabStore.createIndex('lemma', 'lemma', { unique: false });
        vocabStore.createIndex('bookId', 'bookId', { unique: false });
        vocabStore.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_CACHE)) {
        db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Failed to open IndexedDB'));
    };
  });

  return dbPromise;
}

function runTransaction(storeName, mode, executor) {
  return openDatabase().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let resultValue;

        try {
          const req = executor(store, tx);
          if (req && typeof req === 'object' && 'onsuccess' in req) {
            req.onsuccess = () => {
              resultValue = req.result;
            };
          } else {
            resultValue = req;
          }
        } catch (err) {
          tx.abort();
          reject(err);
          return;
        }

        tx.oncomplete = () => resolve(resultValue);
        tx.onerror = () => reject(tx.error || new Error(`IndexedDB tx error on ${storeName}`));
        tx.onabort = () => reject(tx.error || new Error(`IndexedDB tx aborted on ${storeName}`));
      })
  );
}

function defaultProgress() {
  return {
    chapterIndex: 0,
    paragraphIndex: 0,
    pageIndex: 0,
    scrollRatio: 0,
    percent: 0,
  };
}

function countBookWords(chapters) {
  if (!Array.isArray(chapters)) return 0;
  let total = 0;
  for (const ch of chapters) {
    if (!Array.isArray(ch?.paragraphs)) continue;
    for (const p of ch.paragraphs) {
      if (typeof p?.text === 'string' && p.text.trim()) {
        total += p.text.trim().split(/\s+/).length;
      }
    }
  }
  return total;
}

function demosWereCleared() {
  try {
    return window.localStorage.getItem(DEMOS_CLEARED_KEY) === '1';
  } catch {
    return false;
  }
}

function markDemosCleared() {
  try {
    window.localStorage.setItem(DEMOS_CLEARED_KEY, '1');
  } catch {
    // Ignore storage restriction.
  }
}

/**
 * Initialize IndexedDB and seed the 2 public-domain demo books when library
 * is empty and the user has not explicitly deleted demo books.
 */
export async function initStorage() {
  const db = await openDatabase();
  const count = await runTransaction(STORE_BOOKS, 'readonly', (store) => store.count());

  if (count === 0 && !demosWereCleared()) {
    const demoBooks = getDemoBooks();
    await runTransaction(STORE_BOOKS, 'readwrite', (store) => {
      for (const book of demoBooks) {
        store.put(book);
      }
    });
    dispatchEventSafe('folio:books-changed', { action: 'seed', count: demoBooks.length });
  }

  return db;
}

/* =========================================================================
 * Books API
 * ========================================================================= */

export async function getAllBooks() {
  const books = await runTransaction(STORE_BOOKS, 'readonly', (store) => store.getAll());
  return (books || []).sort(
    (a, b) => (b.lastReadAt || b.createdAt || 0) - (a.lastReadAt || a.createdAt || 0)
  );
}

export async function getBook(id) {
  if (!id) return null;
  const book = await runTransaction(STORE_BOOKS, 'readonly', (store) => store.get(id));
  return book || null;
}

export async function saveBook(book) {
  if (!book || typeof book !== 'object') {
    throw new Error('Invalid book object');
  }

  const now = Date.now();
  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  const record = {
    id: book.id || generateId('book'),
    title: String(book.title || 'Untitled Book').trim(),
    author: String(book.author || 'Unknown Author').trim(),
    format: String(book.format || 'txt').toLowerCase(),
    coverColor: book.coverColor || '#8B4A32',
    coverImage: book.coverImage || null,
    createdAt: book.createdAt || now,
    lastReadAt: book.lastReadAt || now,
    wordCount:
      typeof book.wordCount === 'number' && book.wordCount > 0
        ? book.wordCount
        : countBookWords(chapters),
    isDemo: Boolean(book.isDemo),
    chapters,
    progress: { ...defaultProgress(), ...(book.progress || {}) },
    bookmarks: Array.isArray(book.bookmarks) ? book.bookmarks : [],
  };

  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(record));
  dispatchEventSafe('folio:books-changed', { action: 'save', id: record.id });
  return record;
}

export async function deleteBook(id) {
  if (!id) return;
  const existing = await getBook(id);
  if (existing && existing.isDemo) {
    markDemosCleared();
  }
  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.delete(id));
  dispatchEventSafe('folio:books-changed', { action: 'delete', id });
}

export async function updateBookProgress(bookId, progress = {}) {
  const book = await getBook(bookId);
  if (!book) return null;

  book.progress = {
    ...defaultProgress(),
    ...(book.progress || {}),
    ...(progress && typeof progress === 'object' ? progress : {}),
  };
  book.lastReadAt = Date.now();

  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(book));
  return book;
}

/**
 * Update a book's editable metadata fields (`title`, `author`, `coverColor`, `coverImage`),
 * persist via `saveBook()`, broadcast `folio:books-changed`, and return the updated book.
 */
export async function updateBookMetadata(
  bookId,
  { title, author, coverColor, coverImage } = {}
) {
  const book = await getBook(bookId);
  if (!book) return null;

  if (title !== undefined) {
    const cleanTitle = String(title).trim();
    if (cleanTitle) {
      book.title = cleanTitle;
    }
  }
  if (author !== undefined) {
    book.author = String(author).trim();
  }
  if (coverColor !== undefined) {
    book.coverColor = coverColor || book.coverColor;
  }
  if (coverImage !== undefined) {
    book.coverImage = coverImage || null;
  }

  return saveBook(book);
}

export async function addBookmark(bookId, bookmark = {}) {
  const book = await getBook(bookId);
  if (!book) return null;

  if (!Array.isArray(book.bookmarks)) {
    book.bookmarks = [];
  }

  const chapterIndex = Number.isFinite(bookmark.chapterIndex) ? bookmark.chapterIndex : 0;
  const paragraphIndex = Number.isFinite(bookmark.paragraphIndex) ? bookmark.paragraphIndex : 0;

  const duplicate = book.bookmarks.find(
    (bm) => bm.chapterIndex === chapterIndex && bm.paragraphIndex === paragraphIndex
  );
  if (duplicate) {
    return duplicate;
  }

  const entry = {
    ...bookmark,
    id: bookmark.id || generateId('bm'),
    chapterIndex,
    paragraphIndex,
    pageIndex: Number.isFinite(bookmark.pageIndex) ? bookmark.pageIndex : 0,
    chapterTitle: bookmark.chapterTitle || book.chapters?.[chapterIndex]?.title || '',
    excerpt: String(bookmark.excerpt || '').trim().slice(0, 180),
    createdAt: bookmark.createdAt || Date.now(),
  };

  book.bookmarks.push(entry);
  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(book));
  dispatchEventSafe('folio:books-changed', { action: 'bookmark-add', id: bookId, bookmark: entry });
  return entry;
}

export async function removeBookmark(bookId, bookmarkId) {
  const book = await getBook(bookId);
  if (!book) return [];

  const list = Array.isArray(book.bookmarks) ? book.bookmarks : [];
  book.bookmarks = list.filter((bm) => bm.id !== bookmarkId);
  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(book));
  dispatchEventSafe('folio:books-changed', { action: 'bookmark-remove', id: bookId, bookmarkId });
  return book.bookmarks;
}

/* =========================================================================
 * Vocabulary & SM-2 Spaced Repetition API
 * ========================================================================= */

function normalizeKeyToken(text) {
  return String(text || '')
    .trim()
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .toLowerCase();
}

export async function getAllVocab() {
  const items = await runTransaction(STORE_VOCAB, 'readonly', (store) => store.getAll());
  return (items || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function getVocabByLemma(lemma) {
  const norm = normalizeKeyToken(lemma);
  if (!norm) return null;

  const direct = await runTransaction(STORE_VOCAB, 'readonly', (store) =>
    store.get(`vocab_${norm}`)
  );
  if (direct) return direct;

  const all = await getAllVocab();
  return (
    all.find(
      (item) =>
        item.lemma === norm ||
        normalizeKeyToken(item.word) === norm ||
        (Array.isArray(item.forms) && item.forms.includes(norm))
    ) || null
  );
}

export async function saveVocabItem(item) {
  if (!item || typeof item !== 'object') {
    throw new Error('Invalid vocab item');
  }

  const rawWord = String(item.word || item.lemma || '').trim();
  const normLemma = normalizeKeyToken(item.lemma || rawWord);
  if (!normLemma) {
    throw new Error('Vocabulary item requires a word or lemma');
  }

  const id = `vocab_${normLemma}`;
  const existing = await runTransaction(STORE_VOCAB, 'readonly', (store) => store.get(id));
  const now = Date.now();

  const formsSet = new Set(Array.isArray(existing?.forms) ? existing.forms : []);
  formsSet.add(normLemma);
  if (rawWord) formsSet.add(normalizeKeyToken(rawWord));
  if (Array.isArray(item.forms)) {
    for (const f of item.forms) {
      const nf = normalizeKeyToken(f);
      if (nf) formsSet.add(nf);
    }
  }

  const defaultSrs = {
    easeFactor: 2.5,
    intervalDays: 0,
    repetitions: 0,
    nextReviewAt: now,
    lastReviewedAt: null,
  };

  const record = {
    id,
    word: rawWord || existing?.word || normLemma,
    lemma: normLemma,
    forms: Array.from(formsSet),
    translation: item.translation || item.quickTranslation || existing?.translation || '',
    phonetic: item.phonetic || existing?.phonetic || '',
    audioUrl: item.audioUrl || existing?.audioUrl || null,
    partOfSpeech: item.partOfSpeech || item.partOfSpeechPrimary || existing?.partOfSpeech || '',
    formNote: item.formNote ?? existing?.formNote ?? '',
    contextSentence: item.contextSentence || existing?.contextSentence || '',
    contextTranslation: item.contextTranslation || existing?.contextTranslation || '',
    bookId: item.bookId ?? existing?.bookId ?? null,
    bookTitle: item.bookTitle || existing?.bookTitle || '',
    examples:
      Array.isArray(item.examples) && item.examples.length > 0
        ? item.examples
        : existing?.examples || [],
    createdAt: existing?.createdAt || item.createdAt || now,
    updatedAt: now,
    status: existing?.status || item.status || 'new',
    srs: existing?.srs ? { ...defaultSrs, ...existing.srs } : { ...defaultSrs, ...(item.srs || {}) },
  };

  await runTransaction(STORE_VOCAB, 'readwrite', (store) => store.put(record));
  dispatchEventSafe('folio:vocab-changed', { action: 'save', item: record });
  if (getSettings().lexilabAutoSync !== false) {
    pushWordToLexiLab(record).catch(() => {});
  }
  return record;
}

export async function deleteVocabItem(id) {
  if (!id) return;
  const key = id.startsWith('vocab_') ? id : `vocab_${normalizeKeyToken(id)}`;
  const existing = await runTransaction(STORE_VOCAB, 'readonly', (store) => store.get(key));
  await runTransaction(STORE_VOCAB, 'readwrite', (store) => store.delete(key));
  dispatchEventSafe('folio:vocab-changed', { action: 'delete', id: key });
  if (existing && getSettings().lexilabAutoSync !== false) {
    removeWordFromLexiLab(existing).catch(() => {});
  }
}

/**
 * Record an SM-2 flashcard review rating:
 *  - quality 0 = Again
 *  - quality 3 = Hard
 *  - quality 4 = Good
 *  - quality 5 = Easy
 * Updates `status` to `'mastered'` when `intervalDays >= 14`, else `'learning'`.
 */
export async function recordFlashcardReview(id, quality) {
  if (!id) return null;
  const key = id.startsWith('vocab_') ? id : `vocab_${normalizeKeyToken(id)}`;
  const item = await runTransaction(STORE_VOCAB, 'readonly', (store) => store.get(key));
  if (!item) return null;

  const q = Math.max(0, Math.min(5, Math.round(Number(quality) || 0)));
  const now = Date.now();
  const prev = item.srs || {
    easeFactor: 2.5,
    intervalDays: 0,
    repetitions: 0,
    nextReviewAt: now,
    lastReviewedAt: null,
  };

  let easeFactor = typeof prev.easeFactor === 'number' ? prev.easeFactor : 2.5;
  let intervalDays = typeof prev.intervalDays === 'number' ? prev.intervalDays : 0;
  let repetitions = typeof prev.repetitions === 'number' ? prev.repetitions : 0;
  let nextReviewAt = now;

  if (q < 3) {
    // Lapse / Again: reset streak and review again in this session.
    repetitions = 0;
    intervalDays = 0;
    easeFactor = Math.max(1.3, +(easeFactor - 0.2).toFixed(2));
    nextReviewAt = now;
  } else {
    // Standard SM-2 ease factor update
    const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
    easeFactor = Math.max(1.3, +(easeFactor + delta).toFixed(2));

    if (repetitions === 0) {
      intervalDays = q === 5 ? 4 : 1;
    } else if (repetitions === 1) {
      intervalDays = q === 3 ? 3 : q === 5 ? 8 : 6;
    } else {
      const scaled = Math.round(intervalDays * easeFactor);
      if (q === 3) {
        intervalDays = Math.max(intervalDays + 1, Math.round(intervalDays * 1.2));
      } else if (q === 5) {
        intervalDays = Math.max(scaled + 1, Math.round(scaled * 1.3));
      } else {
        intervalDays = Math.max(1, scaled);
      }
    }

    repetitions += 1;
    nextReviewAt = now + intervalDays * DAY_MS;
  }

  item.srs = {
    easeFactor,
    intervalDays,
    repetitions,
    nextReviewAt,
    lastReviewedAt: now,
  };
  item.status = intervalDays >= 14 ? 'mastered' : 'learning';
  item.updatedAt = now;

  await runTransaction(STORE_VOCAB, 'readwrite', (store) => store.put(item));
  dispatchEventSafe('folio:vocab-changed', { action: 'review', item });
  return item;
}

export async function getDueFlashcards() {
  const now = Date.now();
  const all = await getAllVocab();
  return all
    .filter((item) => (item.srs?.nextReviewAt ?? 0) <= now)
    .sort((a, b) => (a.srs?.nextReviewAt ?? 0) - (b.srs?.nextReviewAt ?? 0));
}

export async function getSavedWordSet() {
  const all = await getAllVocab();
  const set = new Set();
  for (const item of all) {
    if (item.lemma) set.add(normalizeKeyToken(item.lemma));
    if (item.word) set.add(normalizeKeyToken(item.word));
    if (Array.isArray(item.forms)) {
      for (const form of item.forms) {
        if (form) set.add(normalizeKeyToken(form));
      }
    }
  }
  return set;
}

/* =========================================================================
 * Lookup / Translation Cache API (14-day TTL)
 * ========================================================================= */

export async function getCachedLookup(key) {
  if (!key) return null;
  try {
    const record = await runTransaction(STORE_CACHE, 'readonly', (store) => store.get(key));
    if (!record) return null;
    if (record.expiresAt && record.expiresAt < Date.now()) {
      runTransaction(STORE_CACHE, 'readwrite', (store) => store.delete(key)).catch(() => {});
      return null;
    }
    return record.value ?? null;
  } catch {
    return null;
  }
}

export async function setCachedLookup(key, value, ttlMs = CACHE_TTL_MS) {
  if (!key) return;
  try {
    const now = Date.now();
    await runTransaction(STORE_CACHE, 'readwrite', (store) =>
      store.put({
        key,
        value,
        cachedAt: now,
        expiresAt: now + ttlMs,
      })
    );
  } catch {
    // Cache writes are best-effort.
  }
}
