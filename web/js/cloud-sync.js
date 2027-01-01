/**
 * Folio Cross-Device Cloud Sync Engine (`web/js/cloud-sync.js`)
 *
 * Syncs vocabulary, reading positions (`chapterIndex` + `paragraphIndex`),
 * bookmarks, and user books across Desktop Web/PWA & Android APK using the
 * user's existing private GitHub Gist (`LL1:` pairing code / `gist` token).
 *
 * Files stored inside the private Gist:
 *  - `folio-sync.json`: lightweight index (vocab, tombstones, book metadata,
 *    progress, bookmarks, content hashes)
 *  - `folio-book-<syncKey>.gz.b64`: per-book gzipped base64 `{ chapters, coverImage }`
 *    (uploaded only when missing or changed; deleted via `null` when book is deleted)
 *
 * NEVER touches `lexilab-progress.json` and NEVER writes tokens into Gist JSON.
 */

import { getSettings, saveSettings } from './config.js';
import {
  computeBookSyncKey,
  getAllBooks,
  getAllVocab,
  putBookFromSync,
  putVocabFromSync,
  deleteBookFromSync,
  deleteVocabFromSync,
  backfillBookSyncKeys,
  getSyncTombstones,
  mergeSyncTombstones,
} from './storage.js';
import { LEXILAB_STORAGE_KEY } from './lexilab-sync.js';

const SYNC_INDEX_FILENAME = 'folio-sync.json';
const GIST_DESCRIPTION = 'LexiLab — прогресс и словарь английского';
const GIST_TIMEOUT_MS = 20000;
const MAX_COVER_CHARS = 160 * 1024;
const MAX_BOOK_B64_CHARS = 8 * 1024 * 1024;
const FOCUS_THROTTLE_MS = 15000;

const runtime = {
  syncing: false,
  state: 'idle', // 'idle' | 'syncing' | 'ok' | 'error'
  error: '',
  lastSync: '',
};

let lifecycleInitialized = false;
let debounceTimer = null;
let syncInFlight = null;
let rerunNeeded = false;
let lastFocusPullAt = 0;

/* =========================================================================
 * Credentials & Pairing Code Encoding (Compatible with Folio & LexiLab)
 * ========================================================================= */

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function readSharedOriginGistCreds() {
  try {
    const raw = window.localStorage.getItem(LEXILAB_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const token = String(parsed?.gist?.token || '').trim();
    const gistId = String(parsed?.gist?.gistId || '').trim();
    if (!token) return null;
    return { token, gistId, source: 'shared-origin' };
  } catch {
    return null;
  }
}

function getEffectiveGistCreds() {
  const settings = getSettings();
  const token = String(settings.lexilabToken || '').trim();
  const gistId = String(settings.lexilabGistId || '').trim();
  if (token) {
    return { token, gistId, source: 'settings' };
  }
  const shared = readSharedOriginGistCreds();
  if (shared) return shared;
  return { token: '', gistId: '', source: 'none' };
}

/**
 * Encode active GitHub Gist credentials as a `LL1:` pairing code compatible
 * with both Folio (phone/APK) and LexiLab.
 */
export function encodeSyncPairingCode() {
  const creds = getEffectiveGistCreds();
  if (!creds.token) {
    throw new Error('Сначала подключите синхронизацию (токен GitHub или код LL1:...)');
  }
  return `LL1:${toBase64Url(`${creds.token}|${creds.gistId || ''}`)}`;
}

export function getCloudSyncStatus() {
  const settings = getSettings();
  const creds = getEffectiveGistCreds();
  const lastSync = runtime.lastSync || String(settings.cloudLastSync || '');

  return {
    connected: Boolean(creds.token),
    syncing: runtime.syncing,
    state: runtime.state,
    error: runtime.error,
    lastSync,
    hasGistToken: Boolean(creds.token),
    gistId: creds.gistId,
    gistSource: creds.source,
    syncBooks: settings.cloudSyncBooks !== false,
  };
}

function dispatchEventSafe(name, detail) {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    }
  } catch {
    // Non-browser context.
  }
}

function broadcastStatus() {
  const snap = getCloudSyncStatus();
  dispatchEventSafe('folio:cloud-sync-status', snap);
  return snap;
}

/* =========================================================================
 * Gzip Compression / Decompression + Chunked Base64 + Content Hashing
 * ========================================================================= */

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function hashStringHex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function buildBookContentPayload(book) {
  const cover =
    typeof book.coverImage === 'string' && book.coverImage.length <= MAX_COVER_CHARS
      ? book.coverImage
      : null;
  return {
    chapters: Array.isArray(book.chapters) ? book.chapters : [],
    coverImage: cover,
  };
}

function computeContentHash(payload) {
  const chapters = Array.isArray(payload?.chapters) ? payload.chapters : [];
  const firstText = chapters[0]?.paragraphs?.[0]?.text?.slice(0, 120) || '';
  const lastCh = chapters[chapters.length - 1];
  const lastText = lastCh?.paragraphs?.[lastCh.paragraphs.length - 1]?.text?.slice(0, 120) || '';
  const coverLen = typeof payload?.coverImage === 'string' ? payload.coverImage.length : 0;
  return hashStringHex(`${chapters.length}|${firstText}|${lastText}|${coverLen}`);
}

async function compressJsonToText(obj) {
  const json = JSON.stringify(obj);
  if (typeof CompressionStream === 'function') {
    try {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
      const buf = await new Response(stream).arrayBuffer();
      return bytesToBase64(new Uint8Array(buf));
    } catch {
      // Fall back to raw prefix.
    }
  }
  return `raw:${json}`;
}

async function decompressTextToJson(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (s.startsWith('raw:')) {
    return JSON.parse(s.slice(4));
  }
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Браузер не поддерживает распаковку gzip (DecompressionStream)');
  }
  const bytes = base64ToBytes(s);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const json = await new Response(stream).text();
  return JSON.parse(json);
}

/* =========================================================================
 * GitHub Gist HTTP Helpers
 * ========================================================================= */

async function fetchWithTimeout(url, opts = {}, timeoutMs = GIST_TIMEOUT_MS) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await fetch(url, ctrl ? { ...opts, signal: ctrl.signal } : opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function formatApiError(res) {
  if (res.status === 401) return 'Неверный или истёкший GitHub-токен';
  if (res.status === 403 || res.status === 429) {
    return 'Нет доступа (нужно право gist) или превышен лимит GitHub API';
  }
  return `Ошибка GitHub API (${res.status})`;
}

async function readGistFile(file, headers) {
  if (!file) return '';
  if (file.truncated && file.raw_url) {
    const res = await fetchWithTimeout(file.raw_url, { headers });
    if (!res.ok) throw new Error(formatApiError(res));
    return res.text();
  }
  return file.content || '';
}

async function findExistingGist(headers) {
  const res = await fetchWithTimeout('https://api.github.com/gists?per_page=100', { headers });
  if (!res.ok) throw new Error(formatApiError(res));
  const list = await res.json();
  if (!Array.isArray(list)) return null;
  return (
    list.find((g) => g?.files && (g.files[SYNC_INDEX_FILENAME] || g.files['lexilab-progress.json'])) ||
    null
  );
}

/* =========================================================================
 * Conflict-Free Merge Helpers (Vocab, Books, Progress, Bookmarks)
 * ========================================================================= */

function mergeVocabEntry(local, remote) {
  if (!local) return { ...remote };
  if (!remote) return { ...local };

  const localTs = Number(local.updatedAt || local.createdAt) || 0;
  const remoteTs = Number(remote.updatedAt || remote.createdAt) || 0;
  const primary = remoteTs > localTs ? remote : local;
  const secondary = remoteTs > localTs ? local : remote;

  const forms = Array.from(
    new Set([...(Array.isArray(local.forms) ? local.forms : []), ...(Array.isArray(remote.forms) ? remote.forms : [])])
  );

  // Pick more advanced SRS state
  const lSrs = local.srs || {};
  const rSrs = remote.srs || {};
  const lRev = Number(lSrs.lastReviewedAt) || 0;
  const rRev = Number(rSrs.lastReviewedAt) || 0;
  let srs;
  if (rRev > lRev) srs = { ...rSrs };
  else if (lRev > rRev) srs = { ...lSrs };
  else srs = (Number(rSrs.repetitions) || 0) > (Number(lSrs.repetitions) || 0) ? { ...rSrs } : { ...lSrs };

  const status =
    (Number(srs.intervalDays) || 0) >= 14
      ? 'mastered'
      : (Number(srs.repetitions) || 0) > 0 || lRev > 0 || rRev > 0
        ? 'learning'
        : primary.status || secondary.status || 'new';

  return {
    ...secondary,
    ...primary,
    forms,
    translation: primary.translation || secondary.translation || '',
    phonetic: primary.phonetic || secondary.phonetic || '',
    contextSentence: primary.contextSentence || secondary.contextSentence || '',
    contextTranslation: primary.contextTranslation || secondary.contextTranslation || '',
    examples:
      Array.isArray(primary.examples) && primary.examples.length > 0
        ? primary.examples
        : secondary.examples || [],
    createdAt: Math.min(Number(local.createdAt) || Date.now(), Number(remote.createdAt) || Date.now()),
    updatedAt: Math.max(localTs, remoteTs),
    status,
    srs,
  };
}

function mergeBookmarks(localBook, remoteEntry, mergedDeletedMap) {
  const deleted = {
    ...(localBook?.deletedBookmarks || {}),
    ...(remoteEntry?.deletedBookmarks || {}),
    ...(mergedDeletedMap || {}),
  };
  const map = new Map();
  for (const bm of [...(localBook?.bookmarks || []), ...(remoteEntry?.bookmarks || [])]) {
    if (!bm || !bm.id) continue;
    const delTs = Number(deleted[bm.id]) || 0;
    const bmTs = Number(bm.createdAt) || 0;
    if (delTs > 0 && delTs >= bmTs) continue;
    if (!map.has(bm.id) || (Number(bm.createdAt) || 0) > (Number(map.get(bm.id).createdAt) || 0)) {
      map.set(bm.id, { ...bm });
    }
  }
  return {
    bookmarks: Array.from(map.values()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
    deletedBookmarks: deleted,
  };
}

function bookContentFilename(syncKey) {
  const safe = String(syncKey || 'book').replace(/[^A-Za-z0-9_-]/g, '');
  return `folio-book-${safe}.gz.b64`;
}

function buildRemoteBookIndexEntry(book, { hasContentFile, contentFile, contentHash }) {
  return {
    id: book.id,
    syncKey: book.syncKey || computeBookSyncKey(book),
    title: book.title,
    author: book.author,
    format: book.format,
    coverColor: book.coverColor,
    wordCount: book.wordCount || 0,
    isDemo: Boolean(book.isDemo),
    createdAt: book.createdAt || Date.now(),
    lastReadAt: book.lastReadAt || book.createdAt || Date.now(),
    metaUpdatedAt: book.metaUpdatedAt || book.createdAt || 0,
    progressUpdatedAt: book.progressUpdatedAt || book.lastReadAt || 0,
    progress: { ...(book.progress || {}) },
    bookmarks: Array.isArray(book.bookmarks) ? book.bookmarks : [],
    deletedBookmarks: { ...(book.deletedBookmarks || {}) },
    hasContentFile: Boolean(hasContentFile),
    contentFile: hasContentFile ? contentFile : '',
    contentHash: hasContentFile ? contentHash : '',
  };
}

/* =========================================================================
 * Core Serialized Pull + Merge + Push Engine
 * ========================================================================= */

async function executeCloudSync({ throwOnError = false } = {}) {
  const settings = getSettings();
  const creds = getEffectiveGistCreds();
  if (!creds.token) {
    return { synced: false, reason: 'not-connected' };
  }
  if (settings.cloudSyncEnabled === false) {
    return { synced: false, reason: 'disabled' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    runtime.state = 'error';
    runtime.error = 'Нет подключения к интернету';
    broadcastStatus();
    if (throwOnError) throw new Error(runtime.error);
    return { synced: false, reason: 'offline' };
  }

  runtime.syncing = true;
  runtime.state = 'syncing';
  runtime.error = '';
  broadcastStatus();

  const headers = {
    Authorization: `Bearer ${creds.token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  let gistId = creds.gistId;
  const syncBooksEnabled = settings.cloudSyncBooks !== false;

  try {
    // 1. Ensure all local books have deterministic syncKeys
    const localBooksList = await backfillBookSyncKeys();
    const localVocabList = await getAllVocab();
    const localTombstones = getSyncTombstones();

    // 2. Locate or load Gist
    if (!gistId) {
      const found = await findExistingGist(headers);
      if (found?.id) gistId = found.id;
    }

    let gistFiles = {};
    let remoteIndex = null;
    let rawRemoteIndexText = '';

    if (gistId) {
      const getRes = await fetchWithTimeout(`https://api.github.com/gists/${gistId}`, { headers });
      if (getRes.status === 404) {
        gistId = '';
      } else {
        if (!getRes.ok) throw new Error(formatApiError(getRes));
        const gistObj = await getRes.json();
        gistFiles = gistObj?.files || {};
        if (gistFiles[SYNC_INDEX_FILENAME]) {
          rawRemoteIndexText = await readGistFile(gistFiles[SYNC_INDEX_FILENAME], headers);
          if (rawRemoteIndexText) {
            try {
              const parsed = JSON.parse(rawRemoteIndexText);
              if (parsed && typeof parsed === 'object') {
                remoteIndex = parsed;
              }
            } catch {
              remoteIndex = null;
            }
          }
        }
      }
    }

    // 3. Merge tombstones (vocab, books, bookmarks)
    const remoteDeletedVocab =
      remoteIndex?.deletedVocab && typeof remoteIndex.deletedVocab === 'object'
        ? remoteIndex.deletedVocab
        : {};
    const remoteDeletedBooks =
      remoteIndex?.deletedBooks && typeof remoteIndex.deletedBooks === 'object'
        ? remoteIndex.deletedBooks
        : {};
    const remoteDeletedBookmarksByBook = {};
    if (remoteIndex?.books && typeof remoteIndex.books === 'object') {
      for (const [sk, b] of Object.entries(remoteIndex.books)) {
        if (b?.deletedBookmarks && typeof b.deletedBookmarks === 'object') {
          remoteDeletedBookmarksByBook[sk] = b.deletedBookmarks;
        }
      }
    }

    const mergedTombstones = mergeSyncTombstones({
      vocab: remoteDeletedVocab,
      books: remoteDeletedBooks,
      bookmarks: remoteDeletedBookmarksByBook,
    });

    // 4. Merge Vocabulary
    const localVocabMap = new Map(localVocabList.map((v) => [v.id, v]));
    const remoteVocabMap = new Map();
    if (Array.isArray(remoteIndex?.vocab)) {
      for (const rv of remoteIndex.vocab) {
        if (rv && rv.id) remoteVocabMap.set(rv.id, rv);
      }
    } else if (remoteIndex?.vocab && typeof remoteIndex.vocab === 'object') {
      for (const [id, rv] of Object.entries(remoteIndex.vocab)) {
        if (rv) remoteVocabMap.set(id, { ...rv, id: rv.id || id });
      }
    }

    const allVocabIds = new Set([...localVocabMap.keys(), ...remoteVocabMap.keys()]);
    const mergedVocabObj = {};
    let vocabAdded = 0;
    let vocabUpdated = 0;

    for (const id of allVocabIds) {
      const lv = localVocabMap.get(id) || null;
      const rv = remoteVocabMap.get(id) || null;
      const delTs = Number(mergedTombstones.vocab[id]) || 0;
      const maxItemTs = Math.max(
        Number(lv?.updatedAt || lv?.createdAt) || 0,
        Number(rv?.updatedAt || rv?.createdAt) || 0
      );

      if (delTs > 0 && delTs >= maxItemTs) {
        if (lv) {
          await deleteVocabFromSync(id);
          vocabUpdated += 1;
        }
        continue;
      }

      const merged = mergeVocabEntry(lv, rv);
      mergedVocabObj[id] = merged;

      if (!lv && rv) {
        await putVocabFromSync(merged);
        vocabAdded += 1;
      } else if (lv && rv && JSON.stringify(merged) !== JSON.stringify(lv)) {
        await putVocabFromSync(merged);
        vocabUpdated += 1;
      }
    }

    // 5. Merge Books (by content-based syncKey)
    const localBookMap = new Map();
    for (const b of localBooksList) {
      const sk = b.syncKey || computeBookSyncKey(b);
      localBookMap.set(sk, b);
    }

    const remoteBookMap = new Map();
    if (remoteIndex?.books && typeof remoteIndex.books === 'object') {
      for (const [sk, rb] of Object.entries(remoteIndex.books)) {
        if (rb) remoteBookMap.set(rb.syncKey || sk, { ...rb, syncKey: rb.syncKey || sk });
      }
    }

    const allSyncKeys = new Set([...localBookMap.keys(), ...remoteBookMap.keys()]);
    const mergedBooksIndex = {};
    const patchFiles = {};
    let booksAdded = 0;
    let booksUpdated = 0;
    const progressUpdates = [];

    for (const sk of allSyncKeys) {
      const lb = localBookMap.get(sk) || null;
      const rb = remoteBookMap.get(sk) || null;
      const delTs = Number(mergedTombstones.books[sk]) || 0;
      const newestBookTs = Math.max(
        Number(lb?.createdAt) || 0,
        Number(rb?.createdAt) || 0
      );

      // Deleted on a device after creation -> remove locally and free remote content file
      if (delTs > 0 && delTs >= newestBookTs) {
        if (lb && !lb.isDemo) {
          await deleteBookFromSync(lb.id);
          booksUpdated += 1;
        }
        const cFile = rb?.contentFile || bookContentFilename(sk);
        if (gistFiles[cFile]) {
          patchFiles[cFile] = null;
        }
        continue;
      }

      // Case A: Remote-only book -> download compressed content & save locally
      if (!lb && rb) {
        if (rb.isDemo) {
          mergedBooksIndex[sk] = rb;
          continue;
        }

        const cFile = rb.contentFile || bookContentFilename(sk);
        if (syncBooksEnabled && rb.hasContentFile && gistFiles[cFile]) {
          try {
            const b64 = await readGistFile(gistFiles[cFile], headers);
            const unpacked = await decompressTextToJson(b64);
            if (unpacked && Array.isArray(unpacked.chapters) && unpacked.chapters.length > 0) {
              const { bookmarks, deletedBookmarks } = mergeBookmarks(
                null,
                rb,
                mergedTombstones.bookmarks[sk]
              );
              const newLocalBook = await putBookFromSync({
                id: rb.id || `book_${sk}`,
                syncKey: sk,
                title: rb.title || 'Untitled Book',
                author: rb.author || 'Unknown Author',
                format: rb.format || 'txt',
                coverColor: rb.coverColor || '#8B4A32',
                coverImage: unpacked.coverImage || null,
                createdAt: rb.createdAt || Date.now(),
                lastReadAt: rb.lastReadAt || rb.createdAt || Date.now(),
                metaUpdatedAt: rb.metaUpdatedAt || rb.createdAt || Date.now(),
                progressUpdatedAt: rb.progressUpdatedAt || rb.lastReadAt || 0,
                wordCount: rb.wordCount || 0,
                isDemo: false,
                chapters: unpacked.chapters,
                progress: rb.progress || {
                  chapterIndex: 0,
                  paragraphIndex: 0,
                  pageIndex: 0,
                  scrollRatio: 0,
                  percent: 0,
                },
                bookmarks,
                deletedBookmarks,
              });
              booksAdded += 1;
              mergedBooksIndex[sk] = buildRemoteBookIndexEntry(newLocalBook, {
                hasContentFile: true,
                contentFile: cFile,
                contentHash: rb.contentHash || computeContentHash(unpacked),
              });
              continue;
            }
          } catch {
            // Keep remote index entry intact if download/decompress fails transiently.
          }
        }
        mergedBooksIndex[sk] = rb;
        continue;
      }

      // Case B: Book exists locally (and possibly also remotely)
      let workingBook = { ...lb, syncKey: sk };
      let localBookChanged = false;
      let remoteProgressWon = false;

      if (rb) {
        // Metadata merge (newer metaUpdatedAt wins)
        const lMetaTs = Number(lb.metaUpdatedAt || lb.createdAt) || 0;
        const rMetaTs = Number(rb.metaUpdatedAt || rb.createdAt) || 0;
        if (rMetaTs > lMetaTs) {
          if (rb.title && rb.title !== workingBook.title) {
            workingBook.title = rb.title;
            localBookChanged = true;
          }
          if (rb.author !== undefined && rb.author !== workingBook.author) {
            workingBook.author = rb.author;
            localBookChanged = true;
          }
          if (rb.coverColor && rb.coverColor !== workingBook.coverColor) {
            workingBook.coverColor = rb.coverColor;
            localBookChanged = true;
          }
          workingBook.metaUpdatedAt = rMetaTs;
        }

        // Progress merge (newer progressUpdatedAt / lastReadAt wins)
        const lProgTs = Number(lb.progressUpdatedAt || lb.lastReadAt) || 0;
        const rProgTs = Number(rb.progressUpdatedAt || rb.lastReadAt) || 0;
        if (rProgTs > lProgTs && rb.progress) {
          const prevP = workingBook.progress || {};
          const nextP = { ...prevP, ...rb.progress };
          const moved =
            nextP.chapterIndex !== prevP.chapterIndex ||
            nextP.paragraphIndex !== prevP.paragraphIndex ||
            Math.abs((nextP.percent || 0) - (prevP.percent || 0)) >= 1;
          workingBook.progress = nextP;
          workingBook.progressUpdatedAt = rProgTs;
          workingBook.lastReadAt = Math.max(Number(workingBook.lastReadAt) || 0, Number(rb.lastReadAt) || rProgTs);
          localBookChanged = true;
          if (moved) remoteProgressWon = true;
        }

        // Bookmarks union minus tombstones
        const bmMerged = mergeBookmarks(workingBook, rb, mergedTombstones.bookmarks[sk]);
        if (
          JSON.stringify(bmMerged.bookmarks) !== JSON.stringify(workingBook.bookmarks || []) ||
          JSON.stringify(bmMerged.deletedBookmarks) !== JSON.stringify(workingBook.deletedBookmarks || {})
        ) {
          workingBook.bookmarks = bmMerged.bookmarks;
          workingBook.deletedBookmarks = bmMerged.deletedBookmarks;
          localBookChanged = true;
        }
      }

      if (localBookChanged) {
        workingBook = await putBookFromSync(workingBook);
        booksUpdated += 1;
        if (remoteProgressWon) {
          progressUpdates.push({ bookId: workingBook.id, syncKey: sk, book: workingBook });
        }
      }

      // Decide if book content file needs uploading (ZERO redundant uploads!)
      const cFile = bookContentFilename(sk);
      let hasContentFile = Boolean(rb?.hasContentFile && gistFiles[cFile]);
      let contentHash = rb?.contentHash || '';

      if (syncBooksEnabled && !workingBook.isDemo) {
        const payload = buildBookContentPayload(workingBook);
        const localHash = computeContentHash(payload);
        const alreadyOnGist = Boolean(gistFiles[cFile] && rb?.contentHash === localHash);

        if (alreadyOnGist) {
          hasContentFile = true;
          contentHash = localHash;
        } else {
          const compressed = await compressJsonToText(payload);
          if (compressed.length <= MAX_BOOK_B64_CHARS) {
            patchFiles[cFile] = { content: compressed };
            hasContentFile = true;
            contentHash = localHash;
          }
        }
      }

      mergedBooksIndex[sk] = buildRemoteBookIndexEntry(workingBook, {
        hasContentFile,
        contentFile: cFile,
        contentHash,
      });
    }

    // 6. Determine lastOpened
    let lastOpened = remoteIndex?.lastOpened || null;
    for (const entry of Object.values(mergedBooksIndex)) {
      const ts = Number(entry.progressUpdatedAt || entry.lastReadAt) || 0;
      if (!lastOpened || ts > (Number(lastOpened.at) || 0)) {
        lastOpened = { syncKey: entry.syncKey, at: ts };
      }
    }

    // 7. Build new folio-sync.json & skip PATCH if identical to remote!
    const nextIndexWithoutTs = {
      schema: 1,
      vocab: mergedVocabObj,
      deletedVocab: mergedTombstones.vocab,
      books: mergedBooksIndex,
      deletedBooks: mergedTombstones.books,
      lastOpened,
    };

    const prevIndexComparable = remoteIndex
      ? JSON.stringify({
          schema: remoteIndex.schema || 1,
          vocab: remoteIndex.vocab || {},
          deletedVocab: remoteIndex.deletedVocab || {},
          books: remoteIndex.books || {},
          deletedBooks: remoteIndex.deletedBooks || {},
          lastOpened: remoteIndex.lastOpened || null,
        })
      : '';

    const needsIndexWrite =
      !gistId ||
      !remoteIndex ||
      Object.keys(patchFiles).length > 0 ||
      JSON.stringify(nextIndexWithoutTs) !== prevIndexComparable;

    if (needsIndexWrite) {
      const fullIndex = {
        ...nextIndexWithoutTs,
        updatedAt: Date.now(),
      };
      patchFiles[SYNC_INDEX_FILENAME] = {
        content: JSON.stringify(fullIndex, null, 2),
      };

      const endpoint = gistId
        ? `https://api.github.com/gists/${gistId}`
        : 'https://api.github.com/gists';
      const method = gistId ? 'PATCH' : 'POST';
      const body = gistId
        ? JSON.stringify({ files: patchFiles })
        : JSON.stringify({
            description: GIST_DESCRIPTION,
            public: false,
            files: patchFiles,
          });

      const writeRes = await fetchWithTimeout(endpoint, { method, headers, body });
      if (!writeRes.ok) throw new Error(formatApiError(writeRes));
      const writeObj = await writeRes.json();
      if (writeObj?.id) gistId = writeObj.id;
    }

    // 8. Persist sync metadata & emit UI events
    const nowIso = new Date().toISOString();
    const settingsPatch = { cloudLastSync: nowIso };
    if (creds.source === 'settings' && gistId && gistId !== creds.gistId) {
      settingsPatch.lexilabGistId = gistId;
    }
    saveSettings(settingsPatch);

    runtime.syncing = false;
    runtime.state = 'ok';
    runtime.error = '';
    runtime.lastSync = nowIso;
    broadcastStatus();

    for (const upd of progressUpdates) {
      dispatchEventSafe('folio:cloud-progress-updated', upd);
    }

    if (booksAdded > 0 || booksUpdated > 0 || vocabAdded > 0 || vocabUpdated > 0) {
      dispatchEventSafe('folio:cloud-sync-applied', {
        booksAdded,
        booksUpdated,
        vocabAdded,
        vocabUpdated,
      });
    }

    return {
      synced: true,
      gistId,
      booksAdded,
      booksUpdated,
      vocabAdded,
      vocabUpdated,
      pushed: needsIndexWrite,
    };
  } catch (err) {
    const msg =
      err && err.name === 'AbortError'
        ? 'Превышено время ожидания ответа GitHub'
        : (err && err.message) || 'Ошибка облачной синхронизации';

    runtime.syncing = false;
    runtime.state = 'error';
    runtime.error = msg;
    broadcastStatus();

    if (throwOnError) {
      throw new Error(msg);
    }
    return { synced: false, error: msg };
  }
}

/* =========================================================================
 * Public Sync Controls & Lifecycle
 * ========================================================================= */

/**
 * Serialized pull + merge + push against the private GitHub Gist.
 */
export function syncCloudNow({ throwOnError = false, reason = 'manual' } = {}) {
  if (syncInFlight) {
    rerunNeeded = true;
    return syncInFlight;
  }

  syncInFlight = executeCloudSync({ throwOnError, reason }).finally(() => {
    syncInFlight = null;
    if (rerunNeeded) {
      rerunNeeded = false;
      if (getEffectiveGistCreds().token && navigator.onLine !== false) {
        scheduleCloudPush('vocab');
      }
    }
  });

  return syncInFlight;
}

/**
 * Debounced background push: 2500ms for vocab/book/bookmark, 4000ms for progress.
 */
export function scheduleCloudPush(kind = 'vocab') {
  const settings = getSettings();
  if (settings.cloudSyncEnabled === false) return;
  if (!getEffectiveGistCreds().token) return;

  const delay = kind === 'progress' ? 4000 : 2500;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    syncCloudNow({ throwOnError: false, reason: `auto:${kind}` }).catch(() => {});
  }, delay);
}

/**
 * Immediately flush any pending cloud push (used on book close / pagehide / hidden).
 */
export function flushCloudPush() {
  clearTimeout(debounceTimer);
  debounceTimer = null;
  const settings = getSettings();
  if (settings.cloudSyncEnabled === false) return Promise.resolve({ synced: false });
  if (!getEffectiveGistCreds().token) return Promise.resolve({ synced: false });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return Promise.resolve({ synced: false });
  }
  return syncCloudNow({ throwOnError: false, reason: 'flush' }).catch(() => ({ synced: false }));
}

/**
 * Initialize automatic cloud sync lifecycle listeners (idempotent).
 */
export function initCloudSyncLifecycle() {
  if (lifecycleInitialized || typeof window === 'undefined') return;
  lifecycleInitialized = true;

  // 1. Local mutation events -> debounced cloud push
  window.addEventListener('folio:local-data-changed', (event) => {
    const kind = event?.detail?.kind || 'vocab';
    scheduleCloudPush(kind);
  });

  // 2. Startup pull after 1200ms
  setTimeout(() => {
    if (getEffectiveGistCreds().token && navigator.onLine !== false) {
      syncCloudNow({ throwOnError: false, reason: 'startup' }).catch(() => {});
    }
  }, 1200);

  const maybePullOnResume = (reason) => {
    const now = Date.now();
    if (now - lastFocusPullAt < FOCUS_THROTTLE_MS) return;
    if (!getEffectiveGistCreds().token || navigator.onLine === false) return;
    lastFocusPullAt = now;
    syncCloudNow({ throwOnError: false, reason }).catch(() => {});
  };

  // 3. Visibility & focus hooks
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (debounceTimer) {
        flushCloudPush();
      }
    } else if (document.visibilityState === 'visible') {
      maybePullOnResume('visible');
    }
  });

  window.addEventListener('focus', () => {
    maybePullOnResume('focus');
  });

  window.addEventListener('pagehide', () => {
    if (debounceTimer) {
      flushCloudPush();
    }
  });
}

/* =========================================================================
 * Offline JSON Vocabulary Backup Helpers
 * ========================================================================= */

/**
 * Export all Folio vocabulary items as a clean offline JSON backup string.
 */
export async function exportVocabBackupJson() {
  const vocab = await getAllVocab();
  return JSON.stringify(
    {
      app: 'Folio',
      schema: 1,
      exportedAt: new Date().toISOString(),
      vocab,
    },
    null,
    2
  );
}

/**
 * Import an offline JSON vocabulary backup string, merging with existing words.
 */
export async function importVocabBackupJson(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(String(jsonText || ''));
  } catch {
    throw new Error('Некорректный JSON-файл резервной копии');
  }

  const incomingList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.vocab)
      ? parsed.vocab
      : Array.isArray(parsed?.data?.vocab)
        ? parsed.data.vocab
        : null;

  if (!incomingList) {
    throw new Error('Файл не содержит списка слов Folio (vocab)');
  }

  const existing = await getAllVocab();
  const existingMap = new Map(existing.map((v) => [v.id, v]));
  let imported = 0;

  for (const item of incomingList) {
    if (!item || typeof item !== 'object') continue;
    const rawLemma = String(item.lemma || item.word || '').trim().toLowerCase();
    if (!rawLemma) continue;
    const id = item.id && String(item.id).startsWith('vocab_') ? item.id : `vocab_${rawLemma}`;
    const merged = mergeVocabEntry(existingMap.get(id) || null, {
      ...item,
      id,
      lemma: rawLemma,
      word: String(item.word || rawLemma).trim(),
    });
    await putVocabFromSync(merged);
    imported += 1;
  }

  if (imported > 0) {
    dispatchEventSafe('folio:local-data-changed', { kind: 'vocab' });
  }

  return { imported, total: (await getAllVocab()).length };
}
