/**
 * Folio Book Parsers (Hybrid: Backend `/api/parse` with transparent client-side fallback)
 * Supports: `.pdf`, `.epub`, `.fb2`, `.docx`, `.txt`, `.md`
 *
 * `parseBookFile(file, onProgress)` calls `onProgress(percent, message)` as it runs.
 */

import { getApiBase, isBackendOnline, getBackendFeatures } from './config.js';

export const SUPPORTED_EXTENSIONS = ['.pdf', '.epub', '.fb2', '.docx', '.txt', '.md'];

const COVER_PALETTE = [
  '#8B4A32', // Warm terracotta
  '#3D5A58', // Deep pine sage
  '#6B4E71', // Literary plum
  '#7A5C38', // Antique ochre
  '#3F526D', // Slate indigo
  '#5B6B47', // Olive moss
  '#8C4356', // Burgundy rose
  '#4A4E69', // Twilight ink
];

const JSZIP_CDN_URL = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm';
const PDFJS_CDN_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs';
const PDFJS_WORKER_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';

const MAX_COVER_BYTES = 1.5 * 1024 * 1024;
const BACKEND_PARSE_TIMEOUT_MS = 60000;

let jszipLoaderPromise = null;
let pdfjsLoaderPromise = null;

function generateBookId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `book_${crypto.randomUUID()}`;
  }
  return `book_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function pickCoverColor(seedText = '') {
  let hash = 0;
  const str = String(seedText || 'folio');
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return COVER_PALETTE[hash % COVER_PALETTE.length];
}

function getFileExtension(filename = '') {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

function titleFromFilename(filename = '') {
  return String(filename || 'Untitled Book')
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Untitled Book';
}

function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/\u00A0/g, ' ')
    .replace(/\uFEFF/g, '')
    .replace(/ﬁ/g, 'fi')
    .replace(/ﬂ/g, 'fl')
    .replace(/ﬀ/g, 'ff')
    .replace(/ﬃ/g, 'ffi')
    .replace(/ﬄ/g, 'ffl')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function countWords(text) {
  const clean = String(text || '').trim();
  if (!clean) return 0;
  return clean.split(/\s+/).length;
}

function computeBookWordCount(chapters) {
  let total = 0;
  for (const ch of chapters) {
    for (const p of ch.paragraphs || []) {
      total += countWords(p.text);
    }
  }
  return total;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function guessMimeFromPath(path = '') {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

function sanitizeChapters(rawChapters, fallbackTitle = 'Chapter 1') {
  const cleaned = [];
  let chCounter = 0;

  for (const rawCh of rawChapters || []) {
    const paragraphs = [];
    let pCounter = 0;

    for (const rawP of rawCh?.paragraphs || []) {
      const text = normalizeWhitespace(rawP?.text);
      if (!text) continue;
      pCounter += 1;
      const type =
        rawP.type === 'heading' || rawP.type === 'quote' || rawP.type === 'paragraph'
          ? rawP.type
          : 'paragraph';
      paragraphs.push({
        id: rawP.id || `p_${chCounter + 1}_${pCounter}`,
        type,
        text,
      });
    }

    if (paragraphs.length === 0) continue;
    chCounter += 1;
    cleaned.push({
      id: rawCh?.id || `ch_${chCounter}`,
      title: normalizeWhitespace(rawCh?.title) || `Chapter ${chCounter}`,
      paragraphs,
    });
  }

  if (cleaned.length === 0) {
    throw new Error('Не удалось извлечь текст из файла. Возможно, файл пуст или состоит только из изображений.');
  }

  if (cleaned.length === 1 && cleaned[0].title === 'Chapter 1' && fallbackTitle) {
    cleaned[0].title = fallbackTitle;
  }

  return cleaned;
}

/**
 * Split oversized chapters (> maxWords) into balanced reading parts so
 * scrolling, word tokenization, and pagination remain fluid.
 */
function balanceChapters(chapters, targetWords = 2000, maxWords = 3200) {
  const result = [];
  for (const ch of chapters) {
    const total = (ch.paragraphs || []).reduce((acc, p) => acc + countWords(p.text), 0);
    if (total <= maxWords) {
      result.push(ch);
      continue;
    }

    let partIdx = 1;
    let bucket = [];
    let bucketWords = 0;

    for (const p of ch.paragraphs) {
      const w = countWords(p.text);
      if (bucket.length > 0 && bucketWords + w > targetWords && bucketWords >= targetWords * 0.65) {
        result.push({
          title: partIdx === 1 && chapters.length > 1 ? `${ch.title} (Part ${partIdx})` : `Part ${result.length + 1}`,
          paragraphs: bucket,
        });
        partIdx += 1;
        bucket = [];
        bucketWords = 0;
      }
      bucket.push(p);
      bucketWords += w;
    }

    if (bucket.length > 0) {
      result.push({
        title:
          chapters.length > 1
            ? `${ch.title} (Part ${partIdx})`
            : `Part ${result.length + 1}`,
        paragraphs: bucket,
      });
    }
  }
  return result;
}

function normalizeUnifiedBook(raw, fallbackTitle, format) {
  const now = Date.now();
  const title = normalizeWhitespace(raw?.title) || fallbackTitle;
  const author = normalizeWhitespace(raw?.author) || 'Unknown Author';
  const chapters = sanitizeChapters(raw?.chapters, title);
  const wordCount =
    typeof raw?.wordCount === 'number' && raw.wordCount > 0
      ? raw.wordCount
      : computeBookWordCount(chapters);

  return {
    id: raw?.id || generateBookId(),
    title,
    author,
    format: String(raw?.format || format || 'txt').replace(/^\./, '').toLowerCase(),
    coverColor: raw?.coverColor || pickCoverColor(title),
    coverImage: raw?.coverImage || null,
    createdAt: raw?.createdAt || now,
    lastReadAt: raw?.lastReadAt || now,
    wordCount,
    isDemo: false,
    chapters,
    progress: {
      chapterIndex: 0,
      paragraphIndex: 0,
      pageIndex: 0,
      scrollRatio: 0,
      percent: 0,
      ...(raw?.progress || {}),
    },
    bookmarks: Array.isArray(raw?.bookmarks) ? raw.bookmarks : [],
  };
}

/* =========================================================================
 * Lazy CDN Loaders (JSZip & PDF.js)
 * ========================================================================= */

async function loadJSZip() {
  if (!jszipLoaderPromise) {
    jszipLoaderPromise = import(JSZIP_CDN_URL)
      .then((mod) => mod.default || mod.JSZip || mod)
      .catch((err) => {
        jszipLoaderPromise = null;
        throw new Error(`Не удалось загрузить библиотеку JSZip (требуется интернет или локальный сервер): ${err.message}`);
      });
  }
  return jszipLoaderPromise;
}

async function loadPDFJS() {
  if (!pdfjsLoaderPromise) {
    pdfjsLoaderPromise = import(PDFJS_CDN_URL)
      .then((mod) => {
        const pdfjsLib = mod.default || mod;
        if (pdfjsLib.GlobalWorkerOptions) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        }
        return pdfjsLib;
      })
      .catch((err) => {
        pdfjsLoaderPromise = null;
        throw new Error(`Не удалось загрузить PDF.js (требуется интернет или локальный сервер): ${err.message}`);
      });
  }
  return pdfjsLoaderPromise;
}

/* =========================================================================
 * Backend Upload Parser (with transparent fallback)
 * ========================================================================= */

async function tryParseViaBackend(file, ext, onProgress) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BACKEND_PARSE_TIMEOUT_MS);

  try {
    onProgress(15, 'Отправка книги на локальный сервер...');
    const formData = new FormData();
    formData.append('file', file, file.name);

    const response = await fetch(`${getApiBase()}/api/parse`, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });

    if (!response.ok) {
      return null;
    }

    onProgress(80, 'Обработка ответа сервера...');
    const data = await response.json();
    if (!data || !Array.isArray(data.chapters) || data.chapters.length === 0) {
      return null;
    }

    const fallbackTitle = titleFromFilename(file.name);
    const normalized = normalizeUnifiedBook(data, fallbackTitle, ext.slice(1));
    onProgress(100, 'Книга готова к чтению');
    return normalized;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* =========================================================================
 * 1. FB2 Parser (Browser-native XML DOMParser)
 * ========================================================================= */

function decodeXmlBuffer(buffer) {
  const headBytes = new Uint8Array(buffer.slice(0, 512));
  let asciiHead = '';
  for (let i = 0; i < headBytes.length; i += 1) {
    asciiHead += String.fromCharCode(headBytes[i]);
  }

  let encoding = 'utf-8';
  const match = asciiHead.match(/encoding\s*=\s*["']([^"']+)["']/i);
  if (match && match[1]) {
    encoding = match[1].trim().toLowerCase();
  }

  try {
    return new TextDecoder(encoding).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

function getDirectChildrenByLocalName(el, localName) {
  const matches = [];
  if (!el || !el.childNodes) return matches;
  for (const child of el.childNodes) {
    if (child.nodeType === 1 && child.localName === localName) {
      matches.push(child);
    }
  }
  return matches;
}

function getFirstDescendantText(el, localName) {
  if (!el) return '';
  const nodes = el.getElementsByTagName('*');
  for (const node of nodes) {
    if (node.localName === localName) {
      return normalizeWhitespace(node.textContent);
    }
  }
  return '';
}

function extractFb2SectionBlocks(sectionEl, paragraphsOut) {
  let headingText = '';

  for (const child of sectionEl.childNodes) {
    if (child.nodeType !== 1) continue;
    const tag = child.localName;

    if (tag === 'title') {
      const lines = [];
      for (const p of child.childNodes) {
        if (p.nodeType === 1) {
          const t = normalizeWhitespace(p.textContent);
          if (t) lines.push(t);
        }
      }
      const titleStr = normalizeWhitespace(lines.join(' — ') || child.textContent);
      if (titleStr) {
        if (!headingText) {
          headingText = titleStr;
        } else {
          paragraphsOut.push({ type: 'heading', text: titleStr });
        }
      }
    } else if (tag === 'subtitle') {
      const text = normalizeWhitespace(child.textContent);
      if (text) paragraphsOut.push({ type: 'heading', text });
    } else if (tag === 'p') {
      const text = normalizeWhitespace(child.textContent);
      if (text) paragraphsOut.push({ type: 'paragraph', text });
    } else if (tag === 'epigraph' || tag === 'cite') {
      const innerP = getDirectChildrenByLocalName(child, 'p');
      if (innerP.length > 0) {
        for (const p of innerP) {
          const t = normalizeWhitespace(p.textContent);
          if (t) paragraphsOut.push({ type: 'quote', text: t });
        }
      } else {
        const t = normalizeWhitespace(child.textContent);
        if (t) paragraphsOut.push({ type: 'quote', text: t });
      }
    } else if (tag === 'poem') {
      const verses = [];
      const all = child.getElementsByTagName('*');
      for (const node of all) {
        if (node.localName === 'v') {
          const vt = normalizeWhitespace(node.textContent);
          if (vt) verses.push(vt);
        }
      }
      if (verses.length > 0) {
        paragraphsOut.push({ type: 'quote', text: verses.join(' / ') });
      }
    } else if (tag === 'section') {
      const subParas = [];
      const subTitle = extractFb2SectionBlocks(child, subParas);
      if (subTitle) {
        paragraphsOut.push({ type: 'heading', text: subTitle });
      }
      paragraphsOut.push(...subParas);
    }
  }

  return headingText;
}

async function parseFB2(file, onProgress) {
  onProgress(20, 'Чтение FB2...');
  const buffer = await file.arrayBuffer();
  const xmlText = decodeXmlBuffer(buffer);

  const parser = new DOMParser();
  let doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    doc = parser.parseFromString(xmlText, 'text/html');
  }

  onProgress(45, 'Извлечение метаданных и обложки...');

  let title = '';
  let author = '';
  let coverImage = null;

  const allElems = doc.getElementsByTagName('*');
  let titleInfo = null;
  const binaries = new Map();
  const bodies = [];

  for (const el of allElems) {
    const tag = el.localName;
    if (tag === 'title-info' && !titleInfo) {
      titleInfo = el;
    } else if (tag === 'binary') {
      const id = el.getAttribute('id');
      if (id) {
        binaries.set(id, {
          contentType: el.getAttribute('content-type') || 'image/jpeg',
          data: (el.textContent || '').replace(/\s+/g, ''),
        });
      }
    } else if (tag === 'body') {
      bodies.push(el);
    }
  }

  if (titleInfo) {
    title = getFirstDescendantText(titleInfo, 'book-title');
    const authorEls = getDirectChildrenByLocalName(titleInfo, 'author');
    const authorNames = [];
    for (const a of authorEls) {
      const parts = [
        getFirstDescendantText(a, 'first-name'),
        getFirstDescendantText(a, 'middle-name'),
        getFirstDescendantText(a, 'last-name'),
      ].filter(Boolean);
      const name = parts.join(' ') || getFirstDescendantText(a, 'nickname');
      if (name) authorNames.push(name);
    }
    author = authorNames.join(', ');

    const coverPages = getDirectChildrenByLocalName(titleInfo, 'coverpage');
    if (coverPages.length > 0) {
      const imgs = coverPages[0].getElementsByTagName('*');
      for (const img of imgs) {
        if (img.localName === 'image') {
          const href =
            img.getAttribute('l:href') ||
            img.getAttribute('xlink:href') ||
            img.getAttribute('href') ||
            img.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
            '';
          const binId = href.replace(/^#/, '');
          const bin = binaries.get(binId);
          if (bin && bin.data && bin.data.length * 0.75 <= MAX_COVER_BYTES) {
            coverImage = `data:${bin.contentType};base64,${bin.data}`;
          }
          break;
        }
      }
    }
  }

  onProgress(70, 'Разбор глав FB2...');

  const mainBody =
    bodies.find((b) => (b.getAttribute('name') || '').toLowerCase() !== 'notes') || bodies[0];

  const chapters = [];
  if (mainBody) {
    const topSections = getDirectChildrenByLocalName(mainBody, 'section');

    // If the entire book is wrapped in a single outer <section> containing sub-sections, unwrap one level.
    let targetSections = topSections;
    if (topSections.length === 1) {
      const nested = getDirectChildrenByLocalName(topSections[0], 'section');
      if (nested.length >= 2) {
        const introParas = [];
        for (const child of topSections[0].childNodes) {
          if (child.nodeType === 1 && child.localName === 'p') {
            const t = normalizeWhitespace(child.textContent);
            if (t) introParas.push({ type: 'paragraph', text: t });
          }
        }
        if (introParas.length > 0) {
          chapters.push({ title: 'Introduction', paragraphs: introParas });
        }
        targetSections = nested;
      }
    }

    for (let i = 0; i < targetSections.length; i += 1) {
      const paras = [];
      const secTitle = extractFb2SectionBlocks(targetSections[i], paras);
      if (paras.length > 0) {
        chapters.push({
          title: secTitle || `Chapter ${chapters.length + 1}`,
          paragraphs: paras,
        });
      }
    }

    if (chapters.length === 0) {
      const fallbackParas = [];
      extractFb2SectionBlocks(mainBody, fallbackParas);
      if (fallbackParas.length > 0) {
        chapters.push({ title: title || 'Chapter 1', paragraphs: fallbackParas });
      }
    }
  }

  onProgress(95, 'Финализация книги...');
  return {
    title,
    author,
    coverImage,
    chapters: balanceChapters(chapters),
  };
}

/* =========================================================================
 * 2. EPUB Parser (Lazy JSZip + OPF/Spine/XHTML Reflow)
 * ========================================================================= */

function resolveZipPath(baseDir, relativeHref) {
  const cleanHref = decodeURIComponent(String(relativeHref || '').split('#')[0]);
  if (!baseDir) return cleanHref.replace(/^\/+/, '');
  const parts = `${baseDir}/${cleanHref}`.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function getZipEntry(zip, path) {
  if (!path) return null;
  const direct = zip.file(path);
  if (direct) return direct;
  const lower = path.toLowerCase();
  const match = Object.keys(zip.files).find((k) => k.toLowerCase() === lower);
  return match ? zip.file(match) : null;
}

function extractHtmlBlocks(htmlString) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlString, 'text/html');

  const removeTags = doc.querySelectorAll('script, style, svg, nav, noscript, iframe');
  removeTags.forEach((node) => node.remove());

  const pageTitle = normalizeWhitespace(doc.querySelector('title')?.textContent || '');
  const body = doc.body;
  if (!body) return { title: pageTitle, paragraphs: [] };

  const paragraphs = [];
  let firstHeading = '';

  const BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, blockquote, li, pre';
  const blocks = body.querySelectorAll(BLOCK_SELECTOR);

  if (blocks.length > 0) {
    for (const el of blocks) {
      // Skip nested block elements (e.g. <p> inside <blockquote> handled once)
      if (el.closest('blockquote') && el.tagName !== 'BLOCKQUOTE') {
        const t = normalizeWhitespace(el.textContent);
        if (t) paragraphs.push({ type: 'quote', text: t });
        continue;
      }
      if (el.tagName === 'BLOCKQUOTE' && el.querySelector('p')) {
        continue;
      }
      if (el.tagName === 'LI' && el.querySelector('p')) {
        continue;
      }

      const text = normalizeWhitespace(el.textContent);
      if (!text) continue;

      if (/^H[1-6]$/.test(el.tagName)) {
        if (!firstHeading) {
          firstHeading = text;
        } else {
          paragraphs.push({ type: 'heading', text });
        }
      } else if (el.tagName === 'BLOCKQUOTE') {
        paragraphs.push({ type: 'quote', text });
      } else {
        paragraphs.push({ type: 'paragraph', text });
      }
    }
  } else {
    // Fallback for flat div/br-based EPUBs
    const rawLines = (body.innerText || body.textContent || '')
      .split(/\n{2,}/)
      .map(normalizeWhitespace)
      .filter(Boolean);
    for (const line of rawLines) {
      paragraphs.push({ type: 'paragraph', text: line });
    }
  }

  return {
    title: firstHeading || pageTitle,
    paragraphs,
  };
}

async function parseEPUB(file, onProgress) {
  onProgress(15, 'Загрузка модуля EPUB...');
  const JSZip = await loadJSZip();

  onProgress(30, 'Распаковка архива EPUB...');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const domParser = new DOMParser();

  const containerEntry = getZipEntry(zip, 'META-INF/container.xml');
  if (!containerEntry) {
    throw new Error('Некорректный EPUB: отсутствует META-INF/container.xml');
  }

  const containerXml = domParser.parseFromString(
    await containerEntry.async('string'),
    'application/xml'
  );
  let opfPath = '';
  for (const el of containerXml.getElementsByTagName('*')) {
    if (el.localName === 'rootfile') {
      opfPath = el.getAttribute('full-path') || '';
      if (opfPath) break;
    }
  }
  if (!opfPath) {
    throw new Error('Некорректный EPUB: не найден OPF-манифест');
  }

  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const opfEntry = getZipEntry(zip, opfPath);
  if (!opfEntry) {
    throw new Error('Некорректный EPUB: не найден OPF-файл');
  }

  const opfDoc = domParser.parseFromString(await opfEntry.async('string'), 'application/xml');

  let title = '';
  let author = '';
  let coverMetaId = '';
  const manifest = new Map();
  const spineIds = [];

  for (const el of opfDoc.getElementsByTagName('*')) {
    const tag = el.localName;
    if (tag === 'title' && !title) {
      title = normalizeWhitespace(el.textContent);
    } else if (tag === 'creator' && !author) {
      author = normalizeWhitespace(el.textContent);
    } else if (tag === 'meta' && el.getAttribute('name') === 'cover') {
      coverMetaId = el.getAttribute('content') || '';
    } else if (tag === 'item') {
      const id = el.getAttribute('id');
      if (id) {
        manifest.set(id, {
          href: el.getAttribute('href') || '',
          mediaType: el.getAttribute('media-type') || '',
          properties: el.getAttribute('properties') || '',
        });
      }
    } else if (tag === 'itemref') {
      const idref = el.getAttribute('idref');
      const linear = el.getAttribute('linear');
      if (idref && linear !== 'no') {
        spineIds.push(idref);
      }
    }
  }

  // Try extracting cover image
  let coverImage = null;
  let coverItem = coverMetaId ? manifest.get(coverMetaId) : null;
  if (!coverItem) {
    for (const item of manifest.values()) {
      if (item.properties.includes('cover-image')) {
        coverItem = item;
        break;
      }
    }
  }
  if (coverItem && coverItem.href) {
    const coverEntry = getZipEntry(zip, resolveZipPath(opfDir, coverItem.href));
    if (coverEntry) {
      const buf = await coverEntry.async('arraybuffer');
      if (buf.byteLength > 0 && buf.byteLength <= MAX_COVER_BYTES) {
        const mime = coverItem.mediaType || guessMimeFromPath(coverItem.href);
        coverImage = `data:${mime};base64,${arrayBufferToBase64(buf)}`;
      }
    }
  }

  // Optional TOC labels from NCX / Nav
  const tocTitleByPath = new Map();
  for (const item of manifest.values()) {
    if (item.mediaType === 'application/x-dtbncx+xml' || item.href.toLowerCase().endsWith('.ncx')) {
      const ncxEntry = getZipEntry(zip, resolveZipPath(opfDir, item.href));
      if (ncxEntry) {
        try {
          const ncxDoc = domParser.parseFromString(await ncxEntry.async('string'), 'application/xml');
          const ncxDir = resolveZipPath(opfDir, item.href);
          const base = ncxDir.includes('/') ? ncxDir.slice(0, ncxDir.lastIndexOf('/')) : '';
          for (const np of ncxDoc.getElementsByTagName('*')) {
            if (np.localName === 'navPoint') {
              const label = getFirstDescendantText(np, 'text');
              let src = '';
              for (const c of np.getElementsByTagName('*')) {
                if (c.localName === 'content') {
                  src = c.getAttribute('src') || '';
                  break;
                }
              }
              if (label && src) {
                const resolved = resolveZipPath(base, src);
                if (!tocTitleByPath.has(resolved)) {
                  tocTitleByPath.set(resolved, label);
                }
              }
            }
          }
        } catch {
          // Ignore malformed NCX.
        }
      }
      break;
    }
  }

  const chapters = [];
  const totalSpine = Math.max(1, spineIds.length);

  for (let i = 0; i < spineIds.length; i += 1) {
    const item = manifest.get(spineIds[i]);
    if (!item || !item.href) continue;

    const fullPath = resolveZipPath(opfDir, item.href);
    const entry = getZipEntry(zip, fullPath);
    if (!entry) continue;

    const pct = 40 + Math.round(((i + 1) / totalSpine) * 50);
    onProgress(pct, `Чтение главы ${i + 1} из ${totalSpine}...`);

    const html = await entry.async('string');
    const extracted = extractHtmlBlocks(html);
    if (extracted.paragraphs.length === 0) continue;

    const chTitle =
      tocTitleByPath.get(fullPath) ||
      extracted.title ||
      `Chapter ${chapters.length + 1}`;

    chapters.push({
      title: chTitle,
      paragraphs: extracted.paragraphs,
    });
  }

  onProgress(95, 'Финализация EPUB...');
  return {
    title,
    author,
    coverImage,
    chapters: balanceChapters(chapters),
  };
}

/* =========================================================================
 * 3. DOCX Parser (Lazy JSZip + word/document.xml)
 * ========================================================================= */

async function parseDOCX(file, onProgress) {
  onProgress(15, 'Загрузка модуля DOCX...');
  const JSZip = await loadJSZip();

  onProgress(35, 'Чтение документа Word...');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const docEntry = getZipEntry(zip, 'word/document.xml');
  if (!docEntry) {
    throw new Error('Некорректный DOCX: отсутствует word/document.xml');
  }

  const domParser = new DOMParser();

  // Optional core metadata
  let title = '';
  let author = '';
  const coreEntry = getZipEntry(zip, 'docProps/core.xml');
  if (coreEntry) {
    try {
      const coreDoc = domParser.parseFromString(await coreEntry.async('string'), 'application/xml');
      title = getFirstDescendantText(coreDoc, 'title');
      author = getFirstDescendantText(coreDoc, 'creator');
    } catch {
      // Ignore missing/malformed metadata.
    }
  }

  onProgress(60, 'Извлечение глав и абзацев...');
  const docXml = domParser.parseFromString(await docEntry.async('string'), 'application/xml');

  const chapters = [];
  let currentChapter = { title: title || 'Chapter 1', paragraphs: [] };

  const allNodes = docXml.getElementsByTagName('*');
  for (const node of allNodes) {
    if (node.localName !== 'p') continue;

    // Detect paragraph style (Heading1, Heading2, Title, Quote...)
    let styleVal = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 1 && child.localName === 'pPr') {
        for (const pr of child.childNodes) {
          if (pr.nodeType === 1 && pr.localName === 'pStyle') {
            styleVal = pr.getAttribute('w:val') || pr.getAttribute('val') || '';
            break;
          }
        }
        break;
      }
    }

    // Collect run text
    let rawText = '';
    const descendants = node.getElementsByTagName('*');
    for (const d of descendants) {
      if (d.localName === 't') {
        rawText += d.textContent || '';
      } else if (d.localName === 'tab') {
        rawText += ' ';
      } else if (d.localName === 'br' || d.localName === 'cr') {
        rawText += '\n';
      }
    }

    const text = normalizeWhitespace(rawText);
    if (!text) continue;

    const lowerStyle = styleVal.toLowerCase();
    const isMajorHeading =
      /^heading\s*[12]$/.test(lowerStyle) ||
      /^заголовок\s*[12]$/.test(lowerStyle) ||
      isChapterHeadingLine(text);
    const isSubHeading =
      /^heading\s*[3-6]$/.test(lowerStyle) ||
      lowerStyle === 'subtitle' ||
      lowerStyle === 'title';
    const isQuote = lowerStyle.includes('quote');

    if (lowerStyle === 'title' && !title && chapters.length === 0 && currentChapter.paragraphs.length === 0) {
      title = text;
      currentChapter.title = text;
      continue;
    }

    if (isMajorHeading) {
      if (currentChapter.paragraphs.length > 0) {
        chapters.push(currentChapter);
      }
      currentChapter = { title: text, paragraphs: [] };
    } else if (isSubHeading) {
      currentChapter.paragraphs.push({ type: 'heading', text });
    } else if (isQuote) {
      currentChapter.paragraphs.push({ type: 'quote', text });
    } else {
      currentChapter.paragraphs.push({ type: 'paragraph', text });
    }
  }

  if (currentChapter.paragraphs.length > 0) {
    chapters.push(currentChapter);
  }

  onProgress(95, 'Финализация DOCX...');
  return {
    title,
    author,
    coverImage: null,
    chapters: balanceChapters(chapters),
  };
}

/* =========================================================================
 * 4. PDF Smart Reflow Parser (Lazy PDF.js)
 * ========================================================================= */

const CHAPTER_HEADING_RE =
  /^(?:(?:chapter|chap\.|part|book|section|act|scene|глава|часть)\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b.*|prologue|epilogue|preface|introduction|afterword|пролог|эпилог)$/i;

const STANDALONE_PAGE_NUM_RE =
  /^(?:page\s*)?[-–—·•]?\s*(?:\d{1,4}|[ivxlcdm]{1,6})\s*[-–—·•]?$/i;

function isChapterHeadingLine(text) {
  const clean = normalizeWhitespace(text);
  if (!clean || clean.length > 90) return false;
  return CHAPTER_HEADING_RE.test(clean);
}

function normalizeMarginSignature(text) {
  return normalizeWhitespace(text)
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeMedian(values, fallback = 0) {
  if (!values || values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function joinLinesSmart(prevText, nextText) {
  const prev = prevText.trimEnd();
  const next = nextText.trimStart();
  if (!prev) return next;
  if (!next) return prev;

  // Join hyphenated word breaks across lines (e.g. "won-" + "derful" -> "wonderful")
  if (/[A-Za-zА-Яа-яЁё]-$/.test(prev) && /^[a-zа-яё]/.test(next)) {
    return prev.slice(0, -1) + next;
  }
  return `${prev} ${next}`;
}

async function resolvePdfOutlinePages(pdfDoc) {
  const pageTitleMap = new Map();
  try {
    const outline = await pdfDoc.getOutline();
    if (!Array.isArray(outline) || outline.length === 0) return pageTitleMap;

    for (const item of outline) {
      const title = normalizeWhitespace(item?.title);
      if (!title || !item?.dest) continue;
      let dest = item.dest;
      if (typeof dest === 'string') {
        dest = await pdfDoc.getDestination(dest);
      }
      if (Array.isArray(dest) && dest[0]) {
        try {
          const pageIndex = await pdfDoc.getPageIndex(dest[0]);
          const pageNum = pageIndex + 1;
          if (!pageTitleMap.has(pageNum)) {
            pageTitleMap.set(pageNum, title);
          }
        } catch {
          // Ignore unresolvable outline entry.
        }
      }
    }
  } catch {
    // Outline optional.
  }
  return pageTitleMap;
}

async function parsePDF(file, onProgress) {
  onProgress(10, 'Загрузка PDF-движка...');
  const pdfjsLib = await loadPDFJS();

  onProgress(20, 'Открытие PDF-документа...');
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data, useSystemFonts: true });
  const pdfDoc = await loadingTask.promise;

  let title = '';
  let author = '';
  try {
    const meta = await pdfDoc.getMetadata();
    title = normalizeWhitespace(meta?.info?.Title || '');
    author = normalizeWhitespace(meta?.info?.Author || '');
  } catch {
    // Metadata optional.
  }

  const outlineByPage = await resolvePdfOutlinePages(pdfDoc);
  const numPages = pdfDoc.numPages;
  const pageLineGroups = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum += 1) {
    const pct = 22 + Math.round((pageNum / Math.max(1, numPages)) * 55);
    if (pageNum === 1 || pageNum === numPages || pageNum % 3 === 0) {
      onProgress(pct, `Извлечение текста: стр. ${pageNum} из ${numPages}...`);
    }

    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const textContent = await page.getTextContent();

    const items = [];
    for (const item of textContent.items || []) {
      if (!item || typeof item.str !== 'string') continue;
      const str = item.str;
      if (!str.trim() && !item.hasEOL) continue;

      const tx = item.transform || [12, 0, 0, 12, 0, 0];
      const fontSize = Math.hypot(tx[0], tx[1]) || Math.abs(tx[3]) || 12;
      const x = tx[4] || 0;
      const y = tx[5] || 0;
      const width = item.width || 0;
      items.push({ str, x, y, width, fontSize });
    }

    // Group items into visual horizontal lines by Y coordinate
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const item of items) {
      const tol = Math.max(2.5, item.fontSize * 0.45);
      let target = null;
      for (let k = lines.length - 1; k >= Math.max(0, lines.length - 4); k -= 1) {
        if (Math.abs(lines[k].y - item.y) <= tol) {
          target = lines[k];
          break;
        }
      }
      if (!target) {
        target = { y: item.y, items: [] };
        lines.push(target);
      }
      target.items.push(item);
    }

    const builtLines = [];
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      let text = '';
      let prevEnd = null;
      let fontSum = 0;
      let charCount = 0;

      for (const it of line.items) {
        const s = it.str;
        if (prevEnd !== null) {
          const gap = it.x - prevEnd;
          if (gap > it.fontSize * 0.2 && !text.endsWith(' ') && !s.startsWith(' ')) {
            text += ' ';
          }
        }
        text += s;
        prevEnd = it.x + it.width;
        const len = s.trim().length;
        if (len > 0) {
          fontSum += it.fontSize * len;
          charCount += len;
        }
      }

      const cleanText = normalizeWhitespace(text);
      if (!cleanText) continue;

      const minX = line.items[0].x;
      const maxX = Math.max(...line.items.map((it) => it.x + it.width));
      builtLines.push({
        text: cleanText,
        x: minX,
        right: maxX,
        width: Math.max(0, maxX - minX),
        y: line.y,
        fontSize: charCount > 0 ? fontSum / charCount : 12,
        pageNum,
        pageHeight: viewport.height || 800,
      });
    }

    builtLines.sort((a, b) => b.y - a.y);
    pageLineGroups.push({ pageNum, lines: builtLines });
  }

  onProgress(82, 'Умная вёрстка и очистка колонтитулов...');

  // Detect repeating headers & footers across pages
  const topCounts = new Map();
  const bottomCounts = new Map();

  for (const pg of pageLineGroups) {
    if (pg.lines.length === 0) continue;
    const first = pg.lines[0];
    const last = pg.lines[pg.lines.length - 1];

    if (first.y > first.pageHeight * 0.86) {
      const sig = normalizeMarginSignature(first.text);
      if (sig) topCounts.set(sig, (topCounts.get(sig) || 0) + 1);
    }
    if (last.y < last.pageHeight * 0.14) {
      const sig = normalizeMarginSignature(last.text);
      if (sig) bottomCounts.set(sig, (bottomCounts.get(sig) || 0) + 1);
    }
  }

  const repeatThreshold = Math.max(3, Math.floor(numPages * 0.25));
  const filteredLines = [];

  for (const pg of pageLineGroups) {
    for (let i = 0; i < pg.lines.length; i += 1) {
      const ln = pg.lines[i];
      const isTopBand = i <= 1 && ln.y > ln.pageHeight * 0.88;
      const isBottomBand = i >= pg.lines.length - 2 && ln.y < ln.pageHeight * 0.12;
      const sig = normalizeMarginSignature(ln.text);

      if ((isTopBand || isBottomBand) && STANDALONE_PAGE_NUM_RE.test(ln.text)) {
        continue;
      }
      if (isTopBand && (topCounts.get(sig) || 0) >= repeatThreshold) {
        continue;
      }
      if (isBottomBand && (bottomCounts.get(sig) || 0) >= repeatThreshold) {
        continue;
      }

      filteredLines.push(ln);
    }
  }

  // Estimate body typography metrics
  const fontSizes = [];
  const lineGaps = [];
  const leftMargins = [];
  const lineWidths = [];

  for (let i = 0; i < filteredLines.length; i += 1) {
    const ln = filteredLines[i];
    if (ln.text.length >= 20) {
      fontSizes.push(ln.fontSize);
      leftMargins.push(ln.x);
      lineWidths.push(ln.width);
    }
    if (i > 0 && filteredLines[i - 1].pageNum === ln.pageNum) {
      const gap = filteredLines[i - 1].y - ln.y;
      if (gap > 2 && gap < 60) {
        lineGaps.push(gap);
      }
    }
  }

  const medianFont = computeMedian(fontSizes, 11.5);
  const medianGap = computeMedian(lineGaps, medianFont * 1.35);
  const medianLeft = computeMedian(leftMargins, 50);
  const typicalWidth = computeMedian(lineWidths, 400);

  // Reconstruct paragraphs & split chapters
  const chapters = [];
  let currentChapter = { title: outlineByPage.get(1) || title || 'Part 1', paragraphs: [] };
  let bufferText = '';
  let prevLine = null;
  let lastOutlinePage = 1;

  const flushParagraph = () => {
    const clean = normalizeWhitespace(bufferText);
    if (clean) {
      currentChapter.paragraphs.push({ type: 'paragraph', text: clean });
    }
    bufferText = '';
  };

  for (const ln of filteredLines) {
    // Respect PDF outline chapter boundaries when entering a new outline page
    if (
      ln.pageNum !== lastOutlinePage &&
      outlineByPage.has(ln.pageNum)
    ) {
      flushParagraph();
      if (currentChapter.paragraphs.length > 0) {
        chapters.push(currentChapter);
      }
      currentChapter = { title: outlineByPage.get(ln.pageNum), paragraphs: [] };
      lastOutlinePage = ln.pageNum;
      prevLine = null;
    }

    const isLargeHeading =
      ln.fontSize >= medianFont * 1.24 &&
      ln.text.length <= 95 &&
      !/[.?!]$/.test(ln.text);
    const isPatternHeading = isChapterHeadingLine(ln.text);

    if (isPatternHeading || (isLargeHeading && currentChapter.paragraphs.length >= 2)) {
      flushParagraph();
      if (isPatternHeading || ln.fontSize >= medianFont * 1.38) {
        if (currentChapter.paragraphs.length > 0) {
          chapters.push(currentChapter);
        }
        currentChapter = { title: ln.text, paragraphs: [] };
      } else {
        currentChapter.paragraphs.push({ type: 'heading', text: ln.text });
      }
      prevLine = null;
      continue;
    }

    if (!prevLine) {
      bufferText = ln.text;
      prevLine = ln;
      continue;
    }

    const samePage = prevLine.pageNum === ln.pageNum;
    const verticalGap = samePage ? prevLine.y - ln.y : 0;
    const prevEndedSentence = /[.!?…"”»)\]]$/.test(prevLine.text);
    const isIndented = ln.x > medianLeft + medianFont * 0.9;
    const prevWasShort = prevLine.width > 0 && prevLine.width < typicalWidth * 0.78;

    const startsNewParagraph =
      (samePage && verticalGap > medianGap * 1.48) ||
      (prevEndedSentence && (isIndented || prevWasShort)) ||
      (!samePage && prevEndedSentence && isIndented);

    if (startsNewParagraph) {
      flushParagraph();
      bufferText = ln.text;
    } else {
      bufferText = joinLinesSmart(bufferText, ln.text);
    }

    prevLine = ln;
  }

  flushParagraph();
  if (currentChapter.paragraphs.length > 0) {
    chapters.push(currentChapter);
  }

  onProgress(95, 'Финализация глав PDF...');
  return {
    title,
    author,
    coverImage: null,
    chapters: balanceChapters(chapters, 2200, 3400),
  };
}

/* =========================================================================
 * 5. TXT / Markdown Parser
 * ========================================================================= */

function decodeTextBuffer(buffer) {
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  const replacementCount = (utf8.match(/\uFFFD/g) || []).length;
  if (replacementCount > 4) {
    try {
      return new TextDecoder('windows-1251').decode(buffer);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

function stripMarkdownInline(text) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1');
}

async function parseTextOrMarkdown(file, isMarkdown, onProgress) {
  onProgress(25, isMarkdown ? 'Чтение Markdown...' : 'Чтение текстового файла...');
  const raw = decodeTextBuffer(await file.arrayBuffer())
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  onProgress(55, 'Разбиение на главы и абзацы...');

  const rawBlocks = raw.split(/\n{2,}/);
  const chapters = [];
  let currentChapter = { title: 'Part 1', paragraphs: [] };
  let detectedTitle = '';

  for (const rawBlock of rawBlocks) {
    const trimmed = rawBlock.trim();
    if (!trimmed) continue;

    // Markdown ATX heading (# / ## / ###)
    const mdHeading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (mdHeading) {
      const level = mdHeading[1].length;
      const headingText = normalizeWhitespace(stripMarkdownInline(mdHeading[2]));
      if (!headingText) continue;

      if (level === 1 && !detectedTitle && chapters.length === 0 && currentChapter.paragraphs.length === 0) {
        detectedTitle = headingText;
        currentChapter.title = headingText;
      } else if (level <= 2) {
        if (currentChapter.paragraphs.length > 0) {
          chapters.push(currentChapter);
        }
        currentChapter = { title: headingText, paragraphs: [] };
      } else {
        currentChapter.paragraphs.push({ type: 'heading', text: headingText });
      }
      continue;
    }

    // Horizontal rule divider
    if (/^[-*_]{3,}$/.test(trimmed)) {
      continue;
    }

    // Blockquote in Markdown
    if (isMarkdown && trimmed.startsWith('>')) {
      const quoteText = normalizeWhitespace(
        stripMarkdownInline(
          trimmed
            .split('\n')
            .map((l) => l.replace(/^>\s?/, ''))
            .join(' ')
        )
      );
      if (quoteText) {
        currentChapter.paragraphs.push({ type: 'quote', text: quoteText });
      }
      continue;
    }

    // Join soft line-wrapped Gutenberg-style lines cleanly
    const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 1 && isChapterHeadingLine(lines[0])) {
      if (currentChapter.paragraphs.length > 0) {
        chapters.push(currentChapter);
      }
      currentChapter = { title: normalizeWhitespace(lines[0]), paragraphs: [] };
      continue;
    }

    // Check if the first line of a block is a chapter heading followed by text
    if (lines.length > 1 && isChapterHeadingLine(lines[0])) {
      if (currentChapter.paragraphs.length > 0) {
        chapters.push(currentChapter);
      }
      currentChapter = { title: normalizeWhitespace(lines[0]), paragraphs: [] };
      lines.shift();
    }

    let joined = '';
    for (const ln of lines) {
      joined = joinLinesSmart(joined, ln);
    }

    const cleanText = normalizeWhitespace(isMarkdown ? stripMarkdownInline(joined) : joined);
    if (cleanText) {
      currentChapter.paragraphs.push({ type: 'paragraph', text: cleanText });
    }
  }

  if (currentChapter.paragraphs.length > 0) {
    chapters.push(currentChapter);
  }

  onProgress(95, 'Балансировка глав...');
  return {
    title: detectedTitle,
    author: '',
    coverImage: null,
    chapters: balanceChapters(chapters, 2000, 3000),
  };
}

/* =========================================================================
 * Public Entrypoint
 * ========================================================================= */

/**
 * Parse a user-supplied book File into the Unified Book Schema.
 * Uses the local Python backend when online & enabled, transparently falling
 * back to browser-native client-side parsers if offline or if server parsing fails.
 *
 * @param {File} file
 * @param {(percent: number, message: string) => void} [onProgress]
 * @returns {Promise<object>} Unified Book object
 */
export async function parseBookFile(file, onProgress = () => {}) {
  if (!file || typeof file.name !== 'string') {
    throw new Error('Файл не выбран.');
  }

  const ext = getFileExtension(file.name);
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    throw new Error(
      `Формат «${ext || 'неизвестный'}» не поддерживается. Доступны: ${SUPPORTED_EXTENSIONS.join(', ')}`
    );
  }

  const report = (pct, msg) => {
    try {
      onProgress(pct, msg);
    } catch {
      // Ignore UI callback errors.
    }
  };

  report(5, `Анализ файла ${file.name}...`);

  // 1. Prefer backend parser when server is online and reports parse support
  if (isBackendOnline() && getBackendFeatures().parse) {
    const serverBook = await tryParseViaBackend(file, ext, report);
    if (serverBook) {
      return serverBook;
    }
    report(12, 'Локальный сервер недоступен — разбор в браузере...');
  }

  // 2. Client-side Reflow parsers
  let parsed;
  switch (ext) {
    case '.fb2':
      parsed = await parseFB2(file, report);
      break;
    case '.epub':
      parsed = await parseEPUB(file, report);
      break;
    case '.docx':
      parsed = await parseDOCX(file, report);
      break;
    case '.pdf':
      parsed = await parsePDF(file, report);
      break;
    case '.md':
      parsed = await parseTextOrMarkdown(file, true, report);
      break;
    case '.txt':
    default:
      parsed = await parseTextOrMarkdown(file, false, report);
      break;
  }

  const fallbackTitle = titleFromFilename(file.name);
  const book = normalizeUnifiedBook(parsed, fallbackTitle, ext.slice(1));
  report(100, 'Книга готова к чтению');
  return book;
}
