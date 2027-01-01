/**
 * Folio — Instant 0ms Quick Dictionary, Chapter Prewarmer, Full Dictionary Lookup,
 * Sentence/Paragraph Translation & Optional AI Contextual Explain.
 * Works seamlessly both with local FastAPI backend and in autonomous static PWA mode.
 */

import { getSettings, getApiBase, isBackendOnline, getBackendFeatures } from './config.js';
import { getCachedLookup, setCachedLookup } from './storage.js';
import {
  normalizeWord,
  analyzeWordForm,
  buildVerbGrammar,
  buildNounGrammar,
  buildAdjectiveGrammar,
  getPhrasalVerbs,
  IRREGULAR_VERBS,
} from './morphology.js';

// ---------------------------------------------------------------------------
// Constants & In-Memory RAM Caches (0ms synchronous access)
// ---------------------------------------------------------------------------

const POS_RU_MAP = {
  noun: 'существительное',
  verb: 'глагол',
  adjective: 'прилагательное',
  adverb: 'наречие',
  pronoun: 'местоимение',
  preposition: 'предлог',
  conjunction: 'союз',
  interjection: 'междометие',
  exclamation: 'восклицание',
  determiner: 'определитель',
  article: 'артикль',
  numeral: 'числительное',
  auxiliary: 'вспомогательный глагол',
  'auxiliary verb': 'вспомогательный глагол',
  modal: 'модальный глагол',
  abbreviation: 'сокращение',
  contraction: 'сокращение',
  phrase: 'выражение',
};

// 1. Preloaded offline quick dictionary (web/data/quick-dict.json -> ~12,000 rich entries in RAM)
// Values: { main: string, alts: string[], ipa: string }
const quickDictMap = new Map();
let quickDictPromise = null;
let quickDictLoaded = false;

// 2. Per-chapter / ad-hoc complete quick entries in RAM:
// word -> { main: string, alts: string[], ipa: string, shortGloss: string, isProperName: boolean }
const chapterQuickCache = new Map();

function getChapterQuickEntry(word) {
  if (!word || !chapterQuickCache.has(word)) return null;
  const val = chapterQuickCache.get(word);
  if (typeof val === 'string') {
    return { main: val, alts: [], ipa: '', shortGloss: '', isProperName: false };
  }
  if (val && typeof val === 'object' && val.main) {
    return {
      main: val.main,
      alts: Array.isArray(val.alts) ? val.alts : [],
      ipa: String(val.ipa || ''),
      shortGloss: String(val.shortGloss || ''),
      isProperName: Boolean(val.isProperName),
    };
  }
  return null;
}

function setChapterQuickEntry(word, main, alts = [], extras = {}) {
  const cleanWord = String(word || '').trim().toLowerCase();
  const cleanMain = String(main || '').trim();
  if (!cleanWord || !cleanMain) return;
  const cleanAlts = Array.isArray(alts) ? alts.map((s) => String(s || '').trim()).filter(Boolean) : [];
  const prev = getChapterQuickEntry(cleanWord);
  const mergedAlts = cleanAlts.length > 0 ? cleanAlts : (prev?.alts || []);
  const ipa = String(extras?.ipa || prev?.ipa || '').trim();
  const shortGloss = String(extras?.shortGloss || prev?.shortGloss || '').trim();
  const isProperName =
    extras?.isProperName !== undefined ? Boolean(extras.isProperName) : Boolean(prev?.isProperName);
  chapterQuickCache.set(cleanWord, {
    main: cleanMain,
    alts: mergedAlts,
    ipa,
    shortGloss,
    isProperName,
  });
}

// 3. Full enriched dictionary lookup objects in RAM (clean word -> enriched object)
const fullLookupCache = new Map();

// 4. In-flight request deduplication maps
const inflightLookups = new Map();
const inflightQuick = new Map();

// 5. Chapter prewarmer cancellation controller
let chapterPrewarmController = null;

function apiUrl(path) {
  const base = String(getApiBase() || '').replace(/\/+$/, '');
  return `${base}${path}`;
}

function posToRu(pos) {
  const key = String(pos || '').trim().toLowerCase();
  return POS_RU_MAP[key] || key || 'слово';
}

function normalizePosKey(pos) {
  const key = String(pos || '').trim().toLowerCase();
  if (key === 'adj' || key === 'adj.') return 'adjective';
  if (key === 'adv' || key === 'adv.') return 'adverb';
  if (key === 'prep' || key === 'prep.') return 'preposition';
  if (key === 'conj' || key === 'conj.') return 'conjunction';
  if (key === 'pron' || key === 'pron.') return 'pronoun';
  if (key === 'interj' || key === 'exclamation') return 'interjection';
  if (key === 'auxiliary verb') return 'verb';
  return key || 'other';
}

function fastHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      err.response = res;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function dedupeStrings(arr, limit = 12) {
  const seen = new Set();
  const out = [];
  for (const item of arr || []) {
    const s = String(item || '').trim();
    const low = s.toLowerCase();
    if (s && !seen.has(low)) {
      seen.add(low);
      out.push(s);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function hasCyrillic(str) {
  return /[а-яА-ЯёЁ]/.test(String(str || ''));
}

function parseQuickDictValue(rawVal) {
  if (rawVal && typeof rawVal === 'object') {
    const main = String(rawVal.main || rawVal.t || '').trim();
    if (!main) return null;
    const alts = Array.isArray(rawVal.alts)
      ? rawVal.alts.map((s) => String(s || '').trim()).filter(Boolean)
      : String(rawVal.a || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    const ipa = String(rawVal.ipa || rawVal.p || '').trim();
    return { main, alts, ipa };
  }
  const str = String(rawVal || '').trim();
  if (!str) return null;
  if (!str.includes('|')) {
    return { main: str, alts: [], ipa: '' };
  }
  const parts = str.split('|');
  const main = (parts[0] || '').trim();
  if (!main) return null;
  const alts = (parts[1] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ipa = (parts[2] || '').trim();
  return { main, alts, ipa };
}

function getQuickDictEntry(word) {
  if (!word) return null;
  return quickDictMap.get(word) || null;
}

function deriveInflectedIpa(baseIpa, clean, lemma, analysis = null) {
  const raw = String(baseIpa || '').trim();
  if (!raw) return '';
  if (!clean || !lemma || clean === lemma) return raw;

  const core = raw.replace(/^\/+|\/+$/g, '').trim();
  if (!core) return '';

  // 1. Plural / 3rd-person -s / -es (e.g. heiress /ˈɛrəs/ -> heiresses /ˈɛrəsɪz/)
  const isPluralOr3rd =
    clean.endsWith('s') &&
    (!lemma.endsWith('s') || clean === `${lemma}es` || clean === `${lemma}s`);
  if (isPluralOr3rd) {
    if (/(?:tʃ|dʒ|[szʃʒ])$/.test(core)) return `/${core}ɪz/`;
    if (/[ptkfθ]$/.test(core)) return `/${core}s/`;
    return `/${core}z/`;
  }

  // 2. Regular -ed (never apply to irregular V2/V3 like stood/went)
  if (!analysis?.isIrregular && clean.endsWith('ed') && !lemma.endsWith('ed')) {
    if (/[td]$/.test(core)) return `/${core}ɪd/`;
    if (/(?:tʃ|[pkfθsʃ])$/.test(core)) return `/${core}t/`;
    return `/${core}d/`;
  }

  // 3. Regular -ing
  if (clean.endsWith('ing') && !lemma.endsWith('ing')) {
    return `/${core}ɪŋ/`;
  }

  // 4. Regular -ly / -ally adverbs (e.g. apologetic -> apologetically)
  if (clean.endsWith('ly') && !lemma.endsWith('ly')) {
    return core.endsWith('l') ? `/${core}i/` : `/${core}li/`;
  }

  // 5. Regular adjective -er / -est
  if (analysis?.posHint === 'adjective') {
    if (clean.endsWith('est') && !lemma.endsWith('est')) return `/${core}ɪst/`;
    if (clean.endsWith('er') && !lemma.endsWith('er')) return `/${core}ər/`;
  }

  // Guaranteed non-empty fallback to base IPA
  return raw;
}

function lookupRamQuickDetails(analysis) {
  const clean = analysis.clean;
  const lemma = analysis.lemma;

  const cleanEntry = getQuickDictEntry(clean);
  let baseWord = lemma && lemma !== clean ? lemma : '';
  let lemmaEntry = baseWord ? getQuickDictEntry(baseWord) : null;

  // Also check candidateLemmas & -ally/-ily/-ly adverb stems whenever lemmaEntry is missing
  let candidateEntry = null;
  let candidateWord = '';
  if (!lemmaEntry) {
    for (const cand of analysis.candidateLemmas || []) {
      if (!cand || cand === clean) continue;
      const hit = getQuickDictEntry(cand);
      if (hit) {
        candidateEntry = hit;
        candidateWord = cand;
        break;
      }
    }
    if (!candidateEntry && clean.length >= 5 && clean.endsWith('ly')) {
      const advStems = [];
      if (clean.endsWith('ally') && clean.length >= 7) advStems.push(clean.slice(0, -2), clean.slice(0, -4));
      if (clean.endsWith('ily') && clean.length >= 6) advStems.push(`${clean.slice(0, -3)}y`);
      advStems.push(clean.slice(0, -2), `${clean.slice(0, -2)}e`);
      for (const stem of advStems) {
        const hit = getQuickDictEntry(stem);
        if (hit) {
          candidateEntry = hit;
          candidateWord = stem;
          break;
        }
      }
    }
  }

  const chapterClean = getChapterQuickEntry(clean);
  const chapterLemma = baseWord ? getChapterQuickEntry(baseWord) : null;

  const irregRu =
    (lemma && Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, lemma) && IRREGULAR_VERBS[lemma].ru) ||
    (clean && Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, clean) && IRREGULAR_VERBS[clean].ru) ||
    '';

  let primary =
    cleanEntry?.main ||
    chapterClean?.main ||
    lemmaEntry?.main ||
    chapterLemma?.main ||
    candidateEntry?.main ||
    '';

  const rawAlts = [];
  if (cleanEntry?.alts?.length) rawAlts.push(...cleanEntry.alts);
  if (chapterClean?.main && primary && chapterClean.main.toLowerCase() !== primary.toLowerCase()) {
    rawAlts.push(chapterClean.main);
  }
  if (chapterClean?.alts?.length) rawAlts.push(...chapterClean.alts);

  // For inflected forms (e.g. stood -> stand, remembered -> remember, heiresses -> heiress),
  // ALWAYS enrich quickAlts with the base lemma's rich Russian meanings at t = 0ms!
  const baseEntry = lemmaEntry || candidateEntry;
  const resolvedBaseWord = lemmaEntry ? baseWord : candidateWord;
  if (baseEntry) {
    if (baseEntry.main) rawAlts.push(baseEntry.main);
    if (baseEntry.alts?.length) rawAlts.push(...baseEntry.alts);
  }
  if (chapterLemma) {
    if (chapterLemma.main) rawAlts.push(chapterLemma.main);
    if (chapterLemma.alts?.length) rawAlts.push(...chapterLemma.alts);
  }

  if (irregRu) {
    const irregParts = irregRu.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
    if (!primary && irregParts.length > 0) {
      primary = irregParts[0];
      rawAlts.push(...irregParts.slice(1));
    } else {
      rawAlts.push(...irregParts);
    }
  }

  // Deduplicate alts against primary (treating е/ё as equivalent)
  const normRu = (s) => String(s || '').trim().toLowerCase().replace(/ё/g, 'е');
  const primaryNorm = normRu(primary);
  const quickAlts = [];
  const seen = new Set(primaryNorm ? [primaryNorm] : []);
  for (const item of rawAlts) {
    const trimmed = String(item || '').trim();
    const norm = normRu(trimmed);
    if (!trimmed || seen.has(norm)) continue;
    seen.add(norm);
    quickAlts.push(trimmed);
    if (quickAlts.length >= 4) break;
  }

  // Phonological inflected-IPA derivation + chapterQuickCache IPA + base fallback (NEVER drop known IPA!)
  let ipa = cleanEntry?.ipa || chapterClean?.ipa || '';
  if (!ipa && baseEntry?.ipa) {
    ipa = deriveInflectedIpa(baseEntry.ipa, clean, resolvedBaseWord || lemma, analysis);
  }
  if (!ipa && chapterLemma?.ipa) {
    ipa = deriveInflectedIpa(chapterLemma.ipa, clean, baseWord || lemma, analysis);
  }

  const shortGloss = chapterClean?.shortGloss || '';
  const isProperName = Boolean(chapterClean?.isProperName);

  return {
    quickTranslation: primary,
    quickAlts,
    ipa,
    shortGloss,
    isProperName,
  };
}

function lookupRamQuickTranslation(analysis) {
  return lookupRamQuickDetails(analysis).quickTranslation;
}

// ---------------------------------------------------------------------------
// Direct Browser Translation Providers (Google Translate gtx -> MyMemory)
// ---------------------------------------------------------------------------

async function googleTranslateSingle(text, from = 'en', to = 'ru', withDict = false, signal = undefined, timeoutMs = 5500) {
  const params = new URLSearchParams({
    client: 'gtx',
    sl: from,
    tl: to,
    q: text,
  });
  params.append('dt', 't');
  if (withDict) {
    params.append('dt', 'bd');
    params.append('dt', 'rm');
  }
  const url = `https://translate.googleapis.com/translate_a/single?${params.toString()}`;
  const data = await fetchJsonWithTimeout(url, { signal }, timeoutMs);
  if (!Array.isArray(data)) return null;

  const segments = Array.isArray(data[0]) ? data[0] : [];
  const translation = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();

  // Bilingual dictionary array (data[1]): [[pos, [ru1, ru2...], ...], ...]
  const dictEntries = [];
  if (withDict && Array.isArray(data[1])) {
    for (const block of data[1]) {
      if (!Array.isArray(block) || typeof block[0] !== 'string') continue;
      const pos = normalizePosKey(block[0]);
      const terms = Array.isArray(block[1]) ? dedupeStrings(block[1], 8) : [];
      if (terms.length > 0) {
        dictEntries.push({
          partOfSpeech: pos,
          partOfSpeechRu: posToRu(pos),
          translations: terms,
        });
      }
    }
  }

  return { translation, dictEntries, source: 'google-gtx' };
}

async function myMemoryTranslate(text, from = 'en', to = 'ru', signal = undefined) {
  const clipped = String(text || '').slice(0, 480);
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clipped)}&langpair=${encodeURIComponent(`${from}|${to}`)}`;
  const data = await fetchJsonWithTimeout(url, { signal }, 6000);
  const translated = String(data?.responseData?.translatedText || '').trim();
  if (!translated || translated.toUpperCase().includes('MYMEMORY WARNING')) {
    return null;
  }
  const matches = Array.isArray(data?.matches)
    ? dedupeStrings(
        data.matches
          .filter((m) => m && typeof m.translation === 'string' && m.translation.trim())
          .map((m) => m.translation),
        5
      )
    : [];
  return { translation: translated, alternatives: matches, dictEntries: [], source: 'mymemory' };
}

async function directTranslateChunk(text, from = 'en', to = 'ru', withDict = false, signal = undefined) {
  try {
    const g = await googleTranslateSingle(text, from, to, withDict, signal);
    if (g && g.translation) return g;
  } catch {
    if (signal?.aborted) return null;
    // Fall through to MyMemory
  }
  try {
    const m = await myMemoryTranslate(text, from, to, signal);
    if (m && m.translation) return m;
  } catch {
    // Offline or blocked
  }
  return null;
}

function splitIntoChunks(text, maxLen = 1500) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  const paragraphs = text.split(/\n+/);
  let current = '';
  for (const p of paragraphs) {
    if (current && current.length + p.length + 1 > maxLen) {
      chunks.push(current);
      current = '';
    }
    if (p.length <= maxLen) {
      current = current ? `${current}\n${p}` : p;
    } else {
      const sentences = p.match(/[^.!?]+[.!?]*\s*/g) || [p];
      for (const s of sentences) {
        if (current && current.length + s.length > maxLen) {
          chunks.push(current.trim());
          current = '';
        }
        current += s;
      }
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * Batch-translate an array of short English strings in ONE request by joining on newline.
 */
async function batchTranslateLines(lines, from = 'en', to = 'ru') {
  const cleaned = lines.map((line) => String(line || '').replace(/\r?\n+/g, ' ').trim());
  const nonEmptyIndices = [];
  const payloadLines = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i]) {
      nonEmptyIndices.push(i);
      payloadLines.push(cleaned[i]);
    }
  }
  if (payloadLines.length === 0) return lines.map(() => '');

  const joined = payloadLines.join('\n');
  const res = await directTranslateChunk(joined, from, to, false);
  const out = lines.map(() => '');
  if (!res || !res.translation) return out;

  const translatedLines = res.translation.split(/\r?\n/);
  if (translatedLines.length === payloadLines.length) {
    for (let j = 0; j < nonEmptyIndices.length; j++) {
      out[nonEmptyIndices[j]] = translatedLines[j].trim();
    }
    return out;
  }

  // Fallback if provider collapsed newlines: try individual translations for top 4 lines
  const subsetCount = Math.min(nonEmptyIndices.length, 4);
  await Promise.all(
    Array.from({ length: subsetCount }, async (_, j) => {
      const r = await directTranslateChunk(payloadLines[j], from, to, false);
      if (r && r.translation) {
        out[nonEmptyIndices[j]] = r.translation.trim();
      }
    })
  );
  return out;
}

// ---------------------------------------------------------------------------
// Free Dictionary API Parsing
// ---------------------------------------------------------------------------

async function fetchFreeDictionary(word) {
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
  const entries = await fetchJsonWithTimeout(url, {}, 5000);
  if (!Array.isArray(entries) || entries.length === 0) return null;

  let phonetic = '';
  const phonetics = { us: '', uk: '' };
  const audioUrls = { us: null, uk: null };
  let firstAudio = null;

  const meaningMap = new Map();

  for (const entry of entries) {
    if (!phonetic && typeof entry.phonetic === 'string' && entry.phonetic.trim()) {
      phonetic = entry.phonetic.trim();
    }
    if (Array.isArray(entry.phonetics)) {
      for (const ph of entry.phonetics) {
        const text = typeof ph?.text === 'string' ? ph.text.trim() : '';
        let audio = typeof ph?.audio === 'string' ? ph.audio.trim() : '';
        if (audio.startsWith('//')) audio = `https:${audio}`;
        if (text && !phonetic) phonetic = text;
        if (audio) {
          const lowAudio = audio.toLowerCase();
          if (!firstAudio) firstAudio = audio;
          if (/-us\.mp3|us\.mp3|\/us\//.test(lowAudio)) {
            if (!audioUrls.us) audioUrls.us = audio;
            if (text && !phonetics.us) phonetics.us = text;
          } else if (/-uk\.mp3|-gb\.mp3|uk\.mp3|\/uk\//.test(lowAudio)) {
            if (!audioUrls.uk) audioUrls.uk = audio;
            if (text && !phonetics.uk) phonetics.uk = text;
          }
        }
      }
    }

    if (Array.isArray(entry.meanings)) {
      for (const m of entry.meanings) {
        const pos = normalizePosKey(m?.partOfSpeech);
        if (!meaningMap.has(pos)) {
          meaningMap.set(pos, {
            partOfSpeech: pos,
            partOfSpeechRu: posToRu(pos),
            translations: [],
            definitions: [],
            synonyms: [],
            antonyms: [],
          });
        }
        const bucket = meaningMap.get(pos);

        if (Array.isArray(m.synonyms)) bucket.synonyms.push(...m.synonyms);
        if (Array.isArray(m.antonyms)) bucket.antonyms.push(...m.antonyms);

        if (Array.isArray(m.definitions)) {
          for (const d of m.definitions) {
            const en = typeof d?.definition === 'string' ? d.definition.trim() : '';
            if (!en) continue;
            const exampleEn = typeof d?.example === 'string' ? d.example.trim() : '';
            if (Array.isArray(d.synonyms)) bucket.synonyms.push(...d.synonyms);
            if (Array.isArray(d.antonyms)) bucket.antonyms.push(...d.antonyms);
            if (bucket.definitions.length < 5) {
              bucket.definitions.push({
                en,
                ru: '',
                exampleEn,
                exampleRu: '',
              });
            }
          }
        }
      }
    }
  }

  if (!phonetics.us && phonetic) phonetics.us = phonetic;
  if (!phonetics.uk && phonetic) phonetics.uk = phonetic;

  const settings = getSettings();
  const preferredAccent = settings?.accent === 'uk' ? 'uk' : 'us';
  const audioUrl =
    (preferredAccent === 'uk' ? audioUrls.uk || audioUrls.us : audioUrls.us || audioUrls.uk) ||
    firstAudio ||
    null;

  const meanings = [];
  for (const bucket of meaningMap.values()) {
    bucket.synonyms = dedupeStrings(bucket.synonyms, 10);
    bucket.antonyms = dedupeStrings(bucket.antonyms, 8);
    meanings.push(bucket);
  }

  return {
    dictWord: entries[0]?.word || word,
    phonetic: phonetic || phonetics.us || phonetics.uk || '',
    phonetics,
    audioUrl,
    audioUrls,
    meanings,
  };
}

async function fetchDictionaryWithFallback(analysis) {
  const tried = new Set();
  const queue = [];
  if (analysis.lemma) queue.push(analysis.lemma);
  for (const cand of analysis.candidateLemmas || []) {
    if (cand && !queue.includes(cand)) queue.push(cand);
  }
  if (analysis.clean && !queue.includes(analysis.clean)) queue.push(analysis.clean);

  for (const candidate of queue.slice(0, 3)) {
    if (tried.has(candidate)) continue;
    tried.add(candidate);
    try {
      const res = await fetchFreeDictionary(candidate);
      if (res && res.meanings.length > 0) return res;
    } catch (err) {
      if (err && err.status !== 404) break;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Datamuse API Fallback (100k+ English words with exact IPA & definitions)
// ---------------------------------------------------------------------------

function normalizeDatamuseIpa(rawIpa) {
  let inner = String(rawIpa || '').trim().replace(/^\/+|\/+$/g, '');
  if (!inner) return '';
  inner = inner
    .replace(/ɫ/g, 'l')
    .replace(/ɹ/g, 'r')
    .replace(/ɡ/g, 'g')
    .replace(/ɚ/g, 'ər');
  if (inner.includes('ɝ')) {
    const stressIdx = inner.indexOf('ˈ');
    let out = '';
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === 'ɝ') {
        out += stressIdx !== -1 && i > stressIdx + 2 ? 'ər' : 'ɜr';
      } else {
        out += inner[i];
      }
    }
    inner = out;
  }
  return `/${inner}/`;
}

async function fetchDatamuse(word, signal = undefined, timeoutMs = 4000) {
  if (!word) return null;
  const url = `https://api.datamuse.com/words?sp=${encodeURIComponent(word)}&md=rd&ipa=1&max=1`;
  const list = await fetchJsonWithTimeout(url, { signal }, timeoutMs);
  if (!Array.isArray(list) || list.length === 0) return null;
  const item = list[0];
  if (!item || String(item.word || '').toLowerCase() !== word.toLowerCase()) return null;

  let phonetic = '';
  if (Array.isArray(item.tags)) {
    const ipaTag = item.tags.find((t) => typeof t === 'string' && t.startsWith('ipa_pron:'));
    if (ipaTag) {
      phonetic = normalizeDatamuseIpa(ipaTag.slice('ipa_pron:'.length));
    }
  }

  const posMap = { n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb', u: 'other' };
  const meaningMap = new Map();
  if (Array.isArray(item.defs)) {
    for (const rawDef of item.defs) {
      if (typeof rawDef !== 'string') continue;
      const tabIdx = rawDef.indexOf('\t');
      const posCode = tabIdx !== -1 ? rawDef.slice(0, tabIdx).trim().toLowerCase() : 'u';
      const defText = (tabIdx !== -1 ? rawDef.slice(tabIdx + 1) : rawDef).trim();
      if (!defText) continue;
      const pos = posMap[posCode] || 'other';
      if (!meaningMap.has(pos)) {
        meaningMap.set(pos, {
          partOfSpeech: pos,
          partOfSpeechRu: posToRu(pos),
          translations: [],
          definitions: [],
          synonyms: [],
          antonyms: [],
        });
      }
      const bucket = meaningMap.get(pos);
      if (bucket.definitions.length < 4) {
        bucket.definitions.push({
          en: defText,
          ru: '',
          exampleEn: '',
          exampleRu: '',
        });
      }
    }
  }

  const meanings = Array.from(meaningMap.values());
  if (!phonetic && meanings.length === 0) return null;

  return {
    word: item.word,
    phonetic,
    phonetics: { us: phonetic, uk: phonetic },
    meanings,
  };
}

async function fetchDatamuseWithFallback(analysis, signal = undefined, timeoutMs = 4000) {
  const queue = [];
  if (analysis.clean) queue.push(analysis.clean);
  if (analysis.lemma && analysis.lemma !== analysis.clean) queue.push(analysis.lemma);

  let bestPhonetic = '';
  let bestMeanings = [];

  for (const cand of queue) {
    if (signal?.aborted) break;
    try {
      const dm = await fetchDatamuse(cand, signal, timeoutMs);
      if (!dm) continue;
      if (!bestPhonetic && dm.phonetic) {
        bestPhonetic =
          cand === analysis.clean
            ? dm.phonetic
            : deriveInflectedIpa(dm.phonetic, analysis.clean, cand, analysis);
      }
      if (bestMeanings.length === 0 && dm.meanings.length > 0) {
        bestMeanings = dm.meanings;
      }
      if (bestPhonetic && bestMeanings.length > 0) break;
    } catch {
      // Non-fatal fallback
    }
  }

  if (!bestPhonetic && bestMeanings.length === 0) return null;
  return {
    phonetic: bestPhonetic,
    phonetics: { us: bestPhonetic, uk: bestPhonetic },
    meanings: bestMeanings,
  };
}

// ---------------------------------------------------------------------------
// Morphology Enrichment (shared by Instant, Backend & Autonomous paths)
// ---------------------------------------------------------------------------

function resolveGrammarTargets(analysis, meanings) {
  const posList = (meanings || []).map((m) => normalizePosKey(m.partOfSpeech));
  const candidates = analysis.candidateLemmas || [analysis.lemma];

  const hasVerbMeaning = posList.includes('verb') || analysis.posHint === 'verb';
  const hasNounMeaning = posList.includes('noun') || analysis.posHint === 'noun';
  const hasAdjMeaning = posList.includes('adjective') || analysis.posHint === 'adjective';

  let verbBase = null;
  if (hasVerbMeaning) {
    if (analysis.posHint === 'verb') {
      verbBase = analysis.lemma;
    } else {
      const irregCand = candidates.find((c) => Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, c));
      verbBase = irregCand || analysis.lemma;
    }
  } else {
    const altIrreg = candidates.find((c) => Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, c));
    if (altIrreg && analysis.isIrregular && (analysis.formNote || '').includes('глагол')) {
      verbBase = altIrreg;
    }
  }

  const nounBase = hasNounMeaning ? analysis.lemma : null;
  const adjBase = hasAdjMeaning ? analysis.lemma : null;

  return { verbBase, nounBase, adjBase };
}

const PROPER_DEF_HINT_RE =
  /\b(female given name|male given name|given name|first name|surname|family name|proper noun|character in|city in|town in|country in|river in|region in|capital of|goddess of|god of|mythological|fictional character)\b/i;

function detectProperName(analysis, meanings, hasStandardDictEntry) {
  const rawTrimmed = String(analysis?.original || '').replace(/^[^A-Za-z]+/, '');
  const isCapitalized = /^[A-Z][a-z]/.test(rawTrimmed);
  const inQuickDict =
    Boolean(analysis?.clean && quickDictMap.has(analysis.clean)) ||
    Boolean(analysis?.lemma && quickDictMap.has(analysis.lemma));

  const allEnDefs = [];
  for (const m of meanings || []) {
    for (const d of m.definitions || []) {
      if (d?.en) allEnDefs.push(d.en);
    }
  }
  const hasProperDefHint = allEnDefs.some((txt) => PROPER_DEF_HINT_RE.test(txt));

  if (hasProperDefHint && !inQuickDict) return true;
  if (isCapitalized && !inQuickDict && !hasStandardDictEntry) return true;
  return false;
}

function trimShortGloss(text, maxLen = 95) {
  const cleaned = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^\([^)]+\)\s*/, '')
    .trim()
    .replace(/[.;,]+$/, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function buildShortGloss(meanings, isProperName, existingGloss = '') {
  if (existingGloss && String(existingGloss).trim()) {
    return trimShortGloss(existingGloss);
  }
  for (const m of meanings || []) {
    for (const d of m.definitions || []) {
      if (d?.ru && d.ru.trim()) {
        return trimShortGloss(d.ru);
      }
    }
  }
  // Fallback for English proper-name definitions if translation wasn't available
  for (const m of meanings || []) {
    for (const d of m.definitions || []) {
      const en = String(d?.en || '');
      if (/female given name/i.test(en)) return 'женское имя';
      if (/male given name/i.test(en)) return 'мужское имя';
      if (/given name|first name/i.test(en)) return 'личное имя';
      if (/surname|family name/i.test(en)) return 'фамилия';
    }
  }
  return isProperName ? 'имя собственное' : '';
}

function enrichLookupResult(rawData, analysis, contextSentence = '') {
  const meanings = Array.isArray(rawData?.meanings)
    ? rawData.meanings.map((m) => ({
        partOfSpeech: normalizePosKey(m.partOfSpeech),
        partOfSpeechRu: m.partOfSpeechRu || posToRu(m.partOfSpeech),
        translations: dedupeStrings(m.translations || [], 10),
        definitions: Array.isArray(m.definitions)
          ? m.definitions.map((d) => ({
              en: String(d?.en || ''),
              ru: String(d?.ru || ''),
              exampleEn: String(d?.exampleEn || ''),
              exampleRu: String(d?.exampleRu || ''),
            }))
          : [],
        synonyms: dedupeStrings(m.synonyms || [], 10),
        antonyms: dedupeStrings(m.antonyms || [], 8),
      }))
    : [];

  const { verbBase, nounBase, adjBase } = resolveGrammarTargets(analysis, meanings);

  const verbGrammar = verbBase ? buildVerbGrammar(verbBase) : null;
  const nounGrammar = nounBase ? buildNounGrammar(nounBase) : null;
  const adjGrammar = adjBase ? buildAdjectiveGrammar(adjBase) : null;
  const phrasalVerbs = verbBase ? getPhrasalVerbs(verbBase) : [];

  const examples = [];
  const seenEx = new Set();
  for (const ex of rawData?.examples || []) {
    const en = String(ex?.en || '').trim();
    if (!en || seenEx.has(en.toLowerCase())) continue;
    seenEx.add(en.toLowerCase());
    examples.push({ en, ru: String(ex?.ru || '').trim() });
  }
  for (const m of meanings) {
    for (const d of m.definitions) {
      if (d.exampleEn && !seenEx.has(d.exampleEn.toLowerCase()) && examples.length < 8) {
        seenEx.add(d.exampleEn.toLowerCase());
        examples.push({ en: d.exampleEn, ru: d.exampleRu || '' });
      }
    }
  }

  const ramDetails = lookupRamQuickDetails(analysis);

  let quickTranslation = String(rawData?.quickTranslation || '').trim();
  if (!quickTranslation) {
    const firstTr = meanings.find((m) => m.translations.length > 0)?.translations[0];
    if (firstTr) quickTranslation = firstTr;
    else if (ramDetails.quickTranslation) quickTranslation = ramDetails.quickTranslation;
    else if (verbGrammar?.ruGloss) quickTranslation = verbGrammar.ruGloss;
  }

  const allMeaningTrs = [];
  for (const m of meanings) {
    for (const t of m.translations || []) {
      allMeaningTrs.push(t);
    }
  }
  const quickAlts = dedupeStrings(
    [...allMeaningTrs, ...ramDetails.quickAlts].filter(
      (t) => String(t || '').trim().toLowerCase() !== quickTranslation.toLowerCase()
    ),
    4
  );

  const partOfSpeechPrimary =
    rawData?.partOfSpeechPrimary ||
    meanings[0]?.partOfSpeech ||
    analysis.posHint ||
    '';

  const phonetic =
    rawData?.phonetic ||
    rawData?.phonetics?.us ||
    rawData?.phonetics?.uk ||
    ramDetails.ipa ||
    '';
  const phonetics = {
    us: rawData?.phonetics?.us || phonetic,
    uk: rawData?.phonetics?.uk || phonetic,
  };

  const isProperName =
    rawData?.isProperName !== undefined
      ? Boolean(rawData.isProperName)
      : detectProperName(analysis, meanings, Boolean(rawData?.hasFreeDictEntry));
  const shortGloss = buildShortGloss(meanings, isProperName, rawData?.shortGloss || '');

  let contextualHint = rawData?.contextualHint || '';
  if (!contextualHint) {
    if (isProperName) {
      contextualHint = 'имя собственное';
    } else if (analysis.formNote) {
      contextualHint = analysis.formNote;
    } else if (partOfSpeechPrimary) {
      contextualHint = posToRu(partOfSpeechPrimary);
    }
  }

  return {
    original: analysis.original,
    query: analysis.clean,
    word: analysis.clean,
    lemma: analysis.lemma || rawData?.lemma || analysis.clean,
    candidateLemmas: analysis.candidateLemmas,
    posHint: analysis.posHint,
    formNote: analysis.formNote || null,
    isIrregular: Boolean(analysis.isIrregular || verbGrammar?.isIrregular),
    isProperName,
    shortGloss,
    phonetic,
    phonetics,
    audioUrl: rawData?.audioUrl || null,
    audioUrls: rawData?.audioUrls || { us: rawData?.audioUrl || null, uk: null },
    quickTranslation,
    quickAlts,
    contextualHint,
    partOfSpeechPrimary,
    partOfSpeechPrimaryRu: partOfSpeechPrimary ? posToRu(partOfSpeechPrimary) : '',
    meanings,
    examples,
    phrasalVerbs,
    grammar: {
      verb: verbGrammar,
      noun: nounGrammar,
      adjective: adjGrammar,
    },
    contextSentence: contextSentence || '',
    detailsLoaded: rawData?.detailsLoaded !== undefined ? Boolean(rawData.detailsLoaded) : true,
    isInstant: Boolean(rawData?.isInstant),
    source: rawData?.source || 'client',
  };
}

// ---------------------------------------------------------------------------
// 0. Instant 0ms Quick Dictionary & Background Chapter Prewarmer
// ---------------------------------------------------------------------------

/**
 * Eagerly load web/data/quick-dict.json once into RAM Map at app startup.
 * Safe, non-blocking singleton promise; never throws.
 */
export function preloadQuickDict() {
  if (quickDictPromise) return quickDictPromise;

  quickDictPromise = (async () => {
    if (quickDictLoaded && quickDictMap.size > 0) return quickDictMap.size;
    try {
      const dictUrl = new URL('../data/quick-dict.json', import.meta.url).href;
      const res = await fetch(dictUrl, { cache: 'default' });
      if (!res.ok) return 0;
      const data = await res.json();
      if (data && typeof data === 'object') {
        for (const [key, val] of Object.entries(data)) {
          const parsed = parseQuickDictValue(val);
          if (parsed) {
            quickDictMap.set(key.toLowerCase(), parsed);
          }
        }
        quickDictLoaded = true;
      }
      return quickDictMap.size;
    } catch {
      return 0;
    }
  })();

  return quickDictPromise;
}

/**
 * 100% SYNCHRONOUS (<2ms) word lookup from RAM caches + offline quick-dict + morphology.js.
 * Returns null ONLY if no Russian translation exists in any RAM cache yet.
 */
export function getQuickWordSync(rawWord) {
  const analysis = analyzeWordForm(rawWord);
  if (!analysis.clean) return null;

  // 1. Already fully loaded in RAM? Return full object immediately!
  if (fullLookupCache.has(analysis.clean)) {
    const full = fullLookupCache.get(analysis.clean);
    return {
      ...full,
      original: analysis.original,
      isInstant: true,
      detailsLoaded: true,
      hasCompleteQuick: Boolean(full.quickTranslation && full.phonetic),
    };
  }

  // 2. Check RAM quick caches (quickDictMap -> chapterQuickCache -> lemma -> irregular verb gloss)
  const { quickTranslation, quickAlts, ipa, shortGloss, isProperName } = lookupRamQuickDetails(analysis);
  if (!quickTranslation) {
    return null;
  }

  // 3. Synchronously attach offline verb/noun/adj grammar & phrasal verbs
  const { verbBase, nounBase, adjBase } = resolveGrammarTargets(analysis, []);
  const verbGrammar = verbBase ? buildVerbGrammar(verbBase) : null;
  const nounGrammar = nounBase ? buildNounGrammar(nounBase) : null;
  const adjGrammar = adjBase ? buildAdjectiveGrammar(adjBase) : null;
  const phrasalVerbs = verbBase ? getPhrasalVerbs(verbBase) : [];

  const partOfSpeechPrimary = analysis.posHint || (verbGrammar ? 'verb' : '');
  const contextualHint =
    isProperName
      ? 'имя собственное'
      : analysis.formNote || (partOfSpeechPrimary ? posToRu(partOfSpeechPrimary) : '');

  // Seed a lightweight meanings entry so alt-translation collectors render rich senses at t = 0ms
  const seededTranslations = dedupeStrings([quickTranslation, ...quickAlts], 6);
  const seededMeanings =
    seededTranslations.length > 0
      ? [
          {
            partOfSpeech: partOfSpeechPrimary || 'other',
            partOfSpeechRu: partOfSpeechPrimary ? posToRu(partOfSpeechPrimary) : 'слово',
            translations: seededTranslations,
            definitions: [],
            synonyms: [],
            antonyms: [],
          },
        ]
      : [];

  return {
    original: analysis.original,
    query: analysis.clean,
    word: analysis.clean,
    lemma: analysis.lemma,
    candidateLemmas: analysis.candidateLemmas,
    posHint: analysis.posHint,
    formNote: analysis.formNote || null,
    isIrregular: Boolean(analysis.isIrregular || verbGrammar?.isIrregular),
    isProperName,
    shortGloss,
    quickTranslation,
    quickAlts,
    contextualHint,
    partOfSpeechPrimary,
    partOfSpeechPrimaryRu: partOfSpeechPrimary ? posToRu(partOfSpeechPrimary) : '',
    phonetic: ipa,
    phonetics: { us: ipa, uk: ipa },
    audioUrl: null,
    audioUrls: { us: null, uk: null },
    meanings: seededMeanings,
    examples: [],
    phrasalVerbs,
    grammar: {
      verb: verbGrammar,
      noun: nounGrammar,
      adjective: adjGrammar,
    },
    isInstant: true,
    detailsLoaded: false,
    hasCompleteQuick: Boolean(quickTranslation && ipa),
    source: 'quick-dict',
  };
}

/**
 * Complete fast single-word lookup (~160ms) ONLY when RAM lacks translation or IPA.
 * Runs Google Translate (dt=t&dt=bd) AND Datamuse (IPA + defs) IN PARALLEL so rare words
 * render 100% COMPLETE in ONE single paint with ZERO half-empty flash!
 */
export async function fetchQuickComplete(rawWord, signal = undefined) {
  const analysis = analyzeWordForm(rawWord);
  if (!analysis.clean) {
    return { translation: '', alts: [], ipa: '', shortGloss: '', isProperName: false };
  }

  const existing = lookupRamQuickDetails(analysis);
  if (existing.quickTranslation && existing.ipa) {
    return {
      translation: existing.quickTranslation,
      alts: existing.quickAlts,
      ipa: existing.ipa,
      shortGloss: existing.shortGloss,
      isProperName: existing.isProperName,
    };
  }

  const key = analysis.clean;
  if (inflightQuick.has(key)) {
    return inflightQuick.get(key);
  }

  const normRu = (s) => String(s || '').trim().toLowerCase().replace(/ё/g, 'е');
  const collectDictAlts = (primary, dictEntries = [], seedAlts = []) => {
    const seen = new Set(primary ? [normRu(primary)] : []);
    const out = [];
    const pushTerm = (term) => {
      const trimmed = String(term || '').trim();
      const norm = normRu(trimmed);
      if (!trimmed || seen.has(norm) || out.length >= 4) return;
      seen.add(norm);
      out.push(trimmed);
    };
    for (const block of dictEntries || []) {
      for (const term of block?.translations || []) pushTerm(term);
    }
    for (const s of seedAlts || []) pushTerm(s);
    return out;
  };

  const promise = (async () => {
    // 1. Run Google Translate (dt=t&dt=bd) AND Datamuse (IPA + defs) IN PARALLEL (~160ms!)
    const [gtxRes, dmRes] = await Promise.all([
      googleTranslateSingle(analysis.clean, 'en', 'ru', true, signal, 2400).catch(() => null),
      fetchDatamuseWithFallback(analysis, signal, 2400).catch(() => null),
    ]);

    let translation = gtxRes?.translation?.trim() || existing.quickTranslation || '';
    let alts = collectDictAlts(translation, gtxRes?.dictEntries, existing.quickAlts);

    // Fallback to backend /api/translate or MyMemory if gtx failed
    if (!translation && !signal?.aborted) {
      if (isBackendOnline()) {
        try {
          const data = await fetchJsonWithTimeout(
            apiUrl('/api/translate'),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text: analysis.clean, from: 'en', to: 'ru' }),
              signal,
            },
            2200
          );
          if (data && typeof data.translation === 'string' && data.translation.trim()) {
            translation = data.translation.trim();
          }
        } catch {
          // Non-fatal
        }
      }
      if (!translation) {
        const mm = await myMemoryTranslate(analysis.clean, 'en', 'ru', signal).catch(() => null);
        if (mm?.translation) translation = mm.translation.trim();
      }
    }

    // If untranslated ASCII echo and lemma differs, try lemma with dt=bd
    if (
      !signal?.aborted &&
      (!translation || (!hasCyrillic(translation) && normalizeWord(translation) === analysis.clean)) &&
      analysis.lemma &&
      analysis.lemma !== analysis.clean
    ) {
      const lemmaRes = await googleTranslateSingle(analysis.lemma, 'en', 'ru', true, signal, 2200).catch(() => null);
      if (lemmaRes?.translation) {
        translation = lemmaRes.translation.trim();
        alts = collectDictAlts(translation, lemmaRes.dictEntries, alts);
      }
    }

    // Blend base-lemma alts from quickDict if still empty
    if (alts.length === 0 && analysis.lemma && analysis.lemma !== analysis.clean) {
      const lemmaEntry = getQuickDictEntry(analysis.lemma);
      if (lemmaEntry) {
        alts = collectDictAlts(translation, [], [lemmaEntry.main, ...(lemmaEntry.alts || [])]);
      }
    }

    const ipa = existing.ipa || dmRes?.phonetic || '';
    const dmMeanings = dmRes?.meanings || [];
    const isProperName = detectProperName(analysis, dmMeanings, false);

    // Translate top Datamuse definition ONLY when alts is empty (or proper name) to populate shortGloss
    let shortGloss = existing.shortGloss || '';
    if (!shortGloss && (alts.length === 0 || isProperName) && !signal?.aborted) {
      const topEnDef = dmMeanings[0]?.definitions?.[0]?.en || '';
      if (topEnDef) {
        const trDef = await googleTranslateSingle(topEnDef, 'en', 'ru', false, signal, 1800).catch(() => null);
        if (trDef?.translation && hasCyrillic(trDef.translation)) {
          shortGloss = trimShortGloss(trDef.translation);
        }
      }
      if (!shortGloss) {
        shortGloss = buildShortGloss(dmMeanings, isProperName);
      }
    }

    if (translation) {
      setChapterQuickEntry(analysis.clean, translation, alts, {
        ipa,
        shortGloss,
        isProperName,
      });
    }

    return { translation, alts, ipa, shortGloss, isProperName };
  })();

  inflightQuick.set(key, promise);
  try {
    return await promise;
  } catch {
    return { translation: '', alts: [], ipa: '', shortGloss: '', isProperName: false };
  } finally {
    inflightQuick.delete(key);
  }
}

/**
 * Backward-compatible alias for fetchQuickComplete(rawWord).
 */
export async function fetchQuickTranslationFast(rawWord) {
  return fetchQuickComplete(rawWord);
}

/**
 * Silently prewarm up to 35 unique words in the open chapter that are missing from quickDictMap
 * (or missing IPA) using fetchQuickComplete (3 concurrent, 200ms spacing, cancellable).
 * NEVER stores bare IPA-less 1-word stubs in chapterQuickCache!
 */
export function prewarmChapterWords(chapterText) {
  if (chapterPrewarmController) {
    try {
      chapterPrewarmController.abort();
    } catch {
      // Ignore
    }
    chapterPrewarmController = null;
  }

  const rawText = String(chapterText || '');
  if (!rawText.trim()) return;

  const controller = new AbortController();
  chapterPrewarmController = controller;
  const { signal } = controller;

  (async () => {
    try {
      await preloadQuickDict();
      if (signal.aborted) return;

      const tokens = rawText.match(/[A-Za-z]+(?:['’][A-Za-z]+)*/g) || [];
      const rareWords = [];
      const seen = new Set();

      for (const tok of tokens) {
        const clean = normalizeWord(tok);
        if (!clean || clean.length < 3 || seen.has(clean)) continue;
        if (clean.includes("'") || clean.includes('-')) continue;
        seen.add(clean);

        if (fullLookupCache.has(clean)) continue;
        const chEntry = getChapterQuickEntry(clean);
        if (chEntry?.main && chEntry?.ipa) continue;

        const analysis = analyzeWordForm(tok);
        const ram = lookupRamQuickDetails(analysis);
        // Skip any word that ALREADY has complete instant translation + IPA in RAM!
        if (ram.quickTranslation && ram.ipa) continue;

        rareWords.push(tok);
        if (rareWords.length >= 35) break;
      }

      if (rareWords.length === 0 || signal.aborted) return;

      const CONCURRENCY = 3;
      for (let i = 0; i < rareWords.length; i += CONCURRENCY) {
        if (signal.aborted) return;
        const wave = rareWords.slice(i, i + CONCURRENCY);
        await Promise.all(wave.map((w) => fetchQuickComplete(w, signal).catch(() => null)));

        if (i + CONCURRENCY < rareWords.length && !signal.aborted) {
          await new Promise((resolve) => {
            const t = setTimeout(resolve, 200);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true }
            );
          });
        }
      }
    } catch {
      // Background prewarm is strictly best-effort and silent
    }
  })();
}

// ---------------------------------------------------------------------------
// 1. Public: lookupWord(rawWord, contextSentence = '')
// ---------------------------------------------------------------------------

export async function lookupWord(rawWord, contextSentence = '') {
  const analysis = analyzeWordForm(rawWord);
  if (!analysis.clean) {
    return enrichLookupResult({ source: 'empty', detailsLoaded: true }, analysis, contextSentence);
  }

  // 1a. Check RAM fullLookupCache first (0ms)
  if (fullLookupCache.has(analysis.clean)) {
    const cachedRam = fullLookupCache.get(analysis.clean);
    return {
      ...cachedRam,
      original: analysis.original,
      contextSentence: contextSentence || cachedRam.contextSentence || '',
      detailsLoaded: true,
    };
  }

  const cacheKey = `word_v2:${analysis.clean}`;

  // 1b. Check IndexedDB cache
  try {
    const cached = await getCachedLookup(cacheKey);
    if (cached && (cached.quickTranslation || (cached.meanings && cached.meanings.length > 0))) {
      const hydrated = {
        ...cached,
        original: analysis.original,
        contextSentence: contextSentence || cached.contextSentence || '',
        detailsLoaded: true,
      };
      fullLookupCache.set(analysis.clean, hydrated);
      if (hydrated.quickTranslation) {
        setChapterQuickEntry(analysis.clean, hydrated.quickTranslation, hydrated.quickAlts || [], {
          ipa: hydrated.phonetic,
          shortGloss: hydrated.shortGloss,
          isProperName: hydrated.isProperName,
        });
      }
      return hydrated;
    }
  } catch {
    // Ignore storage read errors
  }

  // Deduplicate simultaneous requests for the same clean word
  if (inflightLookups.has(cacheKey)) {
    const shared = await inflightLookups.get(cacheKey);
    return {
      ...shared,
      original: analysis.original,
      contextSentence: contextSentence || '',
      detailsLoaded: true,
    };
  }

  const promise = (async () => {
    // 2. Try local FastAPI backend if online
    if (isBackendOnline() && getBackendFeatures()?.lookup) {
      try {
        const qs = new URLSearchParams({
          word: analysis.clean,
          context: String(contextSentence || '').slice(0, 400),
        });
        const serverData = await fetchJsonWithTimeout(apiUrl(`/api/lookup?${qs.toString()}`), {}, 6500);
        if (serverData && (serverData.quickTranslation || serverData.meanings?.length)) {
          const enriched = enrichLookupResult(
            { ...serverData, source: serverData.source || 'server', detailsLoaded: true },
            analysis,
            contextSentence
          );
          fullLookupCache.set(analysis.clean, enriched);
          if (enriched.quickTranslation) {
            setChapterQuickEntry(analysis.clean, enriched.quickTranslation, enriched.quickAlts || [], {
              ipa: enriched.phonetic,
              shortGloss: enriched.shortGloss,
              isProperName: enriched.isProperName,
            });
          }
          try {
            await setCachedLookup(cacheKey, enriched);
          } catch {
            // Non-fatal
          }
          return enriched;
        }
      } catch {
        // Transparent fallback to autonomous browser mode
      }
    }

    // 3. Autonomous browser mode: fetch Free Dictionary + Translation in parallel
    const [dictRes, trCleanRes, trLemmaRes] = await Promise.all([
      fetchDictionaryWithFallback(analysis),
      directTranslateChunk(analysis.clean, 'en', 'ru', true),
      analysis.lemma && analysis.lemma !== analysis.clean
        ? directTranslateChunk(analysis.lemma, 'en', 'ru', true)
        : Promise.resolve(null),
    ]);

    // 3b. Datamuse API fallback whenever Free Dictionary returned 404, empty IPA, or empty meanings!
    let datamuseRes = null;
    if (!dictRes || !dictRes.phonetic || !dictRes.meanings?.length) {
      datamuseRes = await fetchDatamuseWithFallback(analysis);
    }

    // Determine primary Russian translation (with quick-dict fallback)
    let quickTranslation = trCleanRes?.translation || trLemmaRes?.translation || '';
    if (
      quickTranslation &&
      normalizeWord(quickTranslation) === analysis.clean &&
      trLemmaRes?.translation &&
      normalizeWord(trLemmaRes.translation) !== analysis.lemma
    ) {
      quickTranslation = trLemmaRes.translation;
    }
    if (!quickTranslation || (!hasCyrillic(quickTranslation) && normalizeWord(quickTranslation) === analysis.clean)) {
      const ramGloss = lookupRamQuickTranslation(analysis);
      if (ramGloss) quickTranslation = ramGloss;
    }

    // Merge meanings from Free Dictionary (or Datamuse fallback) + Google Translate bilingual dictionary
    const meaningsByPos = new Map();
    const primarySourceMeanings =
      dictRes?.meanings?.length ? dictRes.meanings : (datamuseRes?.meanings || []);
    for (const m of primarySourceMeanings) {
      meaningsByPos.set(m.partOfSpeech, {
        ...m,
        translations: [...(m.translations || [])],
        definitions: m.definitions.map((d) => ({ ...d })),
      });
    }

    const dictBlocks = [
      ...(trCleanRes?.dictEntries || []),
      ...(trLemmaRes?.dictEntries || []),
    ];
    for (const block of dictBlocks) {
      const pos = normalizePosKey(block.partOfSpeech);
      if (meaningsByPos.has(pos)) {
        const existing = meaningsByPos.get(pos);
        existing.translations = dedupeStrings([...existing.translations, ...block.translations], 10);
      } else {
        meaningsByPos.set(pos, {
          partOfSpeech: pos,
          partOfSpeechRu: posToRu(pos),
          translations: dedupeStrings(block.translations, 10),
          definitions: [],
          synonyms: [],
          antonyms: [],
        });
      }
    }

    const meanings = Array.from(meaningsByPos.values());

    // Collect up to 6 unique dictionary example sentences + up to 4 short English definitions for batch RU translation
    const uniqueExamples = [];
    const exampleSeen = new Set();
    const exampleRefs = [];
    for (const m of meanings) {
      for (const d of m.definitions) {
        if (d.exampleEn) {
          const key = d.exampleEn.toLowerCase();
          if (!exampleSeen.has(key) && uniqueExamples.length < 6) {
            exampleSeen.add(key);
            uniqueExamples.push(d.exampleEn);
          }
          const idx = uniqueExamples.findIndex((e) => e.toLowerCase() === key);
          if (idx !== -1) exampleRefs.push({ def: d, idx });
        }
      }
    }

    const defToTranslate = [];
    for (const m of meanings) {
      for (const d of m.definitions) {
        if (d.en && !d.ru && defToTranslate.length < 4) {
          defToTranslate.push(d);
        }
      }
    }

    const batchPayload = [
      ...uniqueExamples,
      ...defToTranslate.map((d) => d.en),
    ];

    let translatedBatch = [];
    if (batchPayload.length > 0) {
      try {
        translatedBatch = await batchTranslateLines(batchPayload, 'en', 'ru');
      } catch {
        translatedBatch = batchPayload.map(() => '');
      }
    }

    const examples = uniqueExamples.map((en, idx) => ({
      en,
      ru: translatedBatch[idx] || '',
    }));

    for (const ref of exampleRefs) {
      ref.def.exampleRu = translatedBatch[ref.idx] || '';
    }
    for (let i = 0; i < defToTranslate.length; i++) {
      defToTranslate[i].ru = translatedBatch[uniqueExamples.length + i] || '';
    }

    // Resolve best phonetic: FreeDict (derived if fetched lemma for inflected word!) -> Datamuse -> RAM derived IPA
    let bestPhonetic = dictRes?.phonetic || '';
    if (
      bestPhonetic &&
      dictRes?.dictWord &&
      normalizeWord(dictRes.dictWord) !== analysis.clean
    ) {
      bestPhonetic = deriveInflectedIpa(bestPhonetic, analysis.clean, normalizeWord(dictRes.dictWord), analysis);
    }
    if (!bestPhonetic && datamuseRes?.phonetic) {
      bestPhonetic = datamuseRes.phonetic;
    }

    const bestPhonetics = {
      us: dictRes?.phonetics?.us && normalizeWord(dictRes.dictWord) === analysis.clean
        ? dictRes.phonetics.us
        : (bestPhonetic || datamuseRes?.phonetics?.us || ''),
      uk: dictRes?.phonetics?.uk && normalizeWord(dictRes.dictWord) === analysis.clean
        ? dictRes.phonetics.uk
        : (bestPhonetic || datamuseRes?.phonetics?.uk || ''),
    };

    const hasRemoteData = Boolean(trCleanRes || trLemmaRes || dictRes || datamuseRes || meanings.length > 0);
    const enriched = enrichLookupResult(
      {
        phonetic: bestPhonetic,
        phonetics: bestPhonetics,
        audioUrl: dictRes?.audioUrl || null,
        audioUrls: dictRes?.audioUrls || { us: null, uk: null },
        quickTranslation,
        meanings,
        examples,
        hasFreeDictEntry: Boolean(dictRes && dictRes.meanings?.length),
        detailsLoaded: true,
        source: hasRemoteData ? 'client' : 'offline-morphology',
      },
      analysis,
      contextSentence
    );

    if (hasRemoteData) {
      fullLookupCache.set(analysis.clean, enriched);
      if (enriched.quickTranslation) {
        setChapterQuickEntry(analysis.clean, enriched.quickTranslation, enriched.quickAlts || [], {
          ipa: enriched.phonetic,
          shortGloss: enriched.shortGloss,
          isProperName: enriched.isProperName,
        });
      }
      try {
        await setCachedLookup(cacheKey, enriched);
      } catch {
        // Non-fatal
      }
    }

    return enriched;
  })();

  inflightLookups.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inflightLookups.delete(cacheKey);
  }
}

// ---------------------------------------------------------------------------
// 2. Public: translateText(text, from = 'en', to = 'ru')
// ---------------------------------------------------------------------------

export async function translateText(text, from = 'en', to = 'ru') {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return { translation: '', source: 'empty' };
  }

  const cacheKey = `tr:${from}:${to}:${fastHash(trimmed)}:${trimmed.slice(0, 32)}`;

  try {
    const cached = await getCachedLookup(cacheKey);
    if (cached && typeof cached.translation === 'string' && cached.translation.trim()) {
      return cached;
    }
  } catch {
    // Ignore storage read errors
  }

  // Try backend first when online
  if (isBackendOnline()) {
    try {
      const data = await fetchJsonWithTimeout(
        apiUrl('/api/translate'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: trimmed, from, to }),
        },
        8000
      );
      if (data && typeof data.translation === 'string' && data.translation.trim()) {
        const result = {
          translation: data.translation.trim(),
          source: data.source || 'server',
        };
        try {
          await setCachedLookup(cacheKey, result);
        } catch {
          // Non-fatal
        }
        return result;
      }
    } catch {
      // Fall back to direct translation
    }
  }

  // Direct browser translation (handles long paragraphs via chunking)
  const chunks = splitIntoChunks(trimmed, 1500);
  const translatedChunks = [];
  let usedSource = 'google-gtx';

  for (const chunk of chunks) {
    const res = await directTranslateChunk(chunk, from, to, false);
    if (!res || !res.translation) {
      throw new Error('Не удалось выполнить перевод. Проверьте подключение к интернету.');
    }
    usedSource = res.source;
    translatedChunks.push(res.translation);
  }

  const result = {
    translation: translatedChunks.join('\n'),
    source: usedSource,
  };

  try {
    await setCachedLookup(cacheKey, result);
  } catch {
    // Non-fatal
  }

  return result;
}

// ---------------------------------------------------------------------------
// 3. Public: explainWordWithAI & testAiConnection (Gemini fallback chain + OpenAI)
// ---------------------------------------------------------------------------

export const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemma-4-31b-it',
];

function extractJsonObject(rawText) {
  const s = String(rawText || '').trim();
  if (!s) throw new Error('Пустой ответ от AI.');
  const stripped = s
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1));
    }
    throw new Error('AI вернул ответ в неожиданном формате.');
  }
}

function normalizeAiPayload(obj, fallbackModel = '') {
  const examples = Array.isArray(obj?.examples)
    ? obj.examples
        .filter((e) => e && (e.en || e.ru))
        .slice(0, 4)
        .map((e) => ({
          en: String(e.en || '').trim(),
          ru: String(e.ru || '').trim(),
        }))
    : [];

  const modelUsed = String(obj?.modelUsed || fallbackModel || '').trim();

  return {
    contextualMeaning: String(obj?.contextualMeaning || '').trim(),
    grammarInSentence: String(obj?.grammarInSentence || '').trim(),
    nuance: String(obj?.nuance || '').trim(),
    examples,
    ...(modelUsed ? { modelUsed } : {}),
  };
}

function buildAiPrompt(word, sentence) {
  const safeWord = String(word || '').trim();
  const safeSentence = String(sentence || '').trim();
  return [
    'Ты опытный преподаватель английского языка для русскоязычных читателей художественной литературы.',
    `Объясни слово "${safeWord}" в контексте предложения: "${safeSentence || safeWord}".`,
    'Верни ТОЛЬКО валидный JSON без лишнего текста со следующей структурой:',
    '{',
    '  "contextualMeaning": "точное значение слова именно в этом предложении на русском (1-2 предложения)",',
    '  "grammarInSentence": "грамматическая форма и роль слова в данном предложении на русском (время, залог, часть речи)",',
    '  "nuance": "оттенок смысла, стиль или частая ошибка/ложный друг переводчика на русском",',
    '  "examples": [',
    '    { "en": "короткий естественный пример на английском с этим словом", "ru": "перевод примера на русский" },',
    '    { "en": "второй пример на английском", "ru": "перевод на русский" }',
    '  ]',
    '}',
  ].join('\n');
}

function formatErrorReason(err) {
  if (!err) return 'неизвестная ошибка';
  if (err.name === 'AbortError') return 'таймаут запроса';
  if (err.status) return `HTTP ${err.status}`;
  return err.message || 'ошибка сети';
}

async function callGeminiDirect(word, sentence, apiKey, customModel) {
  const prompt = buildAiPrompt(word, sentence);
  const rawModels = customModel
    ? [customModel, ...GEMINI_FALLBACK_MODELS]
    : [...GEMINI_FALLBACK_MODELS];

  const modelsToTry = [];
  for (const m of rawModels) {
    const trimmed = String(m || '').trim();
    if (trimmed && !modelsToTry.includes(trimmed)) {
      modelsToTry.push(trimmed);
    }
  }

  const errors = [];

  for (const model of modelsToTry) {
    const isGemma = /^gemma-/i.test(model);
    const generationConfig = isGemma
      ? { temperature: 0.3 }
      : { temperature: 0.3, responseMimeType: 'application/json' };
    const timeoutMs = isGemma ? 16000 : 12000;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    try {
      const data = await fetchJsonWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig,
          }),
        },
        timeoutMs
      );

      const parts = Array.isArray(data?.candidates?.[0]?.content?.parts)
        ? data.candidates[0].content.parts
        : [];
      const text = parts
        .filter((p) => !p?.thought && typeof p?.text === 'string')
        .map((p) => p.text)
        .join('')
        .trim();

      const parsed = normalizeAiPayload(extractJsonObject(text), model);
      if (!parsed.contextualMeaning && !parsed.grammarInSentence) {
        throw new Error('Пустой разбор от модели');
      }
      return { ...parsed, modelUsed: model };
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) {
        throw new Error(
          `Gemini отклонил API-ключ (HTTP ${err.status}). Проверьте корректность ключа в настройках.`
        );
      }
      errors.push({ model, reason: formatErrorReason(err) });
      // Continue to next fallback model on 429, 5xx, 404, 400, timeout, network, or parse error
    }
  }

  const last = errors[errors.length - 1];
  const lastSummary = last ? `${last.model}: ${last.reason}` : 'нет ответа';
  throw new Error(`Все модели Gemini вернули ошибку (последняя: ${lastSummary}).`);
}

async function callOpenAIDirect(word, sentence, apiKey, customModel) {
  const model = String(customModel || '').trim() || 'gpt-4o-mini';
  const prompt = buildAiPrompt(word, sentence);
  try {
    const data = await fetchJsonWithTimeout(
      'https://api.openai.com/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: 'You are a concise English-to-Russian literary language tutor. Always respond with valid JSON only.',
            },
            { role: 'user', content: prompt },
          ],
        }),
      },
      15000
    );
    const text = data?.choices?.[0]?.message?.content || '';
    const parsed = normalizeAiPayload(extractJsonObject(text), data?.model || model);
    if (!parsed.contextualMeaning && !parsed.grammarInSentence) {
      throw new Error('OpenAI вернул пустой ответ.');
    }
    return { ...parsed, modelUsed: data?.model || model };
  } catch (err) {
    if (err?.status === 401 || err?.status === 403) {
      throw new Error('OpenAI отклонил запрос: проверьте корректность API-ключа в настройках.');
    }
    if (err?.status === 429) {
      throw new Error('Превышен лимит запросов или квота OpenAI API.');
    }
    throw new Error(`Ошибка OpenAI API: ${err?.message || 'нет соединения'}`);
  }
}

async function runAiExplainRequest(clean, safeSentence, { provider, apiKey, model, backendAiAvailable }) {
  let result = null;

  if (isBackendOnline()) {
    try {
      const serverRes = await fetchJsonWithTimeout(
        apiUrl('/api/ai-explain'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            word: clean,
            sentence: safeSentence,
            provider,
            apiKey,
            model,
          }),
        },
        20000
      );
      if (serverRes && (serverRes.contextualMeaning || serverRes.grammarInSentence)) {
        result = normalizeAiPayload(serverRes, serverRes.modelUsed || model || '');
      }
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) {
        throw new Error('AI-провайдер отклонил API-ключ (401/403). Проверьте ключ в настройках.');
      }
      if (!apiKey && backendAiAvailable) {
        throw new Error(`Локальный сервер AI вернул ошибку: ${formatErrorReason(err)}.`);
      }
      // Fall back to direct browser call when user has a client API key
    }
  }

  if (!result) {
    if (provider === 'gemini') {
      result = await callGeminiDirect(clean, safeSentence, apiKey, model);
    } else if (provider === 'openai') {
      result = await callOpenAIDirect(clean, safeSentence, apiKey, model);
    } else {
      throw new Error(`Неизвестный провайдер AI: «${provider}». Выберите Gemini или OpenAI в настройках.`);
    }
  }

  return result;
}

export async function explainWordWithAI(word, sentence = '', settings = getSettings()) {
  const cfg = settings || getSettings();
  const rawProvider = String(cfg?.aiProvider || 'none').toLowerCase();
  const apiKey = String(cfg?.aiApiKey || '').trim();
  const model = String(cfg?.aiModel || '').trim();
  const backendAiAvailable = Boolean(isBackendOnline() && getBackendFeatures()?.ai);
  const provider = rawProvider !== 'none' ? rawProvider : (backendAiAvailable ? 'gemini' : 'none');

  if (provider === 'none' || (!apiKey && !(backendAiAvailable && provider === 'gemini'))) {
    throw new Error(
      'AI-объяснение не настроено. Выберите провайдера (Gemini или OpenAI) и укажите ваш API-ключ в настройках.'
    );
  }

  const clean = normalizeWord(word) || String(word || '').trim();
  const safeSentence = String(sentence || '').trim();
  const cacheKey = `ai:${provider}:${model || 'auto-chain'}:${clean}:${fastHash(safeSentence)}`;

  try {
    const cached = await getCachedLookup(cacheKey);
    if (cached && cached.contextualMeaning) {
      return cached;
    }
  } catch {
    // Non-fatal
  }

  const result = await runAiExplainRequest(clean, safeSentence, {
    provider,
    apiKey,
    model,
    backendAiAvailable,
  });

  if (result && (result.contextualMeaning || result.grammarInSentence)) {
    try {
      await setCachedLookup(cacheKey, result);
    } catch {
      // Non-fatal
    }
  }

  return result;
}

/**
 * Lightweight live AI connectivity test (bypasses cache).
 * Returns { ok: true, modelUsed, sample } or throws a clear Russian error.
 */
export async function testAiConnection(settings = getSettings()) {
  const cfg = settings || getSettings();
  const rawProvider = String(cfg?.aiProvider || 'none').toLowerCase();
  const apiKey = String(cfg?.aiApiKey || '').trim();
  const model = String(cfg?.aiModel || '').trim();
  const backendAiAvailable = Boolean(isBackendOnline() && getBackendFeatures()?.ai);
  const provider = rawProvider !== 'none' ? rawProvider : (backendAiAvailable ? 'gemini' : 'none');

  if (provider === 'none' || (!apiKey && !(backendAiAvailable && provider === 'gemini'))) {
    throw new Error('Укажите провайдера (Gemini или OpenAI) и API-ключ, затем повторите проверку.');
  }

  const result = await runAiExplainRequest('stood', 'She stood by the window.', {
    provider,
    apiKey,
    model,
    backendAiAvailable,
  });

  return {
    ok: true,
    modelUsed: result.modelUsed || model || (provider === 'openai' ? 'gpt-4o-mini' : GEMINI_FALLBACK_MODELS[0]),
    sample: result.contextualMeaning || result.grammarInSentence || '',
  };
}
