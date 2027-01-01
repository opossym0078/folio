/**
 * Folio — Instant 0ms Text-to-Speech & Pronunciation Engine
 * Uses offline local OS voices (localService: true) by default for 15-25ms zero-network
 * word playback, with optional natural/neural voices for sentences or explicit user choice.
 */

import { getSettings, getApiBase, isBackendOnline, getBackendFeatures } from './config.js';

// ---------------------------------------------------------------------------
// Internal Playback & Dual Pre-Cached Voice Tables (Instant Local vs Natural)
// ---------------------------------------------------------------------------

let playbackToken = 0;
let currentAudio = null;
let currentAbortController = null;

// Small LRU cache of Edge TTS blob URLs for instant 0ms replay
const MAX_BLOB_CACHE = 48;
const ttsBlobCache = new Map();

let cachedVoices = [];
const bestInstantVoiceCache = { us: null, uk: null };
const bestNaturalVoiceCache = { us: null, uk: null };
let voicesListenerAttached = false;

function scoreInstantVoice(voice, accent) {
  const lang = String(voice.lang || '').replace('_', '-').toLowerCase();
  if (!lang.startsWith('en')) return -1;

  const targetLang = accent === 'uk' ? 'en-gb' : 'en-us';
  let score = 0;

  // CRITICAL: Give +400 to offline local OS voices (15-25ms zero-network latency!)
  if (voice.localService) {
    score += 400;
  }

  if (lang === targetLang) score += 100;
  else if (lang.startsWith(targetLang)) score += 90;
  else score += 20;

  const name = String(voice.name || '');
  if (voice.localService) {
    if (accent === 'uk' && /hazel|george|susan|daniel|serena|arthur|martha|kate|uk|brit/i.test(name)) {
      score += 55;
    } else if (accent !== 'uk' && /zira|david|mark|samantha|alex|ava|allison|us/i.test(name)) {
      score += 55;
    } else if (/microsoft|apple|samantha|daniel/i.test(name)) {
      score += 30;
    }
  } else if (/online|natural|cloud/i.test(name)) {
    // Cloud voices open a network stream (600-1200ms); keep strictly below localService
    score -= 40;
  }

  return score;
}

function scoreNaturalVoice(voice, accent) {
  const lang = String(voice.lang || '').replace('_', '-').toLowerCase();
  if (!lang.startsWith('en')) return -1;

  const targetLang = accent === 'uk' ? 'en-gb' : 'en-us';
  let score = 0;
  if (lang === targetLang) score += 100;
  else if (lang.startsWith(targetLang)) score += 90;
  else score += 20;

  const name = String(voice.name || '');
  if (/natural|neural|online/i.test(name)) score += 60;
  if (accent === 'uk' && /google uk english|sonia|libby|ryan|daniel|serena|arthur|martha|hazel/i.test(name)) {
    score += 55;
  } else if (accent !== 'uk' && /google us english|aria|jenny|guy|samantha|alex|ava|allison|zira/i.test(name)) {
    score += 55;
  } else if (/google/i.test(name)) {
    score += 45;
  } else if (/microsoft/i.test(name)) {
    score += 40;
  } else if (/samantha|daniel|karen|moira|alex|serena/i.test(name)) {
    score += 35;
  }

  if (voice.localService) score += 2;
  return score;
}

function recomputeBestVoices() {
  let instUs = null;
  let instUsScore = -1;
  let instUk = null;
  let instUkScore = -1;

  let natUs = null;
  let natUsScore = -1;
  let natUk = null;
  let natUkScore = -1;

  for (const voice of cachedVoices) {
    const iUs = scoreInstantVoice(voice, 'us');
    if (iUs > instUsScore) {
      instUsScore = iUs;
      instUs = voice;
    }
    const iUk = scoreInstantVoice(voice, 'uk');
    if (iUk > instUkScore) {
      instUkScore = iUk;
      instUk = voice;
    }

    const nUs = scoreNaturalVoice(voice, 'us');
    if (nUs > natUsScore) {
      natUsScore = nUs;
      natUs = voice;
    }
    const nUk = scoreNaturalVoice(voice, 'uk');
    if (nUk > natUkScore) {
      natUkScore = nUk;
      natUk = voice;
    }
  }

  bestInstantVoiceCache.us = instUs;
  bestInstantVoiceCache.uk = instUk;
  bestNaturalVoiceCache.us = natUs;
  bestNaturalVoiceCache.uk = natUk;
}

function refreshVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const list = window.speechSynthesis.getVoices();
    if (Array.isArray(list) && list.length > 0) {
      cachedVoices = list;
      recomputeBestVoices();
    }
  } catch {
    // Ignore browser quirks
  }
}

function selectVoice(accent = 'us', preferInstant = true) {
  const key = accent === 'uk' ? 'uk' : 'us';
  if (!bestInstantVoiceCache[key] && !bestNaturalVoiceCache[key]) {
    refreshVoices();
  }
  const useInstant = preferInstant && (getSettings()?.voiceQuality || 'instant') !== 'natural';
  if (useInstant) {
    return bestInstantVoiceCache[key] || bestNaturalVoiceCache[key] || null;
  }
  return bestNaturalVoiceCache[key] || bestInstantVoiceCache[key] || null;
}

/**
 * Eagerly query speechSynthesis voices and pre-cache both instant offline (localService: true)
 * and natural/neural en-US / en-GB voices in RAM for 0ms synchronous selection on click.
 */
export function preloadVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { us: null, uk: null };
  }
  refreshVoices();
  if (!voicesListenerAttached) {
    voicesListenerAttached = true;
    try {
      window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
    } catch {
      window.speechSynthesis.onvoiceschanged = refreshVoices;
    }
  }
  return {
    us: selectVoice('us', true),
    uk: selectVoice('uk', true),
  };
}

function isNativeAndroidTtsReady() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.FolioApp?.speak === 'function' &&
      Boolean(window.FolioApp?.isTtsReady?.())
    );
  } catch {
    return false;
  }
}

function tryNativeAndroidSpeak(text, accent, rate, volume) {
  if (!isNativeAndroidTtsReady()) return false;
  try {
    return Boolean(window.FolioApp.speak(text, accent, rate, volume));
  } catch {
    return false;
  }
}

/**
 * Return metadata about the currently active click voice for the given accent
 * (respecting native Android TTS and settings.voiceQuality: 'instant' vs 'natural').
 */
export function getActiveVoiceInfo(accent) {
  const settings = getSettings() || {};
  const resolvedAccent = (accent || settings.accent || 'us') === 'uk' ? 'uk' : 'us';
  if (isNativeAndroidTtsReady()) {
    return {
      name: resolvedAccent === 'uk' ? 'Android TTS (UK)' : 'Android TTS (US)',
      lang: resolvedAccent === 'uk' ? 'en-GB' : 'en-US',
      localService: true,
    };
  }
  const voice = selectVoice(resolvedAccent, true);
  if (!voice) {
    return {
      name: '',
      lang: resolvedAccent === 'uk' ? 'en-GB' : 'en-US',
      localService: false,
    };
  }
  return {
    name: String(voice.name || ''),
    lang: String(voice.lang || ''),
    localService: Boolean(voice.localService),
  };
}

// Warm up voices automatically on module load
preloadVoices();

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function apiUrl(path) {
  const base = String(getApiBase() || '').replace(/\/+$/, '');
  return `${base}${path}`;
}

function ttsCacheKey(text, accent, rate) {
  return `${accent}|${rate.toFixed(2)}|${text}`;
}

function getCachedBlobUrl(key) {
  if (!ttsBlobCache.has(key)) return null;
  const url = ttsBlobCache.get(key);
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

function isAccentMismatchUrl(audioUrl, explicitAccent) {
  if (!explicitAccent || !audioUrl) return false;
  const lowUrl = String(audioUrl).toLowerCase();
  return (
    (explicitAccent === 'uk' && /(-us\.mp3|\/us\/)/.test(lowUrl)) ||
    (explicitAccent === 'us' && /(-uk\.mp3|-gb\.mp3|\/uk\/|\/gb\/)/.test(lowUrl))
  );
}

function playAudioElement(url, playbackRate, volume, token) {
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
      audio.volume = clamp(volume, 0, 1, 1.0);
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
            // Started successfully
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

async function fetchBackendTtsAudio(text, accent, rate, volume, token, timeoutMs = 5000) {
  const key = ttsCacheKey(text, accent, rate);
  const cachedUrl = getCachedBlobUrl(key);
  if (cachedUrl) {
    return playAudioElement(cachedUrl, 1.0, volume, token);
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
    return await playAudioElement(blobUrl, 1.0, volume, token);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    if (currentAbortController === controller) {
      currentAbortController = null;
    }
  }
}

/**
 * Calls window.speechSynthesis.speak() SYNCHRONOUSLY inside Promise constructor (0ms delay,
 * preserves iOS/Android/desktop user-gesture activation).
 * Note: does NOT call ss.cancel() redundantly — stopSpeech() already cancelled active speech.
 */
function speakViaWebSpeechSync(text, accent, rate, volume, token, preferInstant = true) {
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
      const ss = window.speechSynthesis;
      const utterance = new window.SpeechSynthesisUtterance(text);
      utterance.lang = accent === 'uk' ? 'en-GB' : 'en-US';
      utterance.rate = clamp(rate, 0.6, 1.4, 0.95);
      utterance.volume = clamp(volume, 0, 1, 1.0);

      const voice = selectVoice(accent, preferInstant);
      if (voice) utterance.voice = voice;

      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);

      ss.speak(utterance);
    } catch {
      finish(false);
    }
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Stop any currently playing audio or browser speech synthesis immediately (synchronous).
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

  if (typeof window !== 'undefined') {
    try {
      window.FolioApp?.stopSpeak?.();
    } catch {
      // Ignore native bridge errors
    }
    if ('speechSynthesis' in window) {
      try {
        const ss = window.speechSynthesis;
        if (ss.speaking || ss.pending) {
          ss.cancel();
        }
      } catch {
        // Ignore
      }
    }
  }
}

/**
 * Speak a single word with instant latency:
 * - Synchronous stopSpeech()
 * - preferNativeAudio === true (expanded US/UK buttons): audioUrl -> /api/tts -> natural Web Speech
 * - Default (tap on word in reader):
 *   1) Cached /api/tts RAM Blob (0ms)
 *   2) Online local backend /api/tts (Edge TTS, cached in RAM)
 *   3) Autonomous PWA: IMMEDIATELY & SYNCHRONOUSLY calls speechSynthesis.speak() with pre-cached
 *      offline localService voice (15-25ms, zero network latency) unless voiceQuality === 'natural'!
 * Always returns a Promise<boolean> that never rejects.
 */
export function speakWord(word, { audioUrl = null, accent, rate, volume, preferNativeAudio = false } = {}) {
  const clean = String(word || '').replace(/\s+/g, ' ').trim();
  if (!clean) return Promise.resolve(false);

  stopSpeech();
  const token = playbackToken;

  const settings = getSettings() || {};
  const resolvedAccent = (accent || settings.accent || 'us') === 'uk' ? 'uk' : 'us';
  const resolvedRate = clamp(rate ?? settings.speechRate, 0.6, 1.4, 0.95);
  const resolvedVolume = clamp(volume ?? settings.speechVolume, 0, 1, 1.0);
  const backendTtsReady = Boolean(isBackendOnline() && getBackendFeatures()?.tts);
  const preferBackendNatural = (settings.voiceQuality || 'instant') === 'natural' && backendTtsReady;

  // Native Android TTS fast path (synchronous, 0ms offline OS engine unless user picked 'natural' + backend online)
  if (!preferNativeAudio && !preferBackendNatural && isNativeAndroidTtsReady()) {
    if (tryNativeAndroidSpeak(clean, resolvedAccent, resolvedRate, resolvedVolume)) {
      return Promise.resolve({ ok: true, source: 'android-tts' });
    }
  }

  // Branch A: Explicit US/UK button inside expanded card -> prefer native MP3 -> /api/tts -> Android/natural voice
  if (preferNativeAudio) {
    return (async () => {
      try {
        if (audioUrl && !isAccentMismatchUrl(audioUrl, accent) && token === playbackToken) {
          const mp3Rate = clamp(resolvedRate, 0.7, 1.3, 1.0);
          const ok = await playAudioElement(audioUrl, mp3Rate, resolvedVolume, token);
          if (ok || token !== playbackToken) return ok;
        }
        if (backendTtsReady && token === playbackToken) {
          const ok = await fetchBackendTtsAudio(clean, resolvedAccent, resolvedRate, resolvedVolume, token, 5000);
          if (ok || token !== playbackToken) return ok;
        }
        if (token !== playbackToken) return false;
        if (tryNativeAndroidSpeak(clean, resolvedAccent, resolvedRate, resolvedVolume)) {
          return { ok: true, source: 'android-tts' };
        }
        return await speakViaWebSpeechSync(clean, resolvedAccent, resolvedRate, resolvedVolume, token, false);
      } catch {
        return false;
      }
    })();
  }

  // Branch B: Default reader tap -> 0ms RAM Blob -> Backend /api/tts -> SYNCHRONOUS localService Web Speech!
  const cachedBlobUrl = getCachedBlobUrl(ttsCacheKey(clean, resolvedAccent, resolvedRate));
  if (cachedBlobUrl) {
    return playAudioElement(cachedBlobUrl, 1.0, resolvedVolume, token).catch(() => false);
  }

  if (backendTtsReady) {
    return (async () => {
      try {
        const ok = await fetchBackendTtsAudio(clean, resolvedAccent, resolvedRate, resolvedVolume, token, 5000);
        if (ok || token !== playbackToken) return ok;
        if (audioUrl && !isAccentMismatchUrl(audioUrl, accent) && token === playbackToken) {
          const mp3Rate = clamp(resolvedRate, 0.7, 1.3, 1.0);
          const mp3Ok = await playAudioElement(audioUrl, mp3Rate, resolvedVolume, token);
          if (mp3Ok || token !== playbackToken) return mp3Ok;
        }
        if (token !== playbackToken) return false;
        return await speakViaWebSpeechSync(clean, resolvedAccent, resolvedRate, resolvedVolume, token, true);
      } catch {
        return false;
      }
    })();
  }

  // Autonomous PWA / GitHub Pages: ZERO await, instant localService voice by default!
  return speakViaWebSpeechSync(clean, resolvedAccent, resolvedRate, resolvedVolume, token, true).catch(() => false);
}

/**
 * Speak a full sentence or paragraph:
 * 1) Cached RAM /api/tts Blob (0ms)
 * 2) Local neural Edge TTS (/api/tts) when backend online
 * 3) Browser Web Speech API preferring natural voice (falls back to local offline voice if unavailable)
 */
export function speakSentence(text, { accent, rate, volume } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return Promise.resolve(false);

  stopSpeech();
  const token = playbackToken;

  const settings = getSettings() || {};
  const resolvedAccent = (accent || settings.accent || 'us') === 'uk' ? 'uk' : 'us';
  const resolvedRate = clamp(rate ?? settings.speechRate, 0.6, 1.4, 0.95);
  const resolvedVolume = clamp(volume ?? settings.speechVolume, 0, 1, 1.0);
  const clipped = clean.slice(0, 800);
  const backendTtsReady = Boolean(isBackendOnline() && getBackendFeatures()?.tts);
  const preferBackendNatural = (settings.voiceQuality || 'instant') === 'natural' && backendTtsReady;

  if (!preferBackendNatural && isNativeAndroidTtsReady()) {
    if (tryNativeAndroidSpeak(clipped, resolvedAccent, resolvedRate, resolvedVolume)) {
      return Promise.resolve({ ok: true, source: 'android-tts' });
    }
  }

  const cachedBlobUrl = getCachedBlobUrl(ttsCacheKey(clipped, resolvedAccent, resolvedRate));
  if (cachedBlobUrl) {
    return playAudioElement(cachedBlobUrl, 1.0, resolvedVolume, token).catch(() => false);
  }

  if (backendTtsReady) {
    return (async () => {
      try {
        const ok = await fetchBackendTtsAudio(clipped, resolvedAccent, resolvedRate, resolvedVolume, token, 8000);
        if (ok || token !== playbackToken) return ok;
        if (token !== playbackToken) return false;
        if (tryNativeAndroidSpeak(clipped, resolvedAccent, resolvedRate, resolvedVolume)) {
          return { ok: true, source: 'android-tts' };
        }
        return await speakViaWebSpeechSync(clean, resolvedAccent, resolvedRate, resolvedVolume, token, false);
      } catch {
        return false;
      }
    })();
  }

  return speakViaWebSpeechSync(clean, resolvedAccent, resolvedRate, resolvedVolume, token, false).catch(() => false);
}

/**
 * Alias for speakSentence(text, opts).
 */
export function speakText(text, opts = {}) {
  return speakSentence(text, opts);
}

/**
 * Check whether speech playback is supported in this environment.
 */
export function isSpeechSupported() {
  if (typeof window === 'undefined') return false;
  if (isNativeAndroidTtsReady()) return true;
  const hasWebSpeech =
    'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance !== 'undefined';
  const hasBackendTts = Boolean(isBackendOnline() && getBackendFeatures()?.tts && typeof Audio !== 'undefined');
  return hasWebSpeech || hasBackendTts;
}
