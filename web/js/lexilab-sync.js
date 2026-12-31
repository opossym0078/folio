/**
 * Folio <-> LexiLab Vocabulary Sync Engine
 *
 * Syncs words saved while reading in Folio into LexiLab (`Книги (Folio)` deck)
 * through two safe, non-destructive channels:
 *  - Channel A: Same-origin `localStorage['lexilab_state_v1']` (instant on
 *    `https://opossym0078.github.io/` and live across open browser tabs).
 *  - Channel B: GitHub Gist cloud sync (`lexilab-progress.json` + `LL1:` pairing
 *    code or GitHub token with `gist` scope) for Android APK & other devices.
 */

import { getSettings, saveSettings } from './config.js';

export const LEXILAB_STORAGE_KEY = 'lexilab_state_v1';
export const LEXILAB_URL = 'https://opossym0078.github.io/lexilab/';

export const FOLIO_DECK = Object.freeze({
  id: 'folio-books',
  title: 'Книги (Folio)',
  short: 'Folio',
  source: 'Folio Reader',
  desc: 'Слова, добавленные при чтении книг в Folio',
  accent: '#B85C38',
  icon: 'book',
});

const GIST_FILENAME = 'lexilab-progress.json';
const GIST_DESCRIPTION = 'LexiLab — прогресс и словарь английского';
const GIST_TIMEOUT_MS = 15000;
const GIST_DEBOUNCE_MS = 2500;

const syncRuntime = {
  state: 'idle', // 'idle' | 'syncing' | 'ok' | 'error'
  error: '',
  lastSync: '',
};

const pendingUpserts = new Map(); // cardId -> LexiLab card
const pendingDeletes = new Set(); // cardId
let debounceTimer = null;
let gistInFlight = null;
let rerunAfterFlight = false;

/* =========================================================================
 * Utilities & Card Mapping
 * ========================================================================= */

function simpleHash(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function makeFolioCardId(rawTerm) {
  const clean = String(rawTerm || '').trim().toLowerCase();
  const slug = clean
    .replace(/[\u2018\u2019\u02BC']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `folio-${slug || simpleHash(clean || 'word')}`;
}

function normalizePos(rawPos) {
  const p = String(rawPos || '').trim().toLowerCase();
  if (p === 'noun' || p === 'n' || p === 'существительное') return 'noun';
  if (p === 'verb' || p === 'v' || p === 'глагол') return 'verb';
  if (p === 'adjective' || p === 'adj' || p === 'прилагательное') return 'adj';
  if (p === 'adverb' || p === 'adv' || p === 'наречие') return 'adv';
  return 'phrase';
}

/**
 * Map a Folio vocabulary item to a LexiLab custom card in the `folio-books` deck.
 */
export function mapVocabToLexiLabCard(item) {
  if (!item || typeof item !== 'object') return null;
  const en = String(item.lemma || item.word || '').trim();
  if (!en) return null;

  const surface = String(item.word || '').trim();
  const example = String(item.contextSentence || item.examples?.[0]?.en || '').trim();

  let cloze = en;
  if (example && surface && example.toLowerCase().includes(surface.toLowerCase())) {
    cloze = surface;
  }

  const note = [item.formNote, item.contextTranslation]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' · ');

  return {
    id: makeFolioCardId(en),
    deck: FOLIO_DECK.id,
    section: String(item.bookTitle || 'Читалка Folio').trim() || 'Читалка Folio',
    en,
    ipa: String(item.phonetic || '').trim(),
    ru: String(item.translation || item.quickTranslation || '').trim(),
    pos: normalizePos(item.partOfSpeech || item.partOfSpeechPrimary),
    example,
    cloze,
    note,
    custom: true,
  };
}

function resolveCardIdForRemoval(vocabItemOrId) {
  if (!vocabItemOrId) return '';
  if (typeof vocabItemOrId === 'string') {
    const raw = vocabItemOrId.trim();
    if (!raw) return '';
    if (raw.startsWith('folio-')) return raw;
    if (raw.startsWith('vocab_')) return makeFolioCardId(raw.slice(6));
    return makeFolioCardId(raw);
  }
  if (typeof vocabItemOrId === 'object') {
    const term = vocabItemOrId.lemma || vocabItemOrId.word || '';
    if (!term && typeof vocabItemOrId.id === 'string') {
      return resolveCardIdForRemoval(vocabItemOrId.id);
    }
    return term ? makeFolioCardId(term) : '';
  }
  return '';
}

/* =========================================================================
 * Pairing Code Decoder (Exact match with LexiLab store.js)
 * ========================================================================= */

function fromBase64Url(b64u) {
  const b64 = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Decode a LexiLab pairing code (`LL1:...`, `#pair=LL1:...`, `lexilab://...#LL1:...`)
 * or raw GitHub Personal Access Token (`ghp_...` / `github_pat_...` / `gho_...`).
 */
export function decodeLexiLabPairingCode(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('Вставьте токен GitHub или код подключения LL1:...');

  const pairPos = s.indexOf('#pair=');
  if (pairPos >= 0) {
    try {
      s = decodeURIComponent(s.slice(pairPos + 6).split('&')[0]);
    } catch {
      s = s.slice(pairPos + 6).split('&')[0];
    }
  } else if (s.startsWith('lexilab://')) {
    const hashPos = s.indexOf('#');
    if (hashPos >= 0) {
      try {
        s = decodeURIComponent(s.slice(hashPos + 1));
      } catch {
        s = s.slice(hashPos + 1);
      }
    }
  }
  s = s.trim();

  if (s.startsWith('LL1:')) {
    try {
      const decoded = fromBase64Url(s.slice(4));
      const sep = decoded.indexOf('|');
      const token = (sep >= 0 ? decoded.slice(0, sep) : decoded).trim();
      const gistId = (sep >= 0 ? decoded.slice(sep + 1) : '').trim();
      if (!token) throw new Error('empty');
      return { token, gistId };
    } catch {
      throw new Error('Неверный формат кода подключения LexiLab');
    }
  }

  if (/^(ghp_|github_pat_|gho_)[A-Za-z0-9_]+$/.test(s)) {
    return { token: s, gistId: '' };
  }

  throw new Error('Неверный формат кода LL1:... или GitHub-токена');
}

/* =========================================================================
 * Credential Resolution & Status Broadcast
 * ========================================================================= */

function isGitHubPagesOrigin() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.location?.hostname === 'string' &&
      (window.location.hostname === 'github.io' ||
        window.location.hostname.endsWith('.github.io'))
    );
  } catch {
    return false;
  }
}

function readLocalLexiLabRaw() {
  try {
    return window.localStorage.getItem(LEXILAB_STORAGE_KEY);
  } catch {
    return null;
  }
}

function parseLocalLexiLabState() {
  const raw = readLocalLexiLabRaw();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function getEffectiveGistCreds() {
  const settings = getSettings();
  const folioToken = String(settings.lexilabToken || '').trim();
  const folioGistId = String(settings.lexilabGistId || '').trim();
  if (folioToken) {
    return { token: folioToken, gistId: folioGistId, source: 'settings' };
  }

  const localLexi = parseLocalLexiLabState();
  const sharedToken = String(localLexi?.gist?.token || '').trim();
  const sharedGistId = String(localLexi?.gist?.gistId || '').trim();
  if (sharedToken) {
    return { token: sharedToken, gistId: sharedGistId, source: 'shared-origin' };
  }

  return { token: '', gistId: '', source: 'none' };
}

export function getLexiLabSyncStatus() {
  const settings = getSettings();
  const creds = getEffectiveGistCreds();
  const localRaw = readLocalLexiLabRaw();
  const localParsed = localRaw ? parseLocalLexiLabState() : null;
  const lastSync =
    syncRuntime.lastSync ||
    String(settings.lexilabLastSync || '') ||
    String(localParsed?.gist?.lastSync || '');

  return {
    enabled: settings.lexilabAutoSync !== false,
    hasLocalOriginLexiLab: Boolean(localRaw !== null || isGitHubPagesOrigin()),
    hasGistToken: Boolean(creds.token),
    gistId: creds.gistId,
    gistSource: creds.source,
    lastSync,
    state: syncRuntime.state,
    error: syncRuntime.error,
  };
}

function broadcastStatus() {
  const snapshot = getLexiLabSyncStatus();
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('folio:lexilab-status', { detail: snapshot }));
    }
  } catch {
    // Non-browser environment.
  }
  return snapshot;
}

function setSyncState(nextState, error = '', lastSync = null) {
  syncRuntime.state = nextState;
  syncRuntime.error = error || '';
  if (lastSync !== null) {
    syncRuntime.lastSync = lastSync;
  }
  return broadcastStatus();
}

/* =========================================================================
 * Minimal Safe LexiLab State Mutation Helper (Non-Destructive)
 * ========================================================================= */

function createMinimalLexiLabState() {
  return {
    updatedAt: 0,
    srs: {},
    srsResetMeta: {},
    pathProgress: {},
    customCards: [],
    customDecks: [],
    overrides: {},
    deletedIds: [],
    deletedMeta: {},
    knownIds: [],
    knownMeta: {},
    stories: [],
    deletedStoryMeta: {},
    stats: {
      days: {},
      bestCombo: 0,
      totalXp: 0,
      bestMatchScore: 0,
      lessonsCompleted: 0,
    },
    prefs: {},
    gist: {
      token: '',
      gistId: '',
      lastSync: null,
      autoSync: true,
    },
  };
}

/**
 * Apply Folio card upserts & deletions into a LexiLab state object in place,
 * preserving every existing LexiLab field (`srs`, `stats`, `pathProgress`,
 * `stories`, `prefs`, `overrides`, `knownIds`, `gist`, other decks/cards).
 */
function applyMutationsToLexiLabState(state, { upserts = [], deletes = [] }) {
  const now = Date.now();
  const next = state && typeof state === 'object' ? { ...state } : createMinimalLexiLabState();

  const customDecks = Array.isArray(next.customDecks) ? [...next.customDecks] : [];
  const customCards = Array.isArray(next.customCards) ? [...next.customCards] : [];
  const deletedIds = Array.isArray(next.deletedIds) ? [...next.deletedIds] : [];
  const deletedMeta =
    next.deletedMeta && typeof next.deletedMeta === 'object' ? { ...next.deletedMeta } : {};

  let changed = false;

  if (upserts.length > 0) {
    const deckIdx = customDecks.findIndex((d) => d && d.id === FOLIO_DECK.id);
    if (deckIdx < 0) {
      customDecks.push({ ...FOLIO_DECK });
      changed = true;
    }

    for (const card of upserts) {
      if (!card || !card.id || !card.id.startsWith('folio-')) continue;

      const idx = customCards.findIndex((c) => c && c.id === card.id);
      if (idx >= 0) {
        customCards[idx] = { ...customCards[idx], ...card };
      } else {
        customCards.push({ ...card });
      }

      const delIdx = deletedIds.indexOf(card.id);
      if (delIdx >= 0) deletedIds.splice(delIdx, 1);
      if (card.id in deletedMeta) delete deletedMeta[card.id];
      changed = true;
    }
  }

  for (const cardId of deletes) {
    if (!cardId || !cardId.startsWith('folio-')) continue;

    const beforeLen = customCards.length;
    for (let i = customCards.length - 1; i >= 0; i -= 1) {
      if (customCards[i] && customCards[i].id === cardId) {
        customCards.splice(i, 1);
      }
    }
    if (customCards.length !== beforeLen) changed = true;

    if (!deletedIds.includes(cardId)) {
      deletedIds.push(cardId);
      changed = true;
    }
    deletedMeta[cardId] = now;
    changed = true;
  }

  next.customDecks = customDecks;
  next.customCards = customCards;
  next.deletedIds = deletedIds;
  next.deletedMeta = deletedMeta;
  if (changed) {
    next.updatedAt = Math.max(Number(next.updatedAt) || 0, now);
  }

  return { state: next, changed };
}

/* =========================================================================
 * Channel A: Same-Origin localStorage['lexilab_state_v1']
 * ========================================================================= */

function writeLocalLexiLabMutations({ upserts = [], deletes = [] }) {
  try {
    const existingRaw = readLocalLexiLabRaw();
    const canInit = isGitHubPagesOrigin();

    if (existingRaw === null && !canInit) {
      return { written: false, count: 0 };
    }
    if (existingRaw === null && upserts.length === 0) {
      return { written: false, count: 0 };
    }

    let baseState;
    if (existingRaw !== null) {
      try {
        const parsed = JSON.parse(existingRaw);
        baseState = parsed && typeof parsed === 'object' ? parsed : createMinimalLexiLabState();
      } catch {
        // Don't destroy unparseable foreign data.
        return { written: false, count: 0 };
      }
    } else {
      baseState = createMinimalLexiLabState();
    }

    const { state: updated, changed } = applyMutationsToLexiLabState(baseState, {
      upserts,
      deletes,
    });

    if (changed) {
      window.localStorage.setItem(LEXILAB_STORAGE_KEY, JSON.stringify(updated));
    }

    return { written: true, count: upserts.length };
  } catch {
    return { written: false, count: 0 };
  }
}

/* =========================================================================
 * Channel B: GitHub Gist Cloud Sync (`lexilab-progress.json`)
 * ========================================================================= */

async function fetchWithTimeout(url, opts = {}, timeoutMs = GIST_TIMEOUT_MS) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, controller ? { ...opts, signal: controller.signal } : opts);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function formatGithubError(res) {
  if (res.status === 401) return 'Неверный или истёкший GitHub-токен';
  if (res.status === 403 || res.status === 429) {
    return 'Нет доступа (требуется право gist) или превышен лимит GitHub API';
  }
  return `Ошибка GitHub API (${res.status})`;
}

async function readGistFileContent(file, headers) {
  if (!file) return '';
  if (file.truncated && file.raw_url) {
    const rawRes = await fetchWithTimeout(file.raw_url, { headers });
    if (!rawRes.ok) throw new Error(formatGithubError(rawRes));
    return rawRes.text();
  }
  return file.content || '';
}

async function findExistingLexiLabGist(headers) {
  const res = await fetchWithTimeout('https://api.github.com/gists?per_page=100', { headers });
  if (!res.ok) throw new Error(formatGithubError(res));
  const list = await res.json();
  if (!Array.isArray(list)) return null;
  return list.find((g) => g && g.files && g.files[GIST_FILENAME]) || null;
}

async function runGistPush({ extraUpserts = [], throwOnError = false } = {}) {
  const creds = getEffectiveGistCreds();
  if (!creds.token) {
    return { gistSynced: false, gistId: '' };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    setSyncState('error', 'Нет подключения к интернету');
    if (throwOnError) throw new Error('Нет подключения к интернету');
    return { gistSynced: false, gistId: creds.gistId };
  }

  // Merge queued deltas with any explicit batch upserts
  const batchUpsertMap = new Map();
  for (const card of extraUpserts) {
    if (card && card.id) batchUpsertMap.set(card.id, card);
  }
  for (const [id, card] of pendingUpserts.entries()) {
    batchUpsertMap.set(id, card);
  }
  const batchDeletes = Array.from(pendingDeletes).filter((id) => !batchUpsertMap.has(id));
  const batchUpserts = Array.from(batchUpsertMap.values());

  // Clear queues optimistically (re-queue if network fails)
  pendingUpserts.clear();
  pendingDeletes.clear();

  setSyncState('syncing', '');

  const headers = {
    Authorization: `Bearer ${creds.token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  let gistId = creds.gistId;

  try {
    if (!gistId) {
      const found = await findExistingLexiLabGist(headers);
      if (found && found.id) {
        gistId = found.id;
      }
    }

    let remoteData = null;

    if (gistId) {
      const getRes = await fetchWithTimeout(`https://api.github.com/gists/${gistId}`, { headers });
      if (getRes.status === 404) {
        gistId = '';
      } else {
        if (!getRes.ok) throw new Error(formatGithubError(getRes));
        const gistObj = await getRes.json();
        const file = gistObj.files && gistObj.files[GIST_FILENAME];
        const rawText = await readGistFileContent(file, headers);
        if (rawText) {
          const parsed = JSON.parse(rawText);
          const inner = parsed && typeof parsed === 'object' ? (parsed.data || parsed) : null;
          if (inner && typeof inner === 'object') {
            remoteData = inner;
          }
        }
      }
    }

    if (!remoteData) {
      remoteData = createMinimalLexiLabState();
    }

    const { state: mergedData } = applyMutationsToLexiLabState(remoteData, {
      upserts: batchUpserts,
      deletes: batchDeletes,
    });

    // NEVER write GitHub token / gist config inside the synced JSON!
    if ('gist' in mergedData) {
      delete mergedData.gist;
    }

    const serialized = JSON.stringify(
      {
        app: 'LexiLab',
        exportedAt: new Date().toISOString(),
        data: mergedData,
      },
      null,
      2
    );

    const endpoint = gistId
      ? `https://api.github.com/gists/${gistId}`
      : 'https://api.github.com/gists';
    const method = gistId ? 'PATCH' : 'POST';
    const body = gistId
      ? JSON.stringify({ files: { [GIST_FILENAME]: { content: serialized } } })
      : JSON.stringify({
          description: GIST_DESCRIPTION,
          public: false,
          files: { [GIST_FILENAME]: { content: serialized } },
        });

    const writeRes = await fetchWithTimeout(endpoint, { method, headers, body });
    if (!writeRes.ok) throw new Error(formatGithubError(writeRes));
    const resultObj = await writeRes.json();

    const finalGistId = resultObj.id || gistId;
    const nowIso = new Date().toISOString();

    const settingsPatch = { lexilabLastSync: nowIso };
    if (creds.source === 'settings' && finalGistId) {
      settingsPatch.lexilabGistId = finalGistId;
    }
    saveSettings(settingsPatch);

    setSyncState('ok', '', nowIso);
    return { gistSynced: true, gistId: finalGistId };
  } catch (err) {
    // Re-queue unsent mutations so nothing is lost
    for (const card of batchUpserts) {
      if (!pendingUpserts.has(card.id) && !pendingDeletes.has(card.id)) {
        pendingUpserts.set(card.id, card);
      }
    }
    for (const id of batchDeletes) {
      if (!pendingUpserts.has(id)) {
        pendingDeletes.add(id);
      }
    }

    const message =
      err && err.name === 'AbortError'
        ? 'Превышено время ожидания ответа GitHub'
        : (err && err.message) || 'Ошибка синхронизации с LexiLab';

    setSyncState('error', message);
    if (throwOnError) {
      throw new Error(message);
    }
    return { gistSynced: false, gistId };
  }
}

function flushGistQueue(opts = {}) {
  if (gistInFlight) {
    rerunAfterFlight = true;
    return gistInFlight;
  }

  gistInFlight = runGistPush(opts).finally(() => {
    gistInFlight = null;
    if (rerunAfterFlight || pendingUpserts.size > 0 || pendingDeletes.size > 0) {
      rerunAfterFlight = false;
      if (getEffectiveGistCreds().token && navigator.onLine !== false) {
        scheduleGistPush();
      }
    }
  });

  return gistInFlight;
}

function scheduleGistPush() {
  if (!getEffectiveGistCreds().token) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    flushGistQueue({ throwOnError: false }).catch(() => {});
  }, GIST_DEBOUNCE_MS);
}

/* =========================================================================
 * Public Sync API
 * ========================================================================= */

/**
 * Push a single newly saved or updated Folio vocab item into LexiLab.
 * Writes immediately to same-origin localStorage and schedules debounced Gist sync.
 * Never throws on the UI path.
 */
export async function pushWordToLexiLab(vocabItem) {
  try {
    const card = mapVocabToLexiLabCard(vocabItem);
    if (!card) return { localWritten: false, queuedGist: false };

    const localRes = writeLocalLexiLabMutations({ upserts: [card] });

    pendingDeletes.delete(card.id);
    pendingUpserts.set(card.id, card);
    const hasGist = Boolean(getEffectiveGistCreds().token);
    if (hasGist) {
      scheduleGistPush();
    }

    return { localWritten: localRes.written, queuedGist: hasGist };
  } catch {
    return { localWritten: false, queuedGist: false };
  }
}

/**
 * Remove a `folio-*` card from LexiLab when deleted from Folio's vocabulary.
 * Never touches non-Folio cards. Never throws on the UI path.
 */
export async function removeWordFromLexiLab(vocabItemOrId) {
  try {
    const cardId = resolveCardIdForRemoval(vocabItemOrId);
    if (!cardId || !cardId.startsWith('folio-')) {
      return { localWritten: false, queuedGist: false };
    }

    const localRes = writeLocalLexiLabMutations({ deletes: [cardId] });

    pendingUpserts.delete(cardId);
    pendingDeletes.add(cardId);
    const hasGist = Boolean(getEffectiveGistCreds().token);
    if (hasGist) {
      scheduleGistPush();
    }

    return { localWritten: localRes.written, queuedGist: hasGist };
  } catch {
    return { localWritten: false, queuedGist: false };
  }
}

/**
 * Sync all provided Folio vocabulary items to LexiLab (Channel A local + Channel B Gist).
 */
export async function syncAllToLexiLab(vocabItems = [], { throwOnError = false } = {}) {
  const cards = (Array.isArray(vocabItems) ? vocabItems : [])
    .map(mapVocabToLexiLabCard)
    .filter(Boolean);

  const localRes = writeLocalLexiLabMutations({ upserts: cards });
  const localCount = localRes.written ? cards.length : 0;

  const creds = getEffectiveGistCreds();
  if (!creds.token) {
    broadcastStatus();
    return { localCount, gistSynced: false, gistId: '' };
  }

  clearTimeout(debounceTimer);
  debounceTimer = null;

  const gistRes = await flushGistQueue({ extraUpserts: cards, throwOnError });
  return {
    localCount,
    gistSynced: Boolean(gistRes?.gistSynced),
    gistId: gistRes?.gistId || creds.gistId || '',
  };
}

/**
 * Connect Folio to LexiLab GitHub Gist using a `LL1:...` pairing code or GitHub token,
 * immediately syncing all current Folio vocabulary items.
 */
export async function connectLexiLab(codeOrToken) {
  const { token, gistId } = decodeLexiLabPairingCode(codeOrToken);
  const prevSettings = getSettings();

  saveSettings({
    lexilabToken: token,
    lexilabGistId: gistId || '',
  });

  try {
    const { getAllVocab } = await import('./storage.js');
    const vocabItems = await getAllVocab();
    await syncAllToLexiLab(vocabItems, { throwOnError: true });
    return getLexiLabSyncStatus();
  } catch (err) {
    // Roll back invalid credentials so user isn't stuck with a broken token
    saveSettings({
      lexilabToken: prevSettings.lexilabToken || '',
      lexilabGistId: prevSettings.lexilabGistId || '',
    });
    throw err;
  }
}

/**
 * Disconnect Folio's own saved LexiLab Gist credentials.
 * Never wipes LexiLab's own `lexilab_state_v1` storage.
 */
export function disconnectLexiLab() {
  clearTimeout(debounceTimer);
  debounceTimer = null;
  pendingUpserts.clear();
  pendingDeletes.clear();

  saveSettings({
    lexilabToken: '',
    lexilabGistId: '',
    lexilabLastSync: '',
  });

  return setSyncState('idle', '', '');
}
