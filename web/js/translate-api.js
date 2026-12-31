/**
 * Folio — Dictionary Lookup, Sentence/Paragraph Translation & Optional AI Contextual Explain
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
// Constants & Helpers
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

const inflightLookups = new Map();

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

// ---------------------------------------------------------------------------
// Direct Browser Translation Providers (Google Translate gtx -> MyMemory)
// ---------------------------------------------------------------------------

async function googleTranslateSingle(text, from = 'en', to = 'ru', withDict = false) {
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
  const data = await fetchJsonWithTimeout(url, {}, 5500);
  if (!Array.isArray(data)) return null;

  const segments = Array.isArray(data[0]) ? data[0] : [];
  const translation = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();

  // Bilingual dictionary array (data[1]): [[pos, [ru1, ru2...], [[ru, [enBack...], ...], ...]], ...]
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

async function myMemoryTranslate(text, from = 'en', to = 'ru') {
  const clipped = String(text || '').slice(0, 480);
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clipped)}&langpair=${encodeURIComponent(`${from}|${to}`)}`;
  const data = await fetchJsonWithTimeout(url, {}, 6000);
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

async function directTranslateChunk(text, from = 'en', to = 'ru', withDict = false) {
  try {
    const g = await googleTranslateSingle(text, from, to, withDict);
    if (g && g.translation) return g;
  } catch {
    // Fall through to MyMemory
  }
  try {
    const m = await myMemoryTranslate(text, from, to);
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
      // Split long paragraph by sentences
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

  // Try up to 3 candidates (usually 1 or 2)
  for (const candidate of queue.slice(0, 3)) {
    if (tried.has(candidate)) continue;
    tried.add(candidate);
    try {
      const res = await fetchFreeDictionary(candidate);
      if (res && res.meanings.length > 0) return res;
    } catch (err) {
      // On 404 try next candidate; on network error abort early
      if (err && err.status !== 404) break;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Morphology Enrichment (shared by Backend & Autonomous paths)
// ---------------------------------------------------------------------------

function resolveGrammarTargets(analysis, meanings) {
  const posList = (meanings || []).map((m) => normalizePosKey(m.partOfSpeech));
  const candidates = analysis.candidateLemmas || [analysis.lemma];

  const hasVerbMeaning = posList.includes('verb') || analysis.posHint === 'verb';
  const hasNounMeaning = posList.includes('noun') || analysis.posHint === 'noun';
  const hasAdjMeaning = posList.includes('adjective') || analysis.posHint === 'adjective';

  // Pick the most appropriate base for each POS (e.g., for 'rose': noun='rose', verb='rise'; for 'leaves': noun='leaf', verb='leave')
  let verbBase = null;
  if (hasVerbMeaning) {
    if (analysis.posHint === 'verb') {
      verbBase = analysis.lemma;
    } else {
      const irregCand = candidates.find((c) => Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, c));
      verbBase = irregCand || analysis.lemma;
    }
  } else {
    // Even if dictionary missed verb tag, check if an alt candidate is an irregular verb noted in formNote
    const altIrreg = candidates.find((c) => Object.prototype.hasOwnProperty.call(IRREGULAR_VERBS, c));
    if (altIrreg && analysis.isIrregular && (analysis.formNote || '').includes('глагол')) {
      verbBase = altIrreg;
    }
  }

  const nounBase = hasNounMeaning ? analysis.lemma : null;
  const adjBase = hasAdjMeaning ? analysis.lemma : null;

  return { verbBase, nounBase, adjBase };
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

  // Normalize examples list
  const examples = [];
  const seenEx = new Set();
  for (const ex of rawData?.examples || []) {
    const en = String(ex?.en || '').trim();
    if (!en || seenEx.has(en.toLowerCase())) continue;
    seenEx.add(en.toLowerCase());
    examples.push({ en, ru: String(ex?.ru || '').trim() });
  }
  // Ensure definition examples are also reflected in top-level examples if missing
  for (const m of meanings) {
    for (const d of m.definitions) {
      if (d.exampleEn && !seenEx.has(d.exampleEn.toLowerCase()) && examples.length < 8) {
        seenEx.add(d.exampleEn.toLowerCase());
        examples.push({ en: d.exampleEn, ru: d.exampleRu || '' });
      }
    }
  }

  // Fallback quickTranslation from irregular verb gloss or first meaning translation
  let quickTranslation = String(rawData?.quickTranslation || '').trim();
  if (!quickTranslation) {
    const firstTr = meanings.find((m) => m.translations.length > 0)?.translations[0];
    if (firstTr) quickTranslation = firstTr;
    else if (verbGrammar?.ruGloss) quickTranslation = verbGrammar.ruGloss;
  }

  const partOfSpeechPrimary =
    rawData?.partOfSpeechPrimary ||
    meanings[0]?.partOfSpeech ||
    analysis.posHint ||
    '';

  const phonetic = rawData?.phonetic || rawData?.phonetics?.us || rawData?.phonetics?.uk || '';
  const phonetics = {
    us: rawData?.phonetics?.us || phonetic,
    uk: rawData?.phonetics?.uk || phonetic,
  };

  let contextualHint = rawData?.contextualHint || '';
  if (!contextualHint) {
    if (analysis.formNote) {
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
    phonetic,
    phonetics,
    audioUrl: rawData?.audioUrl || null,
    audioUrls: rawData?.audioUrls || { us: rawData?.audioUrl || null, uk: null },
    quickTranslation,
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
    source: rawData?.source || 'client',
  };
}

// ---------------------------------------------------------------------------
// 1. Public: lookupWord(rawWord, contextSentence = '')
// ---------------------------------------------------------------------------

export async function lookupWord(rawWord, contextSentence = '') {
  const analysis = analyzeWordForm(rawWord);
  if (!analysis.clean) {
    return enrichLookupResult({ source: 'empty' }, analysis, contextSentence);
  }

  const cacheKey = `word:${analysis.clean}`;

  // 1. Check IndexedDB cache
  try {
    const cached = await getCachedLookup(cacheKey);
    if (cached && (cached.quickTranslation || (cached.meanings && cached.meanings.length > 0))) {
      // Ensure morphology fields are up-to-date and preserve caller's rawWord & contextSentence
      return {
        ...cached,
        original: analysis.original,
        contextSentence: contextSentence || cached.contextSentence || '',
      };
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
            { ...serverData, source: serverData.source || 'server' },
            analysis,
            contextSentence
          );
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

    // Determine primary Russian translation
    let quickTranslation = trCleanRes?.translation || trLemmaRes?.translation || '';
    // Avoid untranslated echo if clean failed to translate (e.g. inflected form echoed in English)
    if (
      quickTranslation &&
      normalizeWord(quickTranslation) === analysis.clean &&
      trLemmaRes?.translation &&
      normalizeWord(trLemmaRes.translation) !== analysis.lemma
    ) {
      quickTranslation = trLemmaRes.translation;
    }

    // Merge meanings from Free Dictionary + Google Translate bilingual dictionary
    const meaningsByPos = new Map();
    if (dictRes?.meanings) {
      for (const m of dictRes.meanings) {
        meaningsByPos.set(m.partOfSpeech, {
          ...m,
          translations: [...(m.translations || [])],
          definitions: m.definitions.map((d) => ({ ...d })),
        });
      }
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
    const exampleRefs = []; // [{ def, idx }]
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

    const hasRemoteData = Boolean(quickTranslation || dictRes || meanings.length > 0);
    const enriched = enrichLookupResult(
      {
        phonetic: dictRes?.phonetic || '',
        phonetics: dictRes?.phonetics || { us: '', uk: '' },
        audioUrl: dictRes?.audioUrl || null,
        audioUrls: dictRes?.audioUrls || { us: null, uk: null },
        quickTranslation,
        meanings,
        examples,
        source: hasRemoteData ? 'client' : 'offline-morphology',
      },
      analysis,
      contextSentence
    );

    if (hasRemoteData) {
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
// 3. Public: explainWordWithAI(word, sentence, settings = getSettings())
// ---------------------------------------------------------------------------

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

function normalizeAiPayload(obj) {
  const examples = Array.isArray(obj?.examples)
    ? obj.examples
        .filter((e) => e && (e.en || e.ru))
        .slice(0, 4)
        .map((e) => ({
          en: String(e.en || '').trim(),
          ru: String(e.ru || '').trim(),
        }))
    : [];

  return {
    contextualMeaning: String(obj?.contextualMeaning || '').trim(),
    grammarInSentence: String(obj?.grammarInSentence || '').trim(),
    nuance: String(obj?.nuance || '').trim(),
    examples,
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

async function callGeminiDirect(word, sentence, apiKey, customModel) {
  const prompt = buildAiPrompt(word, sentence);
  const modelsToTry = customModel
    ? [customModel]
    : ['gemini-2.0-flash', 'gemini-2.5-flash'];

  let lastErr = null;
  for (const model of modelsToTry) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    try {
      const data = await fetchJsonWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.3,
              responseMimeType: 'application/json',
            },
          }),
        },
        15000
      );
      const text = data?.candidates?.[0]?.content?.parts
        ?.map((p) => p?.text || '')
        .join('')
        .trim();
      return normalizeAiPayload(extractJsonObject(text));
    } catch (err) {
      lastErr = err;
      if (err?.status === 404 && !customModel) continue;
      break;
    }
  }

  if (lastErr?.status === 400 || lastErr?.status === 401 || lastErr?.status === 403) {
    throw new Error('Gemini отклонил запрос: проверьте корректность API-ключа в настройках.');
  }
  if (lastErr?.status === 429) {
    throw new Error('Превышен лимит запросов Gemini API. Попробуйте чуть позже.');
  }
  throw new Error(`Ошибка Gemini API: ${lastErr?.message || 'нет соединения'}`);
}

async function callOpenAIDirect(word, sentence, apiKey, customModel) {
  const model = customModel || 'gpt-4o-mini';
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
    return normalizeAiPayload(extractJsonObject(text));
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

export async function explainWordWithAI(word, sentence = '', settings = getSettings()) {
  const cfg = settings || getSettings();
  const provider = String(cfg?.aiProvider || 'none').toLowerCase();
  const apiKey = String(cfg?.aiApiKey || '').trim();
  const model = String(cfg?.aiModel || '').trim();

  if (!apiKey || provider === 'none') {
    throw new Error(
      'AI-объяснение не настроено. Выберите провайдера (Gemini или OpenAI) и укажите ваш API-ключ в настройках.'
    );
  }

  const clean = normalizeWord(word) || String(word || '').trim();
  const safeSentence = String(sentence || '').trim();
  const cacheKey = `ai:${provider}:${model || 'default'}:${clean}:${fastHash(safeSentence)}`;

  try {
    const cached = await getCachedLookup(cacheKey);
    if (cached && cached.contextualMeaning) {
      return cached;
    }
  } catch {
    // Non-fatal
  }

  let result = null;

  // Try backend proxy first if online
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
        16000
      );
      if (serverRes && (serverRes.contextualMeaning || serverRes.grammarInSentence)) {
        result = normalizeAiPayload(serverRes);
      }
    } catch {
      // Fall back to direct browser call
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

  if (result && result.contextualMeaning) {
    try {
      await setCachedLookup(cacheKey, result);
    } catch {
      // Non-fatal
    }
  }

  return result;
}
