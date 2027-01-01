/**
 * Folio configuration, persisted user settings, backend auto-detection,
 * and auto-updating Service Worker registration.
 */

export const APP_VERSION = '1.0.0';
export const BUILD_NUMBER = 0;
export const BUNDLE_HASH = 'dev';

const SETTINGS_STORAGE_KEY = 'folio_settings_v1';
const DEFAULT_LOCAL_SERVER = 'http://127.0.0.1:8765';
const HEALTH_TIMEOUT_MS = 1500;
const VERSION_CHECK_TIMEOUT_MS = 4000;
const VISIBILITY_THROTTLE_MS = 60 * 1000;
const PERIODIC_UPDATE_MS = 15 * 60 * 1000;

export const THEMES = [
  { id: 'paper', name: 'Бумага', isDark: false, themeColor: '#FAF7F0', bg: '#FAF7F0', ink: '#241E18' },
  { id: 'white', name: 'Снег', isDark: false, themeColor: '#FFFFFF', bg: '#FFFFFF', ink: '#1B1D21' },
  { id: 'sepia', name: 'Сепия', isDark: false, themeColor: '#F3EAD8', bg: '#F3EAD8', ink: '#3B2E22' },
  { id: 'sage', name: 'Шалфей', isDark: false, themeColor: '#ECF2EB', bg: '#ECF2EB', ink: '#203025' },
  { id: 'dusk', name: 'Сумерки', isDark: true, themeColor: '#22262E', bg: '#22262E', ink: '#E3DED4' },
  { id: 'night', name: 'Ночь', isDark: true, themeColor: '#111317', bg: '#111317', ink: '#DDD6CA' },
];

export const FONTS = [
  { id: 'serif', name: 'Literata', cssVar: 'var(--font-literata)' },
  { id: 'lora', name: 'Lora', cssVar: 'var(--font-lora)' },
  { id: 'merriweather', name: 'Merriweather', cssVar: 'var(--font-merriweather)' },
  { id: 'garamond', name: 'Garamond', cssVar: 'var(--font-garamond)' },
  { id: 'ptserif', name: 'PT Serif', cssVar: 'var(--font-ptserif)' },
  { id: 'classic', name: 'Georgia', cssVar: 'var(--font-classic)' },
  { id: 'sans', name: 'Inter', cssVar: 'var(--font-ui)' },
];

export const COVER_COLORS = [
  '#7C4D3A',
  '#355452',
  '#4A5568',
  '#6B4E71',
  '#8A6232',
  '#3B5978',
  '#5C6B47',
  '#8B3A3A',
];

export const PAPER_TEXTURES = [
  { id: 'none', name: 'Нет' },
  { id: 'paper', name: 'Бумага' },
  { id: 'parchment', name: 'Пергамент' },
];

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'paper',
  fontFamily: 'serif',
  fontSize: 19,
  lineHeight: 1.75,
  contentWidth: 700,
  textAlign: 'left',
  paperTexture: 'parchment',
  readingMode: 'scroll',
  highlightSavedWords: true,
  autoSpeak: true,
  accent: 'us',
  voiceQuality: 'instant',
  speechRate: 0.95,
  speechVolume: 1.0,
  serverUrl: '',
  aiProvider: 'none',
  aiApiKey: '',
  aiModel: '',
  lexilabAutoSync: true,
  lexilabToken: '',
  lexilabGistId: '',
  lexilabLastSync: '',
  cloudSyncEnabled: true,
  cloudSyncBooks: true,
  cloudLastSync: '',
});

const backendState = {
  online: false,
  apiBase: '',
  version: null,
  features: {
    tts: false,
    parse: false,
    lookup: false,
  },
  checked: false,
  mode: 'standalone',
};

let swRegistered = false;
let applyingUpdate = false;
let manualWebUpdateCheck = null;

/**
 * Whether Folio is running inside the native Kotlin Android APK WebView wrapper.
 */
export function isNativeAndroid() {
  try {
    return (
      typeof window !== 'undefined' &&
      Boolean(
        window.FolioApp &&
          typeof window.FolioApp.isNative === 'function' &&
          window.FolioApp.isNative()
      )
    );
  } catch {
    return false;
  }
}

/**
 * Safely read and parse native Android app/OTA metadata from `window.FolioApp.getAppInfo()`.
 */
export function getNativeAppInfo() {
  if (!isNativeAndroid()) return null;
  try {
    if (typeof window.FolioApp.getAppInfo !== 'function') return null;
    const raw = window.FolioApp.getAppInfo();
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

/**
 * Trigger a manual update check (native OTA/APK check on Android, or web manifest check in browser).
 */
export async function triggerNativeUpdateCheck() {
  if (isNativeAndroid()) {
    try {
      window.FolioApp?.checkUpdate?.();
    } catch {
      // Ignore bridge errors.
    }
    return true;
  }
  if (typeof manualWebUpdateCheck === 'function') {
    await manualWebUpdateCheck();
    return true;
  }
  return false;
}

/**
 * Load persisted user settings merged with defaults.
 */
export function getSettings() {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_SETTINGS };
    }
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * Persist a partial settings update and broadcast `folio:settings-changed`.
 */
export function saveSettings(partial = {}) {
  const current = getSettings();
  const next = {
    ...current,
    ...(partial && typeof partial === 'object' ? partial : {}),
  };

  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private-mode write failures.
  }

  try {
    window.dispatchEvent(
      new CustomEvent('folio:settings-changed', { detail: { ...next } })
    );
  } catch {
    // Non-DOM environments.
  }

  return next;
}

/**
 * Current detected backend base URL (without trailing slash), or '' if offline.
 */
export function getApiBase() {
  return backendState.apiBase;
}

/**
 * Whether the optional Python FastAPI server is currently reachable.
 */
export function isBackendOnline() {
  return Boolean(backendState.online);
}

/**
 * Feature flags reported by `/api/health`.
 */
export function getBackendFeatures() {
  return { ...backendState.features };
}

function normalizeServerBase(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let url = rawUrl.trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    url = `http://${url}`;
  }
  url = url.replace(/\/api\/health\/?$/i, '').replace(/\/+$/, '');
  try {
    const parsed = new URL(url);
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

async function probeHealthEndpoint(baseUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);

  try {
    const response = await fetch(`${baseUrl}/api/health`, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;

    const contentType = response.headers.get('content-type') || '';
    if (contentType && !contentType.includes('json') && !contentType.includes('text/plain')) {
      return null;
    }

    const data = await response.json();
    if (!data || data.ok !== true) return null;

    return {
      apiBase: baseUrl,
      version: typeof data.version === 'string' ? data.version : APP_VERSION,
      features: {
        tts: Boolean(data.features?.tts),
        parse: Boolean(data.features?.parse),
        lookup: Boolean(data.features?.lookup),
        ai: Boolean(data.features?.ai),
      },
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function dispatchBackendStatus() {
  const snapshot = {
    online: backendState.online,
    apiBase: backendState.apiBase,
    version: backendState.version,
    features: { ...backendState.features },
    checked: backendState.checked,
    mode: backendState.mode,
  };

  try {
    window.dispatchEvent(
      new CustomEvent('folio:backend-status', { detail: snapshot })
    );
  } catch {
    // Ignore non-DOM environment.
  }

  return snapshot;
}

/**
 * Probe same-origin `/api/health`, then `settings.serverUrl`, then
 * `http://127.0.0.1:8765/api/health` with a 1500ms timeout per probe.
 * Dispatches `folio:backend-status` and never throws.
 */
export async function detectBackend(overrideServerUrl = '') {
  try {
    const settings = getSettings();

    // In native Android APK without an explicit server URL, stay standalone immediately
    // (skip probing appassets.androidplatform.net and 127.0.0.1:8765).
    if (isNativeAndroid() && !overrideServerUrl && !settings.serverUrl) {
      backendState.online = false;
      backendState.apiBase = '';
      backendState.version = null;
      backendState.features = { tts: false, parse: false, lookup: false, ai: false };
      backendState.checked = true;
      backendState.mode = 'standalone';
      return dispatchBackendStatus();
    }

    const candidates = [];
    const seen = new Set();

    const addCandidate = (raw) => {
      const normalized = normalizeServerBase(raw);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        candidates.push(normalized);
      }
    };

    if (
      typeof window !== 'undefined' &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    ) {
      addCandidate(window.location.origin);
    }

    if (overrideServerUrl) {
      addCandidate(overrideServerUrl);
    }

    if (settings.serverUrl) {
      addCandidate(settings.serverUrl);
    }

    addCandidate(DEFAULT_LOCAL_SERVER);

    for (const candidate of candidates) {
      const hit = await probeHealthEndpoint(candidate);
      if (hit) {
        backendState.online = true;
        backendState.apiBase = hit.apiBase;
        backendState.version = hit.version;
        backendState.features = hit.features;
        backendState.checked = true;
        backendState.mode = 'server';
        return dispatchBackendStatus();
      }
    }

    backendState.online = false;
    backendState.apiBase = '';
    backendState.version = null;
    backendState.features = { tts: false, parse: false, lookup: false };
    backendState.checked = true;
    backendState.mode = 'standalone';
    return dispatchBackendStatus();
  } catch {
    backendState.online = false;
    backendState.apiBase = '';
    backendState.version = null;
    backendState.features = { tts: false, parse: false, lookup: false };
    backendState.checked = true;
    backendState.mode = 'standalone';
    return dispatchBackendStatus();
  }
}

/**
 * Register `./sw.js` with `updateViaCache: 'none'`, listen for updates and
 * `SW_ACTIVATED` messages, and dispatch `folio:update-ready` so the UI shows
 * a clickable reload toast. Gracefully skips on `file://` or unsupported browsers.
 */
export async function registerAppServiceWorker() {
  if (typeof window === 'undefined') {
    return null;
  }

  // Native Android APK: differential OTA is managed natively; never register ./sw.js.
  if (isNativeAndroid()) {
    if (swRegistered) return null;
    swRegistered = true;

    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker
          .getRegistrations?.()
          .then((regs) => {
            regs.forEach((reg) => reg.unregister().catch(() => {}));
          })
          .catch(() => {});
      }
    } catch {
      // Ignore legacy SW cleanup errors.
    }

    const dispatchNativeUpdate = (raw) => {
      if (applyingUpdate || !raw) return;
      let detail = raw;
      if (typeof detail === 'string') {
        const trimmed = detail.trim();
        if (!trimmed) return;
        try {
          detail = JSON.parse(trimmed);
        } catch {
          return;
        }
      }
      if (!detail || typeof detail !== 'object') return;
      window.dispatchEvent(
        new CustomEvent('folio:update-ready', {
          detail: {
            type: detail.type || 'ota',
            version: detail.version || APP_VERSION,
            buildNumber:
              typeof detail.buildNumber === 'number' && Number.isFinite(detail.buildNumber)
                ? detail.buildNumber
                : null,
            url: typeof detail.url === 'string' ? detail.url : '',
            nativeVersion:
              typeof detail.nativeVersion === 'number' && Number.isFinite(detail.nativeVersion)
                ? detail.nativeVersion
                : null,
          },
        })
      );
    };

    window.addEventListener('folio:native-update-ready', (event) => {
      dispatchNativeUpdate(event?.detail);
    });

    // Check pending update immediately on boot to handle startup race.
    try {
      const pending = window.FolioApp?.getPendingUpdate?.();
      if (pending) {
        dispatchNativeUpdate(pending);
      }
    } catch {
      // Ignore bridge errors.
    }

    return null;
  }

  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    window.location.protocol === 'file:'
  ) {
    return null;
  }

  if (swRegistered) {
    try {
      const existing = await navigator.serviceWorker.getRegistration('./');
      if (existing) existing.update().catch(() => {});
      return existing || null;
    } catch {
      return null;
    }
  }

  swRegistered = true;

  const hadInitialController = Boolean(navigator.serviceWorker.controller);
  let initialClaimed = hadInitialController;
  let activeRegistration = null;
  let updateDispatched = false;
  let latestVersion = APP_VERSION;
  let latestBuildNumber = null;
  let lastVisibilityCheckAt = 0;

  const notifyUpdateReady = (version, buildNumber = null) => {
    if (applyingUpdate) return;
    if (version) latestVersion = version;
    if (typeof buildNumber === 'number' && Number.isFinite(buildNumber)) {
      latestBuildNumber = buildNumber;
    }
    if (updateDispatched) return;
    updateDispatched = true;
    window.dispatchEvent(
      new CustomEvent('folio:update-ready', {
        detail: {
          version: latestVersion || APP_VERSION,
          buildNumber: latestBuildNumber,
        },
      })
    );
  };

  const checkVersionManifest = async (registration) => {
    if (applyingUpdate) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (typeof window === 'undefined' || window.location.protocol === 'file:') return;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), VERSION_CHECK_TIMEOUT_MS) : null;

    try {
      const response = await fetch(`./version.json?t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!response.ok) return;

      const contentType = response.headers.get('content-type') || '';
      if (contentType && !contentType.includes('json') && !contentType.includes('text/plain')) {
        return;
      }

      const data = await response.json();
      if (!data || typeof data !== 'object') return;

      const remoteBuild =
        typeof data.buildNumber === 'number' && Number.isFinite(data.buildNumber)
          ? data.buildNumber
          : null;
      const remoteHash = String(data.contentHash || data.bundleHash || '').trim();

      const hasNewerBuild = BUILD_NUMBER > 0 && remoteBuild !== null && remoteBuild > BUILD_NUMBER;
      const hasNewerHash =
        BUNDLE_HASH !== 'dev' && Boolean(remoteHash) && remoteHash !== BUNDLE_HASH;

      if (hasNewerBuild || hasNewerHash) {
        if (registration) {
          registration.update().catch(() => {});
        }
        notifyUpdateReady(data.version || APP_VERSION, remoteBuild);
      }
    } catch {
      // Missing version.json in local dev or temporary offline state — ignore silently.
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const currentSwVersion =
    BUNDLE_HASH && BUNDLE_HASH !== 'dev'
      ? `${APP_VERSION}-${BUNDLE_HASH.slice(0, 10)}`
      : APP_VERSION;

  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'SW_ACTIVATED') return;
    const incomingVersion = data.version || APP_VERSION;
    const isDifferentVersion =
      incomingVersion !== APP_VERSION && incomingVersion !== currentSwVersion;
    if (isDifferentVersion) {
      notifyUpdateReady(incomingVersion);
    }
  });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!initialClaimed) {
      // First-ever SW claiming an uncontrolled page on initial visit — not an update.
      initialClaimed = true;
      return;
    }
    if (applyingUpdate) return;
    // Verify via version.json so a SW catching up to an already-reloaded build never double-toasts.
    checkVersionManifest(activeRegistration);
  });

  try {
    const registration = await navigator.serviceWorker.register('./sw.js', {
      updateViaCache: 'none',
    });
    activeRegistration = registration;
    manualWebUpdateCheck = () => {
      registration.update().catch(() => {});
      return checkVersionManifest(registration);
    };

    const watchWorker = (worker) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          if (registration.waiting) {
            registration.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
          checkVersionManifest(registration);
        }
      });
    };

    if (registration.installing) {
      watchWorker(registration.installing);
    }

    if (registration.waiting && navigator.serviceWorker.controller) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
      checkVersionManifest(registration);
    }

    registration.addEventListener('updatefound', () => {
      watchWorker(registration.installing);
    });

    // 1) Startup version.json check after 2s delay
    setTimeout(() => {
      checkVersionManifest(registration);
    }, 2000);

    // 2) Re-check whenever user returns to the app tab (throttled to 60s)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastVisibilityCheckAt < VISIBILITY_THROTTLE_MS) return;
      lastVisibilityCheckAt = now;
      if (navigator.onLine !== false) {
        registration.update().catch(() => {});
        checkVersionManifest(registration);
      }
    });

    // 3) Periodic 15-minute check while online
    setInterval(() => {
      if (navigator.onLine === false) return;
      registration.update().catch(() => {});
      checkVersionManifest(registration);
    }, PERIODIC_UPDATE_MS);

    return registration;
  } catch {
    swRegistered = false;
    return null;
  }
}

/**
 * Clear cached `folio-shell-*` assets, activate any waiting Service Worker
 * (waiting up to 600ms for `controllerchange`), and reload cleanly onto the new build.
 */
export async function applyAppUpdate(detail = null) {
  applyingUpdate = true;

  if (isNativeAndroid()) {
    try {
      if (detail?.type === 'apk' && detail?.url) {
        window.FolioApp?.openExternalUrl?.(detail.url);
        applyingUpdate = false;
        return;
      }
      window.FolioApp?.applyUpdate?.();
      return;
    } catch {
      applyingUpdate = false;
      return;
    }
  }

  const clearShellCaches = async () => {
    try {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith('folio-shell-'))
            .map((key) => caches.delete(key))
        );
      }
    } catch {
      // Ignore cache clear failures.
    }
  };

  const activateWaitingWorker = async () => {
    try {
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
      const reg =
        (await navigator.serviceWorker.getRegistration()) ||
        (await navigator.serviceWorker.getRegistration('./'));
      if (!reg || !reg.waiting) return;

      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          navigator.serviceWorker.removeEventListener('controllerchange', finish);
          resolve();
        };
        const timer = setTimeout(finish, 600);
        navigator.serviceWorker.addEventListener('controllerchange', finish);
        try {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        } catch {
          finish();
        }
      });
    } catch {
      // Ignore SW activation failures.
    }
  };

  await Promise.all([clearShellCaches(), activateWaitingWorker()]);

  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}
