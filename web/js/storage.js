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
const TOMBSTONES_STORAGE_KEY = 'folio_sync_tombstones_v1';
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
 * Sync Keys & Local Tombstones (`folio_sync_tombstones_v1`)
 * ========================================================================= */

function normalizeFingerprintText(text, maxLen) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function collectChapterSample(chapter, maxLen) {
  if (!chapter || !Array.isArray(chapter.paragraphs)) return '';
  let acc = '';
  for (const p of chapter.paragraphs) {
    if (typeof p?.text !== 'string' || !p.text.trim()) continue;
    acc += (acc ? ' ' : '') + p.text.trim();
    if (acc.length >= maxLen + 40) break;
  }
  return normalizeFingerprintText(acc, maxLen);
}

function dualFnv1aHex16(input) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const s = String(input || '');
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c ^ ((i * 31) & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compute a deterministic content-based sync key for a book so the same file
 * uploaded independently on desktop and mobile gets the exact same `syncKey`,
 * even after editing title or author.
 */
export function computeBookSyncKey(book) {
  if (!book || typeof book !== 'object') return 'bk_0000000000000000';
  if (book.isDemo && book.id) return String(book.id);

  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  const count = chapters.length;
  const firstSample = count > 0 ? collectChapterSample(chapters[0], 300) : '';
  const midSample = count > 1 ? collectChapterSample(chapters[Math.floor(count / 2)], 200) : '';
  const lastSample = count > 1 ? collectChapterSample(chapters[count - 1], 200) : '';

  const seed = `${count}|${firstSample}|${midSample}|${lastSample}`;
  if (!firstSample && !midSample && !lastSample) {
    return `bk_${dualFnv1aHex16(`${book.title || ''}|${book.author || ''}|${book.wordCount || 0}`)}`;
  }
  return `bk_${dualFnv1aHex16(seed)}`;
}

function emptyTombstones() {
  return { vocab: {}, books: {}, bookmarks: {} };
}

export function getSyncTombstones() {
  try {
    const raw = window.localStorage.getItem(TOMBSTONES_STORAGE_KEY);
    if (!raw) return emptyTombstones();
    const parsed = JSON.parse(raw);
    return {
      vocab: parsed?.vocab && typeof parsed.vocab === 'object' ? { ...parsed.vocab } : {},
      books: parsed?.books && typeof parsed.books === 'object' ? { ...parsed.books } : {},
      bookmarks:
        parsed?.bookmarks && typeof parsed.bookmarks === 'object' ? { ...parsed.bookmarks } : {},
    };
  } catch {
    return emptyTombstones();
  }
}

function saveSyncTombstones(tombstones) {
  try {
    window.localStorage.setItem(TOMBSTONES_STORAGE_KEY, JSON.stringify(tombstones));
  } catch {
    // Ignore storage quota errors.
  }
}

export function mergeSyncTombstones(remote = {}) {
  const local = getSyncTombstones();
  const merged = emptyTombstones();

  const mergeMap = (a = {}, b = {}) => {
    const out = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const ts = Math.max(Number(a[key]) || 0, Number(b[key]) || 0);
      if (ts > 0) out[key] = ts;
    }
    return out;
  };

  merged.vocab = mergeMap(local.vocab, remote?.vocab);
  merged.books = mergeMap(local.books, remote?.books);

  const bmKeys = new Set([
    ...Object.keys(local.bookmarks || {}),
    ...Object.keys(remote?.bookmarks || {}),
  ]);
  for (const sk of bmKeys) {
    const sub = mergeMap(local.bookmarks?.[sk], remote?.bookmarks?.[sk]);
    if (Object.keys(sub).length > 0) {
      merged.bookmarks[sk] = sub;
    }
  }

  saveSyncTombstones(merged);
  return merged;
}

function recordLocalTombstone(category, key, subKey = null, ts = Date.now()) {
  if (!key) return;
  const t = getSyncTombstones();
  if (category === 'bookmarks') {
    if (!subKey) return;
    if (!t.bookmarks[key] || typeof t.bookmarks[key] !== 'object') t.bookmarks[key] = {};
    t.bookmarks[key][subKey] = ts;
  } else if (t[category]) {
    t[category][key] = ts;
  }
  saveSyncTombstones(t);
}

function clearLocalTombstone(category, key, subKey = null) {
  if (!key) return;
  const t = getSyncTombstones();
  let changed = false;
  if (category === 'bookmarks') {
    if (subKey && t.bookmarks?.[key] && subKey in t.bookmarks[key]) {
      delete t.bookmarks[key][subKey];
      changed = true;
    }
  } else if (t[category] && key in t[category]) {
    delete t[category][key];
    changed = true;
  }
  if (changed) saveSyncTombstones(t);
}

function emitLocalDataChanged(detail) {
  dispatchEventSafe('folio:local-data-changed', detail);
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

export async function getBookBySyncKey(syncKey) {
  if (!syncKey) return null;
  const all = await getAllBooks();
  return all.find((b) => (b.syncKey || computeBookSyncKey(b)) === syncKey) || null;
}

export async function backfillBookSyncKeys() {
  const all = await getAllBooks();
  const updated = [];
  for (const book of all) {
    const sk = book.syncKey || computeBookSyncKey(book);
    const needsUpdate =
      book.syncKey !== sk ||
      typeof book.metaUpdatedAt !== 'number' ||
      typeof book.progressUpdatedAt !== 'number' ||
      !book.deletedBookmarks ||
      typeof book.deletedBookmarks !== 'object';
    if (needsUpdate) {
      const next = {
        ...book,
        syncKey: sk,
        metaUpdatedAt: typeof book.metaUpdatedAt === 'number' ? book.metaUpdatedAt : book.createdAt || 0,
        progressUpdatedAt:
          typeof book.progressUpdatedAt === 'number' ? book.progressUpdatedAt : book.lastReadAt || 0,
        deletedBookmarks:
          book.deletedBookmarks && typeof book.deletedBookmarks === 'object'
            ? { ...book.deletedBookmarks }
            : {},
      };
      await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(next));
      updated.push(next);
    } else {
      updated.push(book);
    }
  }
  return updated;
}

export async function saveBook(book, { silentSync = false } = {}) {
  if (!book || typeof book !== 'object') {
    throw new Error('Invalid book object');
  }

  const now = Date.now();
  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  const syncKey = book.syncKey || computeBookSyncKey({ ...book, chapters });
  const record = {
    id: book.id || generateId('book'),
    syncKey,
    title: String(book.title || 'Untitled Book').trim(),
    author: String(book.author || 'Unknown Author').trim(),
    format: String(book.format || 'txt').toLowerCase(),
    coverColor: book.coverColor || '#8B4A32',
    coverImage: book.coverImage || null,
    createdAt: book.createdAt || now,
    lastReadAt: book.lastReadAt || now,
    metaUpdatedAt: typeof book.metaUpdatedAt === 'number' ? book.metaUpdatedAt : now,
    progressUpdatedAt: typeof book.progressUpdatedAt === 'number' ? book.progressUpdatedAt : 0,
    wordCount:
      typeof book.wordCount === 'number' && book.wordCount > 0
        ? book.wordCount
        : countBookWords(chapters),
    isDemo: Boolean(book.isDemo),
    chapters,
    progress: { ...defaultProgress(), ...(book.progress || {}) },
    bookmarks: Array.isArray(book.bookmarks) ? book.bookmarks : [],
    deletedBookmarks:
      book.deletedBookmarks && typeof book.deletedBookmarks === 'object'
        ? { ...book.deletedBookmarks }
        : {},
  };

  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(record));
  dispatchEventSafe('folio:books-changed', { action: 'save', id: record.id });
  if (!silentSync) {
    clearLocalTombstone('books', record.syncKey);
    emitLocalDataChanged({ kind: 'book', id: record.id, syncKey: record.syncKey });
  }
  return record;
}

export async function putBookFromSync(record) {
  return saveBook(record, { silentSync: true });
}

export async function deleteBook(id, { silentSync = false } = {}) {
  if (!id) return;
  const existing = await getBook(id);
  if (existing && existing.isDemo && !silentSync) {
    markDemosCleared();
  }
  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.delete(id));
  dispatchEventSafe('folio:books-changed', { action: 'delete', id });
  if (!silentSync && existing) {
    const syncKey = existing.syncKey || computeBookSyncKey(existing);
    recordLocalTombstone('books', syncKey);
    emitLocalDataChanged({ kind: 'book', id, syncKey });
  }
}

export async function deleteBookFromSync(id) {
  return deleteBook(id, { silentSync: true });
}

export async function updateBookProgress(bookId, progress = {}, { silentSync = false } = {}) {
  const book = await getBook(bookId);
  if (!book) return null;

  const now = Date.now();
  const syncKey = book.syncKey || computeBookSyncKey(book);
  book.syncKey = syncKey;
  book.progress = {
    ...defaultProgress(),
    ...(book.progress || {}),
    ...(progress && typeof progress === 'object' ? progress : {}),
  };
  book.lastReadAt = now;
  book.progressUpdatedAt =
    typeof progress?.progressUpdatedAt === 'number' ? progress.progressUpdatedAt : now;
  if (!book.deletedBookmarks || typeof book.deletedBookmarks !== 'object') {
    book.deletedBookmarks = {};
  }

  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(book));
  if (!silentSync) {
    emitLocalDataChanged({ kind: 'progress', id: book.id, syncKey });
  }
  return book;
}

/**
 * Update a book's editable metadata fields (`title`, `author`, `coverColor`, `coverImage`),
 * persist via `saveBook()`, broadcast `folio:books-changed`, and return the updated book.
 */
export async function updateBookMetadata(
  bookId,
  { title, author, coverColor, coverImage } = {},
  { silentSync = false } = {}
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
  book.metaUpdatedAt = Date.now();

  return saveBook(book, { silentSync });
}

export async function addBookmark(bookId, bookmark = {}, { silentSync = false } = {}) {
  const book = await getBook(bookId);
  if (!book) return null;

  if (!Array.isArray(book.bookmarks)) {
    book.bookmarks = [];
  }
  if (!book.deletedBookmarks || typeof book.deletedBookmarks !== 'object') {
    book.deletedBookmarks = {};
  }
  const syncKey = book.syncKey || computeBookSyncKey(book);
  book.syncKey = syncKey;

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

  delete book.deletedBookmarks[entry.id];
  book.bookmarks.push(entry);
  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(book));
  dispatchEventSafe('folio:books-changed', { action: 'bookmark-add', id: bookId, bookmark: entry });
  if (!silentSync) {
    clearLocalTombstone('bookmarks', syncKey, entry.id);
    emitLocalDataChanged({ kind: 'bookmark', id: entry.id, syncKey });
  }
  return entry;
}

export async function removeBookmark(bookId, bookmarkId, { silentSync = false } = {}) {
  const book = await getBook(bookId);
  if (!book) return [];

  const now = Date.now();
  const syncKey = book.syncKey || computeBookSyncKey(book);
  book.syncKey = syncKey;
  if (!book.deletedBookmarks || typeof book.deletedBookmarks !== 'object') {
    book.deletedBookmarks = {};
  }

  const list = Array.isArray(book.bookmarks) ? book.bookmarks : [];
  book.bookmarks = list.filter((bm) => bm.id !== bookmarkId);
  if (bookmarkId) {
    book.deletedBookmarks[bookmarkId] = now;
  }

  await runTransaction(STORE_BOOKS, 'readwrite', (store) => store.put(book));
  dispatchEventSafe('folio:books-changed', { action: 'bookmark-remove', id: bookId, bookmarkId });
  if (!silentSync && bookmarkId) {
    recordLocalTombstone('bookmarks', syncKey, bookmarkId, now);
    emitLocalDataChanged({ kind: 'bookmark', id: bookmarkId, syncKey });
  }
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

export async function saveVocabItem(item, { silentSync = false } = {}) {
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
    updatedAt: silentSync && typeof item.updatedAt === 'number' ? item.updatedAt : now,
    status: silentSync ? (item.status || existing?.status || 'new') : (existing?.status || item.status || 'new'),
    srs: silentSync && item.srs
      ? { ...defaultSrs, ...item.srs }
      : existing?.srs
        ? { ...defaultSrs, ...existing.srs }
        : { ...defaultSrs, ...(item.srs || {}) },
  };

  await runTransaction(STORE_VOCAB, 'readwrite', (store) => store.put(record));
  dispatchEventSafe('folio:vocab-changed', { action: 'save', item: record });
  if (!silentSync) {
    clearLocalTombstone('vocab', record.id);
    emitLocalDataChanged({ kind: 'vocab', id: record.id });
    if (getSettings().lexilabAutoSync !== false) {
      pushWordToLexiLab(record).catch(() => {});
    }
  }
  return record;
}

export async function putVocabFromSync(record) {
  return saveVocabItem(record, { silentSync: true });
}

export async function deleteVocabItem(id, { silentSync = false } = {}) {
  if (!id) return;
  const key = id.startsWith('vocab_') ? id : `vocab_${normalizeKeyToken(id)}`;
  const existing = await runTransaction(STORE_VOCAB, 'readonly', (store) => store.get(key));
  await runTransaction(STORE_VOCAB, 'readwrite', (store) => store.delete(key));
  dispatchEventSafe('folio:vocab-changed', { action: 'delete', id: key });
  if (!silentSync) {
    recordLocalTombstone('vocab', key);
    emitLocalDataChanged({ kind: 'vocab', id: key });
    if (existing && getSettings().lexilabAutoSync !== false) {
      removeWordFromLexiLab(existing).catch(() => {});
    }
  }
}

export async function deleteVocabFromSync(id) {
  return deleteVocabItem(id, { silentSync: true });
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
  emitLocalDataChanged({ kind: 'vocab', id: item.id });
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
