/**
 * Folio — Hybrid Text-to-Speech & Pronunciation Engine
 * Cascade: Local Neural Edge TTS (/api/tts) -> Dictionary native speaker MP3 -> Browser Web Speech API
 */

import { getSettings, getApiBase, isBackendOnline, getBackendFeatures } from './config.js';

// ---------------------------------------------------------------------------
// Internal Playback & Voice State
// ---------------------------------------------------------------------------

let playbackToken = 0;
let currentAudio = null;
let currentAbortController = null;

// Small LRU cache of Edge TTS blob URLs for instant replay of words/sentences
const MAX_BLOB_CACHE = 40;
const ttsBlobCache = new Map();

let cachedVoices = [];

function refreshVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const list = window.speechSynthesis.getVoices();
    if (Array.isArray(list) && list.length > 0) {
      cachedVoices = list;
    }
  } catch {
    // Ignore browser quirks
  }
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  refreshVoices();
  try {
    window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
  } catch {
    window.speechSynthesis.onvoiceschanged = refreshVoices;
  }
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function apiUrl(path) {
  const base = String(getApiBase() || '').replace(/\/+$/, '');
  return `${base}${path}`;
}

function getCachedBlobUrl(key) {
  if (!ttsBlobCache.has(key)) return null;
  const url = ttsBlobCache.get(key);
  // Refresh LRU recency
  ttsBlobCache.delete(key);
  ttsBlobCache.set(key, url);
  return url;
}

function setCachedBlobUrl(key, url) {
  if (ttsBlobCache.has(key)) {
    ttsBlobCache.delete(key);
  }
  ttsBlobCache.set(key, url);
  while (ttsBlobCache.size > MAX_BLOB_CACHE) {
    const oldestKey = ttsBlobCache.keys().next().value;
    const oldestUrl = ttsBlobCache.get(oldestKey);
    ttsBlobCache.delete(oldestKey);
    try {
      URL.revokeObjectURL(oldestUrl);
    } catch {
      // Non-fatal
    }
  }
}

function pickBestVoice(accent = 'us') {
  refreshVoices();
  const voices = cachedVoices;
  if (!voices || voices.length === 0) return null;

  const targetLang = accent === 'uk' ? 'en-gb' : 'en-us';
  let best = null;
  let bestScore = -1;

  for (const voice of voices) {
    const lang = String(voice.lang || '').replace('_', '-').toLowerCase();
    if (!lang.startsWith('en')) continue;

    let score = 0;
    if (lang === targetLang) score += 100;
    else if (lang.startsWith(targetLang)) score += 90;
    else if (lang.startsWith('en')) score += 20;

    const name = String(voice.name || '');
    if (/natural|neural|online/i.test(name)) score += 60;
    if (accent === 'uk' && /google uk english|sonia|libby|ryan|daniel|serena|arthur|martha/i.test(name)) {
      score += 55;
    } else if (accent !== 'uk' && /google us english|aria|jenny|guy|samantha|alex|ava|allison/i.test(name)) {
      score += 55;
    } else if (/google/i.test(name)) {
      score += 45;
    } else if (/microsoft/i.test(name)) {
      score += 40;
    } else if (/samantha|daniel|karen|moira|alex|serena/i.test(name)) {
      score += 35;
    }

    if (voice.localService) score += 2;

    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }

  return best;
}

function playAudioElement(url, playbackRate, token) {
  return new Promise((resolve) => {
    if (typeof Audio === 'undefined' || token !== playbackToken) {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    try {
      const audio = new Audio(url);
      audio.preload = 'auto';
      audio.playbackRate = playbackRate;
      currentAudio = audio;

      audio.onended = () => {
        if (currentAudio === audio) currentAudio = null;
        finish(true);
      };
      audio.onerror = () => {
        if (currentAudio === audio) currentAudio = null;
        finish(false);
      };

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.then(
          () => {
            // Started successfully; wait for ended/error or next stopSpeech
          },
          () => {
            if (currentAudio === audio) currentAudio = null;
            finish(false);
          }
        );
      }
    } catch {
      finish(false);
    }
  });
}

async function fetchBackendTtsAudio(text, accent, rate, token, timeoutMs = 5000) {
  const key = `${accent}|${rate.toFixed(2)}|${text}`;
  const cachedUrl = getCachedBlobUrl(key);
  if (cachedUrl) {
    return playAudioElement(cachedUrl, 1.0, token);
  }

  const controller = new AbortController();
  currentAbortController = controller;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const qs = new URLSearchParams({
      text,
      accent,
      rate: rate.toFixed(2),
    });
    const res = await fetch(apiUrl(`/api/tts?${qs.toString()}`), {
      signal: controller.signal,
    });
    if (!res.ok) return false;

    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('audio') && !ct.includes('octet-stream')) return false;

    const blob = await res.blob();
    if (!blob || blob.size === 0 || token !== playbackToken) return false;

    const blobUrl = URL.createObjectURL(blob);
    setCachedBlobUrl(key, blobUrl);

    if (token !== playbackToken) return false;
    return await playAudioElement(blobUrl, 1.0, token);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    if (currentAbortController === controller) {
      currentAbortController = null;
    }
  }
}

function speakViaWebSpeech(text, accent, rate, token) {
  return new Promise((resolve) => {
    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof window.SpeechSynthesisUtterance === 'undefined' ||
      token !== playbackToken
    ) {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    try {
      window.speechSynthesis.cancel();
      const utterance = new window.SpeechSynthesisUtterance(text);
      utterance.lang = accent === 'uk' ? 'en-GB' : 'en-US';
      utterance.rate = clamp(rate, 0.6, 1.4, 0.95);

      const voice = pickBestVoice(accent);
      if (voice) utterance.voice = voice;

      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);

      window.speechSynthesis.speak(utterance);
    } catch {
      finish(false);
    }
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Stop any currently playing audio or browser speech synthesis immediately.
 */
export function stopSpeech() {
  playbackToken += 1;

  if (currentAbortController) {
    try {
      currentAbortController.abort();
    } catch {
      // Ignore
    }
    currentAbortController = null;
  }

  if (currentAudio) {
    try {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio.currentTime = 0;
    } catch {
      // Ignore
    }
    currentAudio = null;
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
}

/**
 * Speak a single word with smart cascade:
 * 1) Local neural Edge TTS (/api/tts) when backend online
 * 2) Dictionary native speaker MP3 (audioUrl)
 * 3) Browser Web Speech API with best en-US / en-GB voice
 */
export async function speakWord(word, { audioUrl = null, accent, rate } = {}) {
  const clean = String(word || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;

  stopSpeech();
  const token = playbackToken;

  const settings = getSettings() || {};
  const resolvedAccent = (accent || settings.accent || 'us') === 'uk' ? 'uk' : 'us';
  const resolvedRate = clamp(rate ?? settings.speechRate, 0.6, 1.4, 0.95);

  try {
    // 1. Backend Neural Edge TTS
    if (isBackendOnline() && getBackendFeatures()?.tts) {
      const ok = await fetchBackendTtsAudio(clean, resolvedAccent, resolvedRate, token, 5000);
      if (ok || token !== playbackToken) return ok;
    }

    // 2. Native dictionary audio MP3 (skip if explicit accent clearly mismatches MP3 locale)
    if (audioUrl && token === playbackToken) {
      const lowUrl = String(audioUrl).toLowerCase();
      const accentMismatch =
        (accent === 'uk' && /(-us\.mp3|\/us\/)/.test(lowUrl)) ||
        (accent === 'us' && /(-uk\.mp3|-gb\.mp3|\/uk\/|\/gb\/)/.test(lowUrl));
      if (!accentMismatch) {
        const mp3Rate = clamp(resolvedRate, 0.7, 1.3, 1.0);
        const ok = await playAudioElement(audioUrl, mp3Rate, token);
        if (ok || token !== playbackToken) return ok;
      }
    }

    // 3. Browser Web Speech API fallback
    if (token !== playbackToken) return false;
    return await speakViaWebSpeech(clean, resolvedAccent, resolvedRate, token);
  } catch {
    return false;
  }
}

/**
 * Speak a full sentence or paragraph:
 * 1) Local neural Edge TTS (/api/tts) when backend online
 * 2) Browser Web Speech API
 */
export async function speakSentence(text, { accent, rate } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;

  stopSpeech();
  const token = playbackToken;

  const settings = getSettings() || {};
  const resolvedAccent = (accent || settings.accent || 'us') === 'uk' ? 'uk' : 'us';
  const resolvedRate = clamp(rate ?? settings.speechRate, 0.6, 1.4, 0.95);

  try {
    if (isBackendOnline() && getBackendFeatures()?.tts) {
      // Keep Edge TTS query compact and fast
      const clipped = clean.slice(0, 800);
      const ok = await fetchBackendTtsAudio(clipped, resolvedAccent, resolvedRate, token, 8000);
      if (ok || token !== playbackToken) return ok;
    }

    if (token !== playbackToken) return false;
    return await speakViaWebSpeech(clean, resolvedAccent, resolvedRate, token);
  } catch {
    return false;
  }
}

/**
 * Check whether speech playback is supported in this environment.
 */
export function isSpeechSupported() {
  if (typeof window === 'undefined') return false;
  const hasWebSpeech =
    'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance !== 'undefined';
  const hasBackendTts = Boolean(isBackendOnline() && getBackendFeatures()?.tts && typeof Audio !== 'undefined');
  return hasWebSpeech || hasBackendTts;
}
