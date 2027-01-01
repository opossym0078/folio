/**
 * Folio 60–120fps Physical Paper-Curl Canvas Engine (`web/js/page-curl.js`)
 *
 * Zero DOM cloning — snapshots only the ~6–12 visible blocks on the current
 * spread onto HiDPI offscreen canvases (< 4ms), then renders mathematically
 * accurate spine-constrained paper-curl geometry with upright backside
 * projection and cylindrical specular/crease lighting (< 1.5ms/frame).
 */

/* =========================================================================
 * Geometry Helpers (Sutherland-Hodgman Half-Plane Clipping & Reflection)
 * ========================================================================= */

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Clip a convex polygon against half-plane defined by point (mx, my) and
 * unit normal (nx, ny).
 * - keepPositive = true  -> keeps (q - M) · N >= 0
 * - keepPositive = false -> keeps (q - M) · N <= 0
 */
function clipPolygonHalfPlane(poly, mx, my, nx, ny, keepPositive) {
  if (!poly || poly.length === 0) return [];
  const out = [];
  const len = poly.length;

  for (let i = 0; i < len; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % len];
    const sa = (a.x - mx) * nx + (a.y - my) * ny;
    const sb = (b.x - mx) * nx + (b.y - my) * ny;
    const inA = keepPositive ? sa >= -1e-6 : sa <= 1e-6;
    const inB = keepPositive ? sb >= -1e-6 : sb <= 1e-6;

    if (inA && inB) {
      out.push(b);
    } else if (inA && !inB) {
      const denom = sa - sb;
      if (Math.abs(denom) > 1e-7) {
        const t = clamp(sa / denom, 0, 1);
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    } else if (!inA && inB) {
      const denom = sa - sb;
      if (Math.abs(denom) > 1e-7) {
        const t = clamp(sa / denom, 0, 1);
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
      out.push(b);
    }
  }

  return out;
}

function reflectPolygon(poly, mx, my, nx, ny) {
  const out = new Array(poly.length);
  for (let i = 0; i < poly.length; i += 1) {
    const q = poly[i];
    const s = 2 * ((q.x - mx) * nx + (q.y - my) * ny);
    out[i] = { x: q.x - s * nx, y: q.y - s * ny };
  }
  return out;
}

function polygonAreaAbs(poly) {
  if (!poly || poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function tracePolygonPath(ctx, poly) {
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i += 1) {
    ctx.lineTo(poly[i].x, poly[i].y);
  }
  ctx.closePath();
}

/**
 * Constrain a pulled paper corner P=(x, y) to the spine segment [(spineX, 0), (spineX, vh)]
 * so the sheet never tears away from the binding and the fold line never crosses the spine.
 */
function clampTipToSpine(x, y, spineX, cornerY, pageW, vh) {
  const rTop = Math.max(1, Math.hypot(pageW, cornerY) - 0.5);
  const rBot = Math.max(1, Math.hypot(pageW, vh - cornerY) - 0.5);
  let px = x;
  let py = y;

  for (let iter = 0; iter < 3; iter += 1) {
    // Circle centered at top spine (spineX, 0)
    const dx1 = px - spineX;
    const dy1 = py;
    const d1 = Math.hypot(dx1, dy1);
    if (d1 > rTop && d1 > 1e-6) {
      const k = rTop / d1;
      px = spineX + dx1 * k;
      py = dy1 * k;
    }

    // Circle centered at bottom spine (spineX, vh)
    const dx2 = px - spineX;
    const dy2 = py - vh;
    const d2 = Math.hypot(dx2, dy2);
    if (d2 > rBot && d2 > 1e-6) {
      const k = rBot / d2;
      px = spineX + dx2 * k;
      py = vh + dy2 * k;
    }
  }

  return { x: px, y: py };
}

/* =========================================================================
 * Fast Visible-Only HiDPI Spread Snapshot (< 4ms)
 * ========================================================================= */

function createHiDpiCanvas(cssW, cssH, dpr) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return { canvas, ctx };
}

function buildCanvasFont(cs) {
  const style = cs.fontStyle && cs.fontStyle !== 'normal' ? `${cs.fontStyle} ` : '';
  const weight = cs.fontWeight && cs.fontWeight !== '400' && cs.fontWeight !== 'normal'
    ? `${cs.fontWeight} `
    : '';
  return `${style}${weight}${cs.fontSize} ${cs.fontFamily}`;
}

function measureBaselineOffset(ctx, fontKey, fontSizePx, metricsCache) {
  let cached = metricsCache.get(fontKey);
  if (cached !== undefined) return cached;
  ctx.font = fontKey;
  const m = ctx.measureText('Hg');
  const ascent =
    (typeof m.fontBoundingBoxAscent === 'number' && m.fontBoundingBoxAscent > 0
      ? m.fontBoundingBoxAscent
      : m.actualBoundingBoxAscent) || fontSizePx * 0.78;
  const descent =
    (typeof m.fontBoundingBoxDescent === 'number' && m.fontBoundingBoxDescent > 0
      ? m.fontBoundingBoxDescent
      : m.actualBoundingBoxDescent) || fontSizePx * 0.22;
  cached = { ascent, descent };
  metricsCache.set(fontKey, cached);
  return cached;
}

function drawSpineHalfShadow(ctx, w, h, side, isDark) {
  const band = Math.min(28, w * 0.16);
  const peak = isDark ? 0.30 : 0.14;
  const mid = isDark ? 0.13 : 0.06;
  const faint = isDark ? 0.04 : 0.02;

  let grad;
  if (side === 'right') {
    grad = ctx.createLinearGradient(w - band, 0, w, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.48, `rgba(0,0,0,${faint})`);
    grad.addColorStop(0.82, `rgba(0,0,0,${mid})`);
    grad.addColorStop(1, `rgba(0,0,0,${peak})`);
    ctx.fillStyle = grad;
    ctx.fillRect(w - band, 0, band, h);
  } else {
    grad = ctx.createLinearGradient(0, 0, band, 0);
    grad.addColorStop(0, `rgba(0,0,0,${peak})`);
    grad.addColorStop(0.18, `rgba(0,0,0,${mid})`);
    grad.addColorStop(0.52, `rgba(0,0,0,${faint})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, band, h);
  }
}

function drawTextSegmentOnSpread(
  text,
  rect,
  vpRect,
  vw,
  vh,
  halfW,
  isTwoCol,
  leftCtx,
  rightCtx,
  fontStr,
  color,
  fontSizePx,
  metricsCache,
  savedAccentColor
) {
  const x = rect.left - vpRect.left;
  const y = rect.top - vpRect.top;
  if (x + rect.width < -2 || x > vw + 2 || y + rect.height < -2 || y > vh + 2) {
    return;
  }

  const onRight = isTwoCol && x + rect.width * 0.5 >= halfW;
  const ctx = onRight ? rightCtx : leftCtx;
  if (!ctx) return;

  const localX = onRight ? x - halfW : x;
  const metrics = measureBaselineOffset(ctx, fontStr, fontSizePx, metricsCache);
  const baselineY = y + (rect.height + metrics.ascent - metrics.descent) * 0.5;

  ctx.font = fontStr;
  ctx.fillStyle = color;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText(text, localX, baselineY);

  if (savedAccentColor) {
    ctx.save();
    ctx.strokeStyle = savedAccentColor;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([2, 2.5]);
    ctx.beginPath();
    const ulY = Math.round(baselineY + 3) + 0.5;
    ctx.moveTo(localX, ulY);
    ctx.lineTo(localX + rect.width, ulY);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Snapshot ONLY the visible blocks of `bodyEl` inside `viewportEl` onto crisp
 * HiDPI left/right page canvases. Avoids touching off-screen chapter DOM.
 *
 * @param {HTMLElement} viewportEl
 * @param {HTMLElement} bodyEl
 * @param {object} [opts]
 * @returns {{ leftCanvas: HTMLCanvasElement, rightCanvas: HTMLCanvasElement, vw: number, vh: number, halfW: number, rightW: number, isTwoCol: boolean, isDark: boolean, bgColor: string, snapshotMs: number }}
 */
export function snapshotSpreadPages(viewportEl, bodyEl, opts = {}) {
  const t0 = performance.now();
  const vpRect = viewportEl.getBoundingClientRect();
  const vw = Math.max(2, Math.round(viewportEl.clientWidth || vpRect.width || 320));
  const vh = Math.max(2, Math.round(viewportEl.clientHeight || vpRect.height || 480));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const isTwoCol =
    typeof opts.isTwoCol === 'boolean'
      ? opts.isTwoCol
      : viewportEl.classList.contains('is-two-col');

  const themeAttr = document.documentElement?.dataset?.theme || 'paper';
  const isDark =
    typeof opts.isDark === 'boolean'
      ? opts.isDark
      : themeAttr === 'dusk' || themeAttr === 'night';

  const halfW = isTwoCol ? Math.floor(vw / 2) : vw;
  const rightW = isTwoCol ? vw - halfW : vw;

  const vpStyle = getComputedStyle(viewportEl);
  const bgColor = vpStyle.backgroundColor || (isDark ? '#181B22' : '#FFFDF8');
  const rootStyle = getComputedStyle(document.documentElement);
  const accentColor = rootStyle.getPropertyValue('--accent').trim() || '#B85C38';

  const left = createHiDpiCanvas(halfW, vh, dpr);
  const right = isTwoCol ? createHiDpiCanvas(rightW, vh, dpr) : left;

  // Fill warm paper surface
  left.ctx.fillStyle = bgColor;
  left.ctx.fillRect(0, 0, halfW, vh);
  if (isTwoCol) {
    right.ctx.fillStyle = bgColor;
    right.ctx.fillRect(0, 0, rightW, vh);
    drawSpineHalfShadow(left.ctx, halfW, vh, 'right', isDark);
    drawSpineHalfShadow(right.ctx, rightW, vh, 'left', isDark);
  }

  // Subtle warm inner vignette when parchment texture is active on light themes
  const textureMode = document.documentElement?.dataset?.texture || 'none';
  if (textureMode === 'parchment' && !isDark) {
    const drawOuterWarmEdge = (ctx, w, h, side) => {
      const band = Math.min(44, w * 0.12);
      const grad =
        side === 'left'
          ? ctx.createLinearGradient(0, 0, band, 0)
          : ctx.createLinearGradient(w - band, 0, w, 0);
      grad.addColorStop(side === 'left' ? 0 : 1, 'rgba(184, 123, 58, 0.08)');
      grad.addColorStop(side === 'left' ? 1 : 0, 'rgba(184, 123, 58, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(side === 'left' ? 0 : w - band, 0, band, h);
    };
    drawOuterWarmEdge(left.ctx, halfW, vh, 'left');
    if (isTwoCol) {
      drawOuterWarmEdge(right.ctx, rightW, vh, 'right');
    } else {
      drawOuterWarmEdge(left.ctx, halfW, vh, 'right');
    }
  }

  const shellEl = viewportEl.closest('.reader-shell');
  const showSaved = Boolean(shellEl && shellEl.classList.contains('reader-show-saved'));

  const metricsCache = new Map();
  const range = document.createRange();

  if (bodyEl && bodyEl.children) {
    const children = bodyEl.children;
    const minVisX = vpRect.left - 4;
    const maxVisX = vpRect.right + 4;
    const minVisY = vpRect.top - 4;
    const maxVisY = vpRect.bottom + 4;

    for (let i = 0; i < children.length; i += 1) {
      const block = children[i];
      const bRect = block.getBoundingClientRect();
      if (
        bRect.width <= 0 ||
        bRect.height <= 0 ||
        bRect.right < minVisX ||
        bRect.left > maxVisX ||
        bRect.bottom < minVisY ||
        bRect.top > maxVisY
      ) {
        continue;
      }

      // Draw decorative left border for quotes / inline translations if visible
      const quoteOrTr =
        block.classList.contains('reader-quote')
          ? block
          : block.querySelector('.reader-quote, .para-translation:not([hidden])');
      if (quoteOrTr) {
        const qRects = quoteOrTr.getClientRects();
        const qCs = getComputedStyle(quoteOrTr);
        const borderW = parseFloat(qCs.borderLeftWidth) || 0;
        const qBg = qCs.backgroundColor;
        for (let r = 0; r < qRects.length; r += 1) {
          const qr = qRects[r];
          if (qr.right < minVisX || qr.left > maxVisX) continue;
          const qx = qr.left - vpRect.left;
          const qy = qr.top - vpRect.top;
          const onRight = isTwoCol && qx + qr.width * 0.5 >= halfW;
          const targetCtx = onRight ? right.ctx : left.ctx;
          const lx = onRight ? qx - halfW : qx;
          if (qBg && qBg !== 'rgba(0, 0, 0, 0)' && qBg !== 'transparent') {
            targetCtx.fillStyle = qBg;
            targetCtx.fillRect(lx, qy, qr.width, qr.height);
          }
          if (borderW > 0) {
            targetCtx.fillStyle = qCs.borderLeftColor || accentColor;
            targetCtx.fillRect(lx, qy, borderW, qr.height);
          }
        }
      }

      // Cache style per styled container element inside this visible block
      const styleCache = new Map();
      const getElStyleInfo = (el) => {
        if (!el) return null;
        let info = styleCache.get(el);
        if (info) return info;
        const cs = getComputedStyle(el);
        const fontStr = buildCanvasFont(cs);
        const fontSizePx = parseFloat(cs.fontSize) || 19;
        info = {
          fontStr,
          color: cs.color || (isDark ? '#DDD6CA' : '#241E18'),
          fontSizePx,
          isSaved: showSaved && el.classList.contains('w--saved'),
        };
        styleCache.set(el, info);
        return info;
      };

      // Walk text nodes ONLY inside this visible block
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        const val = node.nodeValue;
        if (!val || !val.trim()) continue;

        const parent = node.parentElement;
        if (!parent) continue;
        // Skip floating paragraph-translate button glyphs or hidden nodes
        if (parent.closest('.para-tr-btn, [hidden], .para-translation__actions')) {
          continue;
        }

        // Reuse parent's style (for span.w share paragraph font/color while checking w--saved!)
        const styleHost =
          parent.classList.contains('w') && parent.parentElement
            ? parent.parentElement
            : parent;
        const hostStyle = getElStyleInfo(styleHost);
        if (!hostStyle) continue;
        const savedUnderline =
          showSaved && parent.classList.contains('w--saved') ? accentColor : null;

        range.selectNodeContents(node);
        const rects = range.getClientRects();
        if (!rects || rects.length === 0) continue;

        if (rects.length === 1) {
          const r0 = rects[0];
          if (r0.right < minVisX || r0.left > maxVisX || r0.bottom < minVisY || r0.top > maxVisY) {
            continue;
          }
          drawTextSegmentOnSpread(
            val,
            r0,
            vpRect,
            vw,
            vh,
            halfW,
            isTwoCol,
            left.ctx,
            right.ctx,
            hostStyle.fontStr,
            hostStyle.color,
            hostStyle.fontSizePx,
            metricsCache,
            savedUnderline
          );
        } else {
          // Multi-line text node (e.g., wrapped chapter heading, quote, or inline translation)
          const tokenRe = /\S+/g;
          let match;
          while ((match = tokenRe.exec(val))) {
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            const tRect = range.getBoundingClientRect();
            if (
              tRect.width <= 0 ||
              tRect.right < minVisX ||
              tRect.left > maxVisX ||
              tRect.bottom < minVisY ||
              tRect.top > maxVisY
            ) {
              continue;
            }
            drawTextSegmentOnSpread(
              match[0],
              tRect,
              vpRect,
              vw,
              vh,
              halfW,
              isTwoCol,
              left.ctx,
              right.ctx,
              hostStyle.fontStr,
              hostStyle.color,
              hostStyle.fontSizePx,
              metricsCache,
              savedUnderline
            );
          }
        }
      }
    }
  }

  // Draw centered in-page page numbers matching `.book-page-num`
  const pageNumContainer = viewportEl.querySelector('.book-page-numbers');
  const sampleNumEl = pageNumContainer?.querySelector('.book-page-num');
  let numFont;
  let numColor;
  let numAlpha = 0.78;
  let numBaselineY = vh - 16;

  if (sampleNumEl) {
    const ncs = getComputedStyle(sampleNumEl);
    numFont = buildCanvasFont(ncs);
    numColor = ncs.color || (isDark ? '#9A948A' : '#6E6358');
    numAlpha = parseFloat(ncs.opacity) || 0.78;
    const nr = sampleNumEl.getBoundingClientRect();
    if (nr.height > 0) {
      const fSize = parseFloat(ncs.fontSize) || 14;
      const nm = measureBaselineOffset(left.ctx, numFont, fSize, metricsCache);
      numBaselineY = nr.top - vpRect.top + (nr.height + nm.ascent - nm.descent) * 0.5;
    }
  } else {
    const readerFont = rootStyle.getPropertyValue('--reader-font').trim() || 'Georgia, serif';
    const readerSize = parseFloat(rootStyle.getPropertyValue('--reader-size')) || 19;
    const numSize = Math.round(readerSize * 0.78 * 10) / 10;
    numFont = `${numSize}px ${readerFont}`;
    numColor = rootStyle.getPropertyValue('--ink-muted').trim() || (isDark ? '#9A948A' : '#6E6358');
  }

  const drawPageNum = (ctx, label, centerX) => {
    if (label === null || label === undefined || label === '') return;
    ctx.save();
    ctx.globalAlpha = numAlpha;
    ctx.font = numFont;
    ctx.fillStyle = numColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(label), centerX, numBaselineY);
    ctx.restore();
  };

  if (isTwoCol) {
    drawPageNum(left.ctx, opts.leftPageNum, halfW * 0.5);
    drawPageNum(right.ctx, opts.rightPageNum, rightW * 0.5);
  } else {
    drawPageNum(left.ctx, opts.singleLabel ?? opts.leftPageNum, vw * 0.5);
  }

  const snapshotMs = +(performance.now() - t0).toFixed(2);
  return {
    leftCanvas: left.canvas,
    rightCanvas: right.canvas,
    vw,
    vh,
    halfW,
    rightW,
    isTwoCol,
    isDark,
    bgColor,
    snapshotMs,
  };
}

/* =========================================================================
 * Physical Paper-Curl Renderer (< 1.5ms/frame)
 * ========================================================================= */

function paintCurlFrame(ctx, tipX, tipY, cornerY, dir, snap) {
  const { outLeft, outRight, inLeft, inRight, vw, vh, halfW, isTwoCol, isDark } = snap;
  const rightW = snap.rightW || (isTwoCol ? vw - halfW : vw);
  const bgColor = snap.bgColor || (isDark ? '#181B22' : '#FFFDF8');

  ctx.clearRect(0, 0, vw, vh);

  if (!isTwoCol) {
    paintSingleColumnCurl(ctx, tipX, tipY, cornerY, dir, snap, bgColor);
    return;
  }

  const isNext = dir === 'next';
  const cx = isNext ? vw : 0;
  const cy = cornerY;
  const pageW = isNext ? rightW : halfW;

  const clamped = clampTipToSpine(tipX, tipY, halfW, cy, pageW, vh);
  const px = isNext ? Math.min(vw - 0.5, Math.max(0, clamped.x)) : Math.max(0.5, Math.min(vw, clamped.x));
  const py = clamped.y;

  const dx = cx - px;
  const dy = cy - py;
  const dist = Math.hypot(dx, dy);

  // Near-flat guard: draw flat outgoing spread cleanly with zero NaN
  if (dist < 0.75) {
    if (outLeft) ctx.drawImage(outLeft, 0, 0, halfW, vh);
    if (outRight) ctx.drawImage(outRight, halfW, 0, rightW, vh);
    return;
  }

  const mx = (cx + px) * 0.5;
  const my = (cy + py) * 0.5;
  const nx = dx / dist;
  const ny = dy / dist;

  const activePageRect = isNext
    ? [
        { x: halfW, y: 0 },
        { x: vw, y: 0 },
        { x: vw, y: vh },
        { x: halfW, y: vh },
      ]
    : [
        { x: 0, y: 0 },
        { x: halfW, y: 0 },
        { x: halfW, y: vh },
        { x: 0, y: vh },
      ];

  const flatPoly = clipPolygonHalfPlane(activePageRect, mx, my, nx, ny, false);
  const uncoveredPoly = clipPolygonHalfPlane(activePageRect, mx, my, nx, ny, true);
  const foldedBackPoly = reflectPolygon(uncoveredPoly, mx, my, nx, ny);

  // Progress 0..1 for subtle shadow attenuation near both flat endpoints
  const progress = clamp(isNext ? (vw - px) / vw : px / vw, 0, 1);
  const shadowEnv = Math.sin(progress * Math.PI); // 0 at start & end, 1 at peak bend

  // Layer 1: Static opposite page underneath
  if (isNext) {
    if (outLeft) ctx.drawImage(outLeft, 0, 0, halfW, vh);
  } else if (outRight) {
    ctx.drawImage(outRight, halfW, 0, rightW, vh);
  }

  // Layer 2: Remaining flat portion of active outgoing page
  if (polygonAreaAbs(flatPoly) > 0.5) {
    ctx.save();
    tracePolygonPath(ctx, flatPoly);
    ctx.clip();
    if (isNext && outRight) {
      ctx.drawImage(outRight, halfW, 0, rightW, vh);
    } else if (!isNext && outLeft) {
      ctx.drawImage(outLeft, 0, 0, halfW, vh);
    }
    ctx.restore();
  }

  // Layer 3: Newly uncovered incoming page + soft cast shadow from fold crease
  if (polygonAreaAbs(uncoveredPoly) > 0.5) {
    ctx.save();
    tracePolygonPath(ctx, uncoveredPoly);
    ctx.clip();

    if (isNext && inRight) {
      ctx.drawImage(inRight, halfW, 0, rightW, vh);
    } else if (!isNext && inLeft) {
      ctx.drawImage(inLeft, 0, 0, halfW, vh);
    }

    const castW = clamp(dist * 0.16, 14, 58) * (0.35 + 0.65 * shadowEnv);
    if (castW > 2) {
      const castGrad = ctx.createLinearGradient(
        mx,
        my,
        mx + nx * castW,
        my + ny * castW
      );
      const a0 = (isDark ? 0.46 : 0.24) * (0.4 + 0.6 * shadowEnv);
      const a1 = (isDark ? 0.18 : 0.085) * (0.4 + 0.6 * shadowEnv);
      castGrad.addColorStop(0, `rgba(0,0,0,${a0.toFixed(3)})`);
      castGrad.addColorStop(0.36, `rgba(0,0,0,${a1.toFixed(3)})`);
      castGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = castGrad;
      ctx.fillRect(isNext ? halfW : 0, 0, pageW, vh);
    }

    ctx.restore();
  }

  // Layer 4: Curled Backside Leaf (soft feather shadow + upright reflected page + cylindrical lighting)
  if (polygonAreaAbs(foldedBackPoly) > 0.5) {
    // 4a. Fast GPU-free feathered drop shadow around the lifted leaf edge
    const dropAlphaBase = (isDark ? 0.22 : 0.085) * (0.25 + 0.75 * shadowEnv);
    if (dropAlphaBase > 0.005) {
      ctx.save();
      ctx.lineJoin = 'round';
      tracePolygonPath(ctx, foldedBackPoly);
      ctx.strokeStyle = `rgba(0,0,0,${(dropAlphaBase * 0.32).toFixed(3)})`;
      ctx.lineWidth = 22;
      ctx.stroke();
      ctx.strokeStyle = `rgba(0,0,0,${(dropAlphaBase * 0.55).toFixed(3)})`;
      ctx.lineWidth = 11;
      ctx.stroke();
      ctx.strokeStyle = `rgba(0,0,0,${(dropAlphaBase * 0.85).toFixed(3)})`;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.restore();
    }

    // 4b. Clipped upright backside content via exact composed reflection + horizontal flip
    ctx.save();
    tracePolygonPath(ctx, foldedBackPoly);
    ctx.clip();

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, vw, vh);

    const backCanvas = isNext ? inLeft : inRight;
    if (backCanvas) {
      ctx.save();
      const sx = isNext ? rightW / halfW : halfW / rightW;
      const r00 = 1 - 2 * nx * nx;
      const r01 = -2 * nx * ny;
      const r11 = 1 - 2 * ny * ny;

      const a = -sx * r00;
      const b = -sx * r01; // = sx * 2 * nx * ny
      const c = r01;
      const d = r11;

      const ox = isNext ? vw : halfW;
      const s0 = 2 * ((ox - mx) * nx + (0 - my) * ny);
      const e = ox - s0 * nx;
      const f = -s0 * ny;

      ctx.transform(a, b, c, d, e, f);
      ctx.drawImage(backCanvas, 0, 0, isNext ? halfW : rightW, vh);
      ctx.restore();
    }

    // 4c. Cylindrical paper bend lighting (crease shade -> rolling specular crest -> soft settle)
    const bandW = clamp(dist * 0.24, 28, 92);
    const curlGrad = ctx.createLinearGradient(
      mx,
      my,
      mx - nx * bandW,
      my - ny * bandW
    );
    const creaseAlpha = (isDark ? 0.36 : 0.16) * (0.35 + 0.65 * shadowEnv);
    const specAlpha = (isDark ? 0.095 : 0.34) * (0.35 + 0.65 * shadowEnv);
    const softAlpha = (isDark ? 0.03 : 0.10) * (0.35 + 0.65 * shadowEnv);

    curlGrad.addColorStop(0, `rgba(0,0,0,${creaseAlpha.toFixed(3)})`);
    curlGrad.addColorStop(0.18, `rgba(255,255,255,${specAlpha.toFixed(3)})`);
    curlGrad.addColorStop(0.42, `rgba(255,255,255,${softAlpha.toFixed(3)})`);
    curlGrad.addColorStop(0.78, 'rgba(0,0,0,0)');
    curlGrad.addColorStop(1, `rgba(0,0,0,${(isDark ? 0.05 : 0.02).toFixed(3)})`);

    ctx.fillStyle = curlGrad;
    ctx.fillRect(0, 0, vw, vh);

    // Subtle crisp paper rim highlight along curled edge
    tracePolygonPath(ctx, foldedBackPoly);
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(60,42,28,0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
  }
}

function paintSingleColumnCurl(ctx, tipX, tipY, cornerY, dir, snap, bgColor) {
  const { outLeft, inLeft, vw, vh, isDark } = snap;
  const isNext = dir === 'next';

  // Spine at x = 0; corner at (vw, cornerY) sweeps between x = vw and x = -vw
  const cx = vw;
  const cy = cornerY;
  const clamped = clampTipToSpine(tipX, tipY, 0, cy, vw, vh);
  const px = clamp(clamped.x, -vw, vw - 0.5);
  const py = clamped.y;

  const dx = cx - px;
  const dy = cy - py;
  const dist = Math.hypot(dx, dy);

  const topPage = isNext ? outLeft : inLeft;
  const underPage = isNext ? inLeft : outLeft;

  if (dist < 0.75) {
    if (topPage) ctx.drawImage(topPage, 0, 0, vw, vh);
    return;
  }

  const mx = (cx + px) * 0.5;
  const my = (cy + py) * 0.5;
  const nx = dx / dist;
  const ny = dy / dist;

  const fullRect = [
    { x: 0, y: 0 },
    { x: vw, y: 0 },
    { x: vw, y: vh },
    { x: 0, y: vh },
  ];

  const flatPoly = clipPolygonHalfPlane(fullRect, mx, my, nx, ny, false);
  const uncoveredPoly = clipPolygonHalfPlane(fullRect, mx, my, nx, ny, true);
  const foldedBackPoly = reflectPolygon(uncoveredPoly, mx, my, nx, ny);

  const progress = clamp((vw - px) / (2 * vw), 0, 1);
  const shadowEnv = Math.sin(progress * Math.PI);

  // Layer 1: Remaining flat part of top page
  if (polygonAreaAbs(flatPoly) > 0.5 && topPage) {
    ctx.save();
    tracePolygonPath(ctx, flatPoly);
    ctx.clip();
    ctx.drawImage(topPage, 0, 0, vw, vh);
    ctx.restore();
  }

  // Layer 2: Uncovered bottom page + cast shadow from fold
  if (polygonAreaAbs(uncoveredPoly) > 0.5) {
    ctx.save();
    tracePolygonPath(ctx, uncoveredPoly);
    ctx.clip();
    if (underPage) ctx.drawImage(underPage, 0, 0, vw, vh);

    const castW = clamp(dist * 0.14, 14, 52) * (0.35 + 0.65 * shadowEnv);
    const castGrad = ctx.createLinearGradient(mx, my, mx + nx * castW, my + ny * castW);
    castGrad.addColorStop(0, `rgba(0,0,0,${((isDark ? 0.44 : 0.24) * shadowEnv).toFixed(3)})`);
    castGrad.addColorStop(0.4, `rgba(0,0,0,${((isDark ? 0.16 : 0.08) * shadowEnv).toFixed(3)})`);
    castGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = castGrad;
    ctx.fillRect(0, 0, vw, vh);
    ctx.restore();
  }

  // Layer 3: Curled semi-opaque paper underside
  if (polygonAreaAbs(foldedBackPoly) > 0.5) {
    const dropAlpha = (isDark ? 0.22 : 0.09) * shadowEnv;
    if (dropAlpha > 0.005) {
      ctx.save();
      ctx.lineJoin = 'round';
      tracePolygonPath(ctx, foldedBackPoly);
      ctx.strokeStyle = `rgba(0,0,0,${(dropAlpha * 0.4).toFixed(3)})`;
      ctx.lineWidth = 16;
      ctx.stroke();
      ctx.strokeStyle = `rgba(0,0,0,${(dropAlpha * 0.8).toFixed(3)})`;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    tracePolygonPath(ctx, foldedBackPoly);
    ctx.clip();

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, vw, vh);

    // Subtle paper tint + 7% bleed-through of page ink for tactile paper feel
    if (topPage) {
      ctx.save();
      ctx.globalAlpha = isDark ? 0.06 : 0.075;
      const r00 = 1 - 2 * nx * nx;
      const r01 = -2 * nx * ny;
      const r11 = 1 - 2 * ny * ny;
      const s0 = 2 * ((0 - mx) * nx + (0 - my) * ny);
      ctx.transform(r00, r01, r01, r11, -s0 * nx, -s0 * ny);
      ctx.drawImage(topPage, 0, 0, vw, vh);
      ctx.restore();
    }

    const bandW = clamp(dist * 0.22, 26, 84);
    const curlGrad = ctx.createLinearGradient(mx, my, mx - nx * bandW, my - ny * bandW);
    curlGrad.addColorStop(0, `rgba(0,0,0,${(isDark ? 0.34 : 0.16).toFixed(3)})`);
    curlGrad.addColorStop(0.2, `rgba(255,255,255,${(isDark ? 0.09 : 0.32).toFixed(3)})`);
    curlGrad.addColorStop(0.5, `rgba(0,0,0,${(isDark ? 0.08 : 0.03).toFixed(3)})`);
    curlGrad.addColorStop(1, `rgba(0,0,0,${(isDark ? 0.12 : 0.05).toFixed(3)})`);
    ctx.fillStyle = curlGrad;
    ctx.fillRect(0, 0, vw, vh);

    tracePolygonPath(ctx, foldedBackPoly);
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(60,42,28,0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
  }
}

/* =========================================================================
 * Interactive & Programmatic BookCurlController
 * ========================================================================= */

const PEEK_ZONE_PX = 48;
const PEEK_DEPTH_PX = 22;
const EDGE_DRAG_ZONE_PX = 110;

export class BookCurlController {
  /**
   * @param {HTMLElement} viewportEl
   * @param {HTMLCanvasElement} canvasEl
   * @param {{ canTurn: (dir: 'next'|'prev') => boolean, prepareTurn: (dir: 'next'|'prev') => object|null, commitTurn: (dir: 'next'|'prev') => void, cancelTurn: () => void, onDragStart?: () => void }} hooks
   */
  constructor(viewportEl, canvasEl, hooks = {}) {
    this.viewportEl = viewportEl;
    this.canvasEl = canvasEl;
    this.hooks = hooks;
    this.ctx = canvasEl ? canvasEl.getContext('2d') : null;

    this._attached = false;
    this._mode = 'idle'; // 'idle' | 'peek' | 'drag' | 'animating'
    this._dir = null;
    this._cornerY = 0;
    this._snap = null;

    this._tipX = 0;
    this._tipY = 0;
    this._rafId = 0;
    this._animResolve = null;
    this._animCommit = false;

    this._pointer = null;
    this._suppressClickUntil = 0;
    this._dragFrames = 0;
    this._dragFrameSum = 0;
    this._dragFrameMax = 0;
    this._dragStartAt = 0;

    this._perf = {
      snapshotMs: 0,
      frames: 0,
      avgFrameMs: 0,
      maxFrameMs: 0,
      totalMs: 0,
      lastMode: 'animate',
    };

    this._hardcoverEl = viewportEl?.parentElement || null;
    this._leftStackEl = this._hardcoverEl?.querySelector('.book-stack--left') || null;
    this._rightStackEl = this._hardcoverEl?.querySelector('.book-stack--right') || null;

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onViewportMouseMove = this._handleHoverPeekMove.bind(this);
    this._onViewportMouseLeave = this._handleHoverPeekLeave.bind(this);
    this._onCaptureClick = this._handleCaptureClick.bind(this);
  }

  attach() {
    if (this._attached || !this.viewportEl || !this.canvasEl) return;
    this._attached = true;

    this.viewportEl.addEventListener('pointerdown', this._onPointerDown);
    this.viewportEl.addEventListener('pointermove', this._onViewportMouseMove);
    this.viewportEl.addEventListener('pointerleave', this._onViewportMouseLeave);

    if (this._leftStackEl) {
      this._leftStackEl.addEventListener('pointerdown', this._onPointerDown);
    }
    if (this._rightStackEl) {
      this._rightStackEl.addEventListener('pointerdown', this._onPointerDown);
    }
    if (this._hardcoverEl) {
      this._hardcoverEl.addEventListener('click', this._onCaptureClick, true);
    }
  }

  detach() {
    if (!this._attached) return;
    this._attached = false;

    this.cancel();

    this.viewportEl?.removeEventListener('pointerdown', this._onPointerDown);
    this.viewportEl?.removeEventListener('pointermove', this._onViewportMouseMove);
    this.viewportEl?.removeEventListener('pointerleave', this._onViewportMouseLeave);
    this._leftStackEl?.removeEventListener('pointerdown', this._onPointerDown);
    this._rightStackEl?.removeEventListener('pointerdown', this._onPointerDown);
    this._hardcoverEl?.removeEventListener('click', this._onCaptureClick, true);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
  }

  destroy() {
    this.detach();
    this.viewportEl = null;
    this.canvasEl = null;
    this.ctx = null;
    this._snap = null;
  }

  isBusy() {
    return this._mode === 'drag' || this._mode === 'animating';
  }

  getPerfMetrics() {
    return { ...this._perf };
  }

  _recordPerf(metrics) {
    this._perf = { ...metrics };
    try {
      if (typeof window !== 'undefined') {
        window.__folioCurlPerf = { ...metrics };
      }
    } catch {
      // Ignore non-browser envs.
    }
  }

  _syncCanvasSize(vw, vh) {
    if (!this.canvasEl || !this.ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(vw * dpr));
    const targetH = Math.max(1, Math.round(vh * dpr));
    if (this.canvasEl.width !== targetW || this.canvasEl.height !== targetH) {
      this.canvasEl.width = targetW;
      this.canvasEl.height = targetH;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _clearCanvas() {
    if (!this.canvasEl || !this.ctx) return;
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    this.ctx.restore();
  }

  _stopRaf() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
  }

  _isReducedMotion() {
    try {
      return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  }

  _prepareSnapshot(dir) {
    if (typeof this.hooks.prepareTurn !== 'function') return null;
    const t0 = performance.now();
    const raw = this.hooks.prepareTurn(dir);
    const elapsed = +(performance.now() - t0).toFixed(2);
    if (!raw || !raw.vw || !raw.vh) return null;

    const snap = {
      ...raw,
      snapshotMs: typeof raw.snapshotMs === 'number' ? raw.snapshotMs : elapsed,
    };
    this._syncCanvasSize(snap.vw, snap.vh);
    return snap;
  }

  _finishActiveImmediately() {
    this._stopRaf();
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    this.viewportEl?.classList.remove('is-curling');
    this._pointer = null;

    const prevMode = this._mode;
    const prevDir = this._dir;
    const shouldCommit = prevMode === 'animating' && this._animCommit;
    const resolve = this._animResolve;

    this._mode = 'idle';
    this._dir = null;
    this._snap = null;
    this._animResolve = null;
    this._animCommit = false;
    this._clearCanvas();

    if (shouldCommit && prevDir) {
      this.hooks.commitTurn?.(prevDir);
    } else if (prevMode !== 'idle') {
      this.hooks.cancelTurn?.();
    }

    if (resolve) resolve(Boolean(shouldCommit));
  }

  /**
   * Cancel any in-flight peek, drag, or turn animation and restore live DOM.
   */
  cancel() {
    this._stopRaf();
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    this.viewportEl?.classList.remove('is-curling');
    this._pointer = null;

    const wasActive = this._mode !== 'idle';
    const resolve = this._animResolve;

    this._mode = 'idle';
    this._dir = null;
    this._snap = null;
    this._animResolve = null;
    this._animCommit = false;
    this._clearCanvas();

    if (wasActive) {
      this.hooks.cancelTurn?.();
    }
    if (resolve) resolve(false);
  }

  _handleCaptureClick(e) {
    if (performance.now() < this._suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  /* -----------------------------------------------------------------------
   * Subtle Desktop Corner Hover Peek
   * ----------------------------------------------------------------------- */

  _handleHoverPeekMove(e) {
    if (e.pointerType !== 'mouse') return;
    if (this._mode === 'drag' || this._mode === 'animating') return;
    if (this._isReducedMotion()) return;
    if (!this.viewportEl || !this.viewportEl.classList.contains('is-two-col')) return;

    const pop = document.getElementById('word-popover');
    if (pop && !pop.hidden) {
      if (this._mode === 'peek') this._flattenPeek();
      return;
    }

    const rect = this.viewportEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const vw = rect.width;
    const vh = rect.height;

    const nearRight = x >= vw - PEEK_ZONE_PX && x <= vw;
    const nearLeft = x >= 0 && x <= PEEK_ZONE_PX;
    const nearBottom = y >= vh - PEEK_ZONE_PX && y <= vh;
    const nearTop = y >= 0 && y <= PEEK_ZONE_PX;

    let wantDir = null;
    let wantCornerY = vh;

    if (nearRight && (nearBottom || nearTop) && this.hooks.canTurn?.('next')) {
      wantDir = 'next';
      wantCornerY = nearTop ? 0 : vh;
    } else if (nearLeft && (nearBottom || nearTop) && this.hooks.canTurn?.('prev')) {
      wantDir = 'prev';
      wantCornerY = nearTop ? 0 : vh;
    }

    if (!wantDir) {
      if (this._mode === 'peek') {
        this._flattenPeek();
      }
      return;
    }

    if (this._mode === 'peek' && this._dir === wantDir && this._cornerY === wantCornerY && this._snap) {
      // Gently track cursor inside the 48px corner zone
      const proximity = wantDir === 'next'
        ? clamp((x - (vw - PEEK_ZONE_PX)) / PEEK_ZONE_PX, 0.25, 1)
        : clamp((PEEK_ZONE_PX - x) / PEEK_ZONE_PX, 0.25, 1);
      const lift = PEEK_DEPTH_PX * (0.55 + 0.45 * proximity);
      this._tipX = wantDir === 'next' ? vw - lift : lift;
      this._tipY = wantCornerY === 0 ? lift * 0.72 : vh - lift * 0.72;
      paintCurlFrame(this.ctx, this._tipX, this._tipY, this._cornerY, this._dir, this._snap);
      return;
    }

    // Switch or enter corner peek
    if (this._mode === 'peek') {
      this.cancel();
    }

    const snap = this._prepareSnapshot(wantDir);
    if (!snap) return;

    this._mode = 'peek';
    this._dir = wantDir;
    this._cornerY = wantCornerY;
    this._snap = snap;

    const startX = wantDir === 'next' ? snap.vw - 1 : 1;
    const startY = wantCornerY === 0 ? 1 : snap.vh - 1;
    const targetX = wantDir === 'next' ? snap.vw - PEEK_DEPTH_PX : PEEK_DEPTH_PX;
    const targetY = wantCornerY === 0 ? PEEK_DEPTH_PX * 0.72 : snap.vh - PEEK_DEPTH_PX * 0.72;

    this._animatePeek(startX, startY, targetX, targetY, 140, false);
  }

  _handleHoverPeekLeave() {
    if (this._mode === 'peek') {
      this._flattenPeek();
    }
  }

  _flattenPeek() {
    if (this._mode !== 'peek' || !this._snap) return;
    const snap = this._snap;
    const endX = this._dir === 'next' ? snap.vw - 0.5 : 0.5;
    const endY = this._cornerY;
    this._animatePeek(this._tipX, this._tipY, endX, endY, 130, true);
  }

  _animatePeek(fromX, fromY, toX, toY, duration, cancelOnDone) {
    this._stopRaf();
    const startAt = performance.now();

    const step = (now) => {
      if (this._mode !== 'peek' || !this._snap) return;
      const t = clamp((now - startAt) / duration, 0, 1);
      const u = easeOutCubic(t);
      this._tipX = fromX + (toX - fromX) * u;
      this._tipY = fromY + (toY - fromY) * u;
      paintCurlFrame(this.ctx, this._tipX, this._tipY, this._cornerY, this._dir, this._snap);

      if (t < 1) {
        this._rafId = requestAnimationFrame(step);
      } else {
        this._rafId = 0;
        if (cancelOnDone) {
          this.cancel();
        }
      }
    };

    this._rafId = requestAnimationFrame(step);
  }

  /* -----------------------------------------------------------------------
   * Live Interactive Mouse & Touch Paper Drag
   * ----------------------------------------------------------------------- */

  _handlePointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this._isReducedMotion()) return;
    if (!this.viewportEl) return;

    const target = e.target;
    if (
      target &&
      target.closest &&
      target.closest('.para-tr-btn, .para-translation, #word-popover, #selection-bar, a, input, textarea')
    ) {
      return;
    }

    const pop = document.getElementById('word-popover');
    if (pop && !pop.hidden) return;

    const rect = this.viewportEl.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const relY = e.clientY - rect.top;

    let stackDir = null;
    if (target && target.closest) {
      if (target.closest('.book-stack--right')) stackDir = 'next';
      else if (target.closest('.book-stack--left')) stackDir = 'prev';
    }

    this._pointer = {
      id: e.pointerId,
      type: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastT: performance.now(),
      vx: 0,
      relX,
      relY,
      vw: rect.width,
      vh: rect.height,
      stackDir,
      locked: false,
    };

    window.addEventListener('pointermove', this._onPointerMove, { passive: false });
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
  }

  _handlePointerMove(e) {
    const p = this._pointer;
    if (!p || e.pointerId !== p.id) return;

    const now = performance.now();
    const dt = Math.max(4, now - p.lastT);
    const instVx = (e.clientX - p.lastX) / dt;
    p.vx = p.vx * 0.65 + instVx * 0.35;
    p.lastX = e.clientX;
    p.lastT = now;

    if (!p.locked) {
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      const nearRight = p.stackDir === 'next' || p.relX >= p.vw - EDGE_DRAG_ZONE_PX;
      const nearLeft = p.stackDir === 'prev' || p.relX <= EDGE_DRAG_ZONE_PX;

      let dir = null;
      if (nearRight && dx < -6 && absX >= absY * 0.8) {
        dir = 'next';
      } else if (nearLeft && dx > 6 && absX >= absY * 0.8) {
        dir = 'prev';
      } else if (absX > 14 && absX > absY * 1.6) {
        const sel = window.getSelection?.();
        if (!sel || sel.isCollapsed) {
          dir = dx < 0 ? 'next' : 'prev';
        }
      }

      if (!dir) return;

      // Cancel if another turn can't proceed in this direction
      if (!this.hooks.canTurn?.(dir)) {
        this._cleanupPointerListeners();
        return;
      }

      // If an earlier animation was running, finish it first
      if (this._mode === 'animating') {
        this._finishActiveImmediately();
      }

      // Reuse peek snapshot if hovering same direction, otherwise snapshot fresh
      let snap = null;
      if (this._mode === 'peek' && this._dir === dir && this._snap) {
        this._stopRaf();
        snap = this._snap;
      } else {
        if (this._mode === 'peek') this.cancel();
        snap = this._prepareSnapshot(dir);
      }

      if (!snap) {
        this._cleanupPointerListeners();
        return;
      }

      p.locked = true;
      e.preventDefault();
      try {
        window.getSelection?.()?.removeAllRanges?.();
      } catch {
        // Ignore selection clear errors.
      }

      this.hooks.onDragStart?.();
      this.viewportEl?.classList.add('is-curling');

      this._mode = 'drag';
      this._dir = dir;
      this._snap = snap;
      this._cornerY = p.relY < snap.vh * 0.42 ? 0 : snap.vh;
      this._dragFrames = 0;
      this._dragFrameSum = 0;
      this._dragFrameMax = 0;
      this._dragStartAt = now;
    }

    if (p.locked && this._mode === 'drag' && this._snap) {
      e.preventDefault();
      const rect = this.viewportEl.getBoundingClientRect();
      const snap = this._snap;
      const rawX = e.clientX - rect.left;
      const rawY = clamp(e.clientY - rect.top, 4, snap.vh - 4);

      if (snap.isTwoCol) {
        this._tipX = clamp(rawX, 0, snap.vw - 1);
      } else if (this._dir === 'next') {
        // Map full horizontal drag [vw .. 0] smoothly across [vw .. -vw]
        this._tipX = clamp(snap.vw - (snap.vw - rawX) * 1.9, -snap.vw, snap.vw - 1);
      } else {
        this._tipX = clamp(-snap.vw + rawX * 1.9, -snap.vw, snap.vw - 1);
      }
      this._tipY = rawY;

      if (!this._rafId) {
        this._rafId = requestAnimationFrame(() => {
          this._rafId = 0;
          if (this._mode !== 'drag' || !this._snap) return;
          const f0 = performance.now();
          paintCurlFrame(this.ctx, this._tipX, this._tipY, this._cornerY, this._dir, this._snap);
          const fMs = performance.now() - f0;
          this._dragFrames += 1;
          this._dragFrameSum += fMs;
          if (fMs > this._dragFrameMax) this._dragFrameMax = fMs;
        });
      }
    }
  }

  _handlePointerUp(e) {
    const p = this._pointer;
    if (!p || e.pointerId !== p.id) return;

    this._cleanupPointerListeners();

    if (!p.locked || this._mode !== 'drag' || !this._snap) {
      return;
    }

    this._suppressClickUntil = performance.now() + 320;
    this.viewportEl?.classList.remove('is-curling');

    const snap = this._snap;
    const dir = this._dir;
    const isCancel = e.type === 'pointercancel';

    let progress = 0;
    if (snap.isTwoCol) {
      progress = dir === 'next' ? (snap.vw - this._tipX) / snap.vw : this._tipX / snap.vw;
    } else {
      progress = dir === 'next'
        ? (snap.vw - this._tipX) / (2 * snap.vw)
        : (this._tipX + snap.vw) / (2 * snap.vw);
    }

    const flickCommit =
      dir === 'next'
        ? p.vx < -0.42 && progress > 0.07
        : p.vx > 0.42 && progress > 0.07;

    const shouldCommit = !isCancel && (progress >= 0.32 || flickCommit);

    let endX;
    let endY = this._cornerY === 0 ? snap.vh * 0.08 : snap.vh * 0.90;

    if (snap.isTwoCol) {
      if (shouldCommit) {
        endX = dir === 'next' ? 0 : snap.vw;
      } else {
        endX = dir === 'next' ? snap.vw - 0.5 : 0.5;
        endY = this._cornerY;
      }
    } else if (shouldCommit) {
      endX = dir === 'next' ? -snap.vw : snap.vw - 0.5;
    } else {
      endX = dir === 'next' ? snap.vw - 0.5 : -snap.vw;
      endY = this._cornerY;
    }

    const duration = shouldCommit
      ? Math.round(clamp(280 * (1 - progress * 0.55), 140, 290))
      : Math.round(clamp(220 * (0.4 + progress * 0.6), 130, 230));

    this._runTurnAnimation({
      fromX: this._tipX,
      fromY: this._tipY,
      toX: endX,
      toY: endY,
      arcLift: shouldCommit ? snap.vh * 0.05 : 0,
      duration,
      easing: easeOutCubic,
      commitOnDone: shouldCommit,
      perfMode: 'drag',
      seedFrames: this._dragFrames,
      seedFrameSum: this._dragFrameSum,
      seedFrameMax: this._dragFrameMax,
      seedStartAt: this._dragStartAt,
    });
  }

  _cleanupPointerListeners() {
    this._pointer = null;
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
  }

  /* -----------------------------------------------------------------------
   * Programmatic Smooth Parabolic Page-Turn (`animateTurn`)
   * ----------------------------------------------------------------------- */

  /**
   * Smoothly animate a physical bending paper-curl page turn (`'next' | 'prev'`).
   * Cancels and finalizes any in-flight turn immediately so rapid key presses
   * stay responsive and never stutter.
   *
   * @param {'next'|'prev'} dir
   * @returns {Promise<boolean>}
   */
  animateTurn(dir) {
    if (dir !== 'next' && dir !== 'prev') return Promise.resolve(false);

    if (this._mode === 'animating' || this._mode === 'drag') {
      this._finishActiveImmediately();
    }

    if (!this.hooks.canTurn?.(dir)) {
      if (this._mode === 'peek') this.cancel();
      return Promise.resolve(false);
    }

    // Instant commit for users requesting reduced motion
    if (this._isReducedMotion() || !this.ctx || !this.viewportEl) {
      if (this._mode === 'peek') this.cancel();
      this.hooks.commitTurn?.(dir);
      return Promise.resolve(true);
    }

    // Reuse warm peek snapshot if hovering the exact same direction
    let snap = null;
    let fromX;
    let fromY;
    let cornerY;

    if (this._mode === 'peek' && this._dir === dir && this._snap) {
      this._stopRaf();
      snap = this._snap;
      fromX = this._tipX;
      fromY = this._tipY;
      cornerY = this._cornerY;
    } else {
      if (this._mode === 'peek') this.cancel();
      snap = this._prepareSnapshot(dir);
      if (!snap) {
        this.hooks.commitTurn?.(dir);
        return Promise.resolve(true);
      }
      cornerY = snap.vh;
      if (snap.isTwoCol) {
        fromX = dir === 'next' ? snap.vw - 2 : 2;
      } else {
        fromX = dir === 'next' ? snap.vw - 2 : -snap.vw + 2;
      }
      fromY = snap.vh * 0.85;
    }

    this._dir = dir;
    this._snap = snap;
    this._cornerY = cornerY;

    let toX;
    if (snap.isTwoCol) {
      toX = dir === 'next' ? 0 : snap.vw;
    } else {
      toX = dir === 'next' ? -snap.vw : snap.vw - 0.5;
    }
    const toY = cornerY === 0 ? snap.vh * 0.12 : snap.vh * 0.88;
    const arcLift = (cornerY === 0 ? -1 : 1) * snap.vh * 0.14;

    return this._runTurnAnimation({
      fromX,
      fromY,
      toX,
      toY,
      arcLift,
      duration: snap.isTwoCol ? 450 : 370,
      easing: easeInOutCubic,
      commitOnDone: true,
      perfMode: 'animate',
    });
  }

  _runTurnAnimation({
    fromX,
    fromY,
    toX,
    toY,
    arcLift = 0,
    duration = 450,
    easing = easeInOutCubic,
    commitOnDone = true,
    perfMode = 'animate',
    seedFrames = 0,
    seedFrameSum = 0,
    seedFrameMax = 0,
    seedStartAt = 0,
  }) {
    this._stopRaf();
    this._mode = 'animating';
    this._animCommit = commitOnDone;
    this.viewportEl?.classList.add('is-curling');

    const snap = this._snap;
    const dir = this._dir;
    const startAt = performance.now();
    const overallStart = seedStartAt || startAt;

    let frames = seedFrames;
    let frameSum = seedFrameSum;
    let frameMax = seedFrameMax;

    return new Promise((resolve) => {
      this._animResolve = resolve;

      const tick = (now) => {
        if (this._mode !== 'animating' || !this._snap) return;

        const t = clamp((now - startAt) / Math.max(1, duration), 0, 1);
        const u = easing(t);

        const x = fromX + (toX - fromX) * u;
        const y = fromY + (toY - fromY) * u - Math.sin(u * Math.PI) * arcLift;

        this._tipX = x;
        this._tipY = y;

        const f0 = performance.now();
        paintCurlFrame(this.ctx, x, y, this._cornerY, dir, snap);
        const fMs = performance.now() - f0;

        frames += 1;
        frameSum += fMs;
        if (fMs > frameMax) frameMax = fMs;

        if (t < 1) {
          this._rafId = requestAnimationFrame(tick);
        } else {
          this._rafId = 0;
          const totalMs = +(performance.now() - overallStart).toFixed(2);
          this._recordPerf({
            snapshotMs: snap.snapshotMs || 0,
            frames,
            avgFrameMs: frames > 0 ? +(frameSum / frames).toFixed(3) : 0,
            maxFrameMs: +frameMax.toFixed(3),
            totalMs,
            lastMode: perfMode,
          });

          this._mode = 'idle';
          this._dir = null;
          this._snap = null;
          this._animResolve = null;
          this._animCommit = false;
          this.viewportEl?.classList.remove('is-curling');
          this._clearCanvas();

          if (commitOnDone) {
            this.hooks.commitTurn?.(dir);
          } else {
            this.hooks.cancelTurn?.();
          }
          resolve(Boolean(commitOnDone));
        }
      };

      this._rafId = requestAnimationFrame(tick);
    });
  }
}
