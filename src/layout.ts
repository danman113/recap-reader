import { type Settings, type Theme, fontStack } from './settings';

/**
 * Pagination uses the browser's own layout engine: a chapter flows into CSS columns that are
 * exactly one page wide, so the browser handles justification, hyphenation, images, floats,
 * widows/orphans and bidi text. We then either:
 *  - hand the live DOM to WebGL via HTML-in-Canvas (see htmlcanvas.ts), or
 *  - read back every word's box and redraw it with canvas fillText (rasterizePage below).
 */

export interface PageGeometry {
  width: number;       // CSS px, whole page
  height: number;
  /** Text column inside the page. In a spread this is the left page's; see contentLeft. */
  contentX: number;
  /** Left edge of the text column on the right page of a spread (the same as contentX otherwise). */
  contentXRight: number;
  contentY: number;
  contentW: number;
  contentH: number;
  gap: number;         // gap between CSS columns
  /** Strips at the top and bottom covered by the status and navigation bars (edge-to-edge Android). */
  safeTop: number;
  safeBottom: number;
  /** Strips at the left and right screen edges covered by a bar or the camera cutout (landscape). */
  safeLeft: number;
  safeRight: number;
  /** Two pages side by side: even pages on the left half of the screen, odd ones on the right. */
  spread: boolean;
}

export interface SafeArea { top: number; bottom: number; left: number; right: number }

/**
 * `width` is one page's width: the screen's, or half of it in a spread. Text keeps clear of the parts of
 * the screen a bar or cutout covers; in a spread only the outer edge of each page touches the screen's
 * edge, so the two pages get mirrored margins (both columns the same width, as pagination needs).
 */
export function computeGeometry(width: number, height: number, s: Settings, safe: SafeArea = { top: 0, bottom: 0, left: 0, right: 0 }, spread = false): PageGeometry {
  const safeTop = Math.round(safe.top), safeBottom = Math.round(safe.bottom);
  const safeLeft = Math.round(safe.left), safeRight = Math.round(safe.right);
  // Width the text may use on the page; in a spread the wider inset applies to both pages.
  const room = spread ? width - Math.max(safeLeft, safeRight) : width - safeLeft - safeRight;
  const contentW = Math.floor(Math.max(160, Math.min(room - s.marginX * 2, s.maxLineWidth)));
  // The header and footer sit in these margins, inside the part of the page no bar covers.
  const top = Math.round(Math.max(40, s.fontSize * 2.4));
  const bottom = Math.round(Math.max(44, s.fontSize * 2.6));
  // Centre the column in the uncovered part of each page.
  const contentX = Math.round(safeLeft + ((spread ? width : width - safeRight) - safeLeft - contentW) / 2);
  const contentXRight = spread ? Math.round((width - safeRight - contentW) / 2) : contentX;
  return {
    width, height,
    contentX, contentXRight,
    contentY: safeTop + top,
    contentW,
    contentH: Math.floor(height - safeTop - top - bottom - safeBottom),
    gap: 64,
    safeTop, safeBottom, safeLeft, safeRight, spread,
  };
}

/** Left edge of the text column on page `index` (spreads mirror their margins). */
export function contentLeft(g: PageGeometry, index: number) {
  return g.spread && index % 2 === 1 ? g.contentXRight : g.contentX;
}

/** Inset at the page's right edge: the screen's right inset, unless the page is the left one of a spread. */
function rightInset(g: PageGeometry, index: number) {
  return !g.spread || index % 2 === 1 ? g.safeRight : 0;
}

/** Height of the footer margin: below the text, above the navigation bar. */
export function footerHeight(g: PageGeometry) {
  return g.height - g.safeBottom - g.contentY - g.contentH;
}

/** CSS for the flow container; shared by the measuring host and the HTML-in-Canvas page view. */
export function flowStyle(g: PageGeometry, s: Settings, theme: Theme): string {
  return `
    width:${g.contentW}px;height:${g.contentH}px;
    column-width:${g.contentW}px;column-gap:${g.gap}px;column-fill:auto;
    font-family:${fontStack(s.font)};font-size:${s.fontSize}px;line-height:${s.lineHeight};
    text-align:${s.align};hyphens:${s.hyphenate ? 'auto' : 'manual'};-webkit-hyphens:${s.hyphenate ? 'auto' : 'manual'};
    color:${theme.ink};--content-h:${g.contentH}px;--accent:${theme.muted};
  `;
}

interface FontInfo { font: string; ascent: number; color: string; letterSpacing: string; transform: string }

/** One word (or the part of a hyphenated word on one line), in content coordinates. */
export interface TextRun {
  x: number; y: number; w: number; h: number;
  text: string;
  f: number;
  /** Character offsets of the run within the chapter text: [o, e). */
  o: number; e: number;
}

export interface Rect { x: number; y: number; w: number; h: number }

/** Annotations drawn onto a page, in content coordinates. */
export interface PageMarks {
  /** `note` is the colour of the margin dot marking an attached note, if any. */
  highlights: { rects: Rect[]; color: string; note: string | null }[];
  bookmark: boolean;
}
export interface ImageRun { x: number; y: number; w: number; h: number; img: HTMLImageElement }
export interface LineRun { x: number; y: number; w: number; h: number; color: string }

export interface PageContent {
  text: TextRun[];
  images: ImageRun[];
  lines: LineRun[];
}

export class ChapterLayout {
  readonly el: HTMLDivElement;
  pages: PageContent[] = [];
  fonts: FontInfo[] = [];
  /** Character offset of the first word on each page; used to keep your place across re-layouts. */
  pageStartOffsets: number[] = [];
  textLength = 0;
  /** Chapter text; character offsets everywhere index into this. */
  text = '';

  private constructor(readonly host: HTMLElement, readonly geo: PageGeometry, readonly settings: Settings, readonly theme: Theme) {
    this.el = document.createElement('div');
    this.el.className = 'leaf-flow';
  }

  static async create(host: HTMLElement, html: string, lang: string, geo: PageGeometry, settings: Settings, theme: Theme) {
    const l = new ChapterLayout(host, geo, settings, theme);
    l.el.lang = lang;
    l.el.setAttribute('style', flowStyle(geo, settings, theme));
    l.el.innerHTML = html;
    normalizeContent(l.el);
    host.appendChild(l.el);
    await Promise.all(Array.from(l.el.querySelectorAll('img')).map((img) =>
      img.complete ? Promise.resolve() : img.decode().catch(() => { img.remove(); })));
    l.measure();
    return l;
  }

  get pageCount() { return this.pages.length; }

  destroy() { this.el.remove(); }

  /**
   * Run on `page` under content point (x, y). With `nearest`, the closest run instead (for
   * extending a selection); otherwise -1 when the point is not on a word.
   */
  hitRun(page: number, x: number, y: number, nearest = false): number {
    const runs = this.pages[page]?.text ?? [];
    let best = -1, bestScore = Infinity;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      const dx = Math.max(r.x - x, 0, x - (r.x + r.w));
      const dy = Math.max(r.y - y, 0, y - (r.y + r.h));
      if (!nearest && (dx > 4 || dy > 3)) continue;
      // Rows matter more than columns: a finger slightly off a line should stay on it.
      const score = dy * 6 + dx;
      if (score < bestScore) { bestScore = score; best = i; }
    }
    return best;
  }

  /** Highlight rectangles covering chapter offsets [start, end) on `page`, one per line. */
  rectsFor(page: number, start: number, end: number): Rect[] {
    const out: Rect[] = [];
    for (const r of this.pages[page]?.text ?? []) {
      if (r.e <= start || r.o >= end) continue;
      const last = out[out.length - 1];
      if (last && Math.abs(last.y - r.y) < 3 && r.x >= last.x) {
        const right = Math.max(last.x + last.w, r.x + r.w);
        last.y = Math.min(last.y, r.y);
        last.h = Math.max(last.h, r.h);
        last.w = right - last.x;
      } else {
        out.push({ x: r.x, y: r.y, w: r.w, h: r.h });
      }
    }
    return out;
  }

  /** Page index containing a character offset (from pageStartOffsets). */
  pageForOffset(offset: number) {
    let lo = 0;
    for (let i = 0; i < this.pageStartOffsets.length; i++) if (this.pageStartOffsets[i] <= offset) lo = i;
    return lo;
  }

  private measure() {
    const g = this.geo;
    const stride = g.contentW + g.gap;
    const origin = this.el.getBoundingClientRect();
    const pages: PageContent[] = [];
    const page = (x: number) => {
      const i = Math.max(0, Math.floor((x - origin.left + g.gap / 2) / stride));
      while (pages.length <= i) pages.push({ text: [], images: [], lines: [] });
      return i;
    };
    const fontIndex = new Map<string, number>();
    const fontFor = (el: Element) => {
      const cs = getComputedStyle(el);
      const font = `${cs.fontStyle} ${cs.fontVariant === 'small-caps' ? 'small-caps ' : ''}${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const key = font + '|' + cs.color + '|' + cs.letterSpacing + '|' + cs.textTransform;
      let i = fontIndex.get(key);
      if (i === undefined) {
        measureCtx.font = font;
        const m = measureCtx.measureText('Hg');
        i = this.fonts.length;
        this.fonts.push({ font, ascent: m.fontBoundingBoxAscent ?? parseFloat(cs.fontSize) * 0.8, color: cs.color, letterSpacing: cs.letterSpacing, transform: cs.textTransform });
        fontIndex.set(key, i);
      }
      return i;
    };
    const fontCache = new Map<Element, number>();
    const hyphenate = this.settings.hyphenate;
    const range = document.createRange();
    const starts: number[] = [];
    const chunks: string[] = [];
    let offset = 0;

    const walker = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const parent = node.parentElement!;
      let f = fontCache.get(parent);
      if (f === undefined) { f = fontFor(parent); fontCache.set(parent, f); }
      const data = node.data;
      const re = /\S+/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(data))) {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const rects = range.getClientRects();
        if (!rects.length) continue;
        const r0 = rects[0];
        const o = offset + m.index;
        if (rects.length === 1 || sameLine(rects)) {
          const p = page(r0.left);
          const right = rects[rects.length - 1].right;
          pages[p].text.push({ x: r0.left - origin.left - p * stride, y: r0.top - origin.top, w: right - r0.left, h: r0.height, text: m[0], f, o, e: o + m[0].length });
          if (starts[p] === undefined) starts[p] = o;
        } else {
          // Word broken across lines (hyphenation) or columns: split per character.
          let seg = '';
          let segRect: DOMRect | null = null;
          let segRight = 0, segStart = 0, segEnd = 0;
          const emit = (last: boolean) => {
            if (!segRect || !seg) return;
            const p = page(segRect.left);
            const tail = !last && hyphenate && /[\p{L}]$/u.test(seg) ? '‐' : '';
            pages[p].text.push({
              x: segRect.left - origin.left - p * stride, y: segRect.top - origin.top, w: segRight - segRect.left, h: segRect.height,
              text: seg + tail, f, o: o + segStart, e: o + segEnd,
            });
            if (starts[p] === undefined) starts[p] = o;
          };
          for (let k = 0; k < m[0].length; k++) {
            const cp = m[0].codePointAt(k)!;
            const len = cp > 0xffff ? 2 : 1;
            range.setStart(node, m.index + k);
            range.setEnd(node, m.index + k + len);
            // After a hyphenation break Chrome reports the generated hyphen (previous line) and
            // then the character itself; the character belongs to the line of the last rect.
            const crs = range.getClientRects();
            if (!crs.length) { k += len - 1; continue; }
            const tail = crs[crs.length - 1];
            const cr = Math.abs(tail.top - crs[0].top) > 2 ? tail : crs[0];
            if (segRect && Math.abs(cr.top - segRect.top) > 2) { emit(false); seg = ''; segRect = null; }
            if (!segRect) { segRect = cr; segStart = k; }
            seg += m[0].slice(k, k + len);
            segRight = cr.right;
            segEnd = k + len;
            k += len - 1;
          }
          emit(true);
        }
      }
      chunks.push(data);
      offset += data.length;
    }
    this.textLength = offset;
    this.text = chunks.join('');

    for (const img of Array.from(this.el.querySelectorAll('img'))) {
      const r = img.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const p = page(r.left);
      pages[p].images.push({ x: r.left - origin.left - p * stride, y: r.top - origin.top, w: r.width, h: r.height, img });
    }

    // Borders (rules, blockquote bars, table lines). Each fragment of a block across columns
    // is its own client rect, so this handles blocks split between pages.
    for (const el of Array.from(this.el.querySelectorAll('*'))) {
      const cs = getComputedStyle(el);
      const sides: [string, string, string][] = [
        [cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor],
        [cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor],
        [cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor],
        [cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor],
      ];
      if (!sides.some(([w, st]) => parseFloat(w) > 0 && st !== 'none')) continue;
      for (const r of Array.from(el.getClientRects())) {
        const p = page(r.left);
        const x = r.left - origin.left - p * stride;
        const y = r.top - origin.top;
        const [t, rt, b, l] = sides.map(([w, st, c]) => ({ w: st === 'none' ? 0 : parseFloat(w), c }));
        const L = pages[p].lines;
        if (t.w) L.push({ x, y, w: r.width, h: t.w, color: t.c });
        if (b.w) L.push({ x, y: y + r.height - b.w, w: r.width, h: b.w, color: b.c });
        if (l.w) L.push({ x, y, w: l.w, h: r.height, color: l.c });
        if (rt.w) L.push({ x: x + r.width - rt.w, y, w: rt.w, h: r.height, color: rt.c });
      }
    }

    if (!pages.length) pages.push({ text: [], images: [], lines: [] });
    this.pages = pages;
    // Fill gaps (pages with only images inherit the previous offset).
    let last = 0;
    this.pageStartOffsets = pages.map((_, i) => (last = starts[i] ?? last));
  }
}

const measureCtx = document.createElement('canvas').getContext('2d')!;

function sameLine(rects: DOMRectList) {
  const t = rects[0].top;
  for (let i = 1; i < rects.length; i++) if (Math.abs(rects[i].top - t) > 2 || Math.abs(rects[i].left - rects[i - 1].right) > 1) return false;
  return true;
}

/** Tidy publisher markup into something that paginates well. */
function normalizeContent(root: HTMLElement) {
  // EPUB covers often use <svg><image href=...>; turn those into plain images.
  for (const svg of Array.from(root.querySelectorAll('svg'))) {
    const image = svg.querySelector('image');
    const href = image?.getAttribute('href') ?? image?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (href) {
      const img = document.createElement('img');
      img.src = href;
      img.className = 'leaf-cover';
      svg.replaceWith(img);
    }
  }
}

export interface PageChrome {
  header: string;
  footer: string;
}

/** Draws one page into a 2D canvas using canvas text. Works in every browser. */
export function rasterizePage(
  layout: ChapterLayout,
  index: number,
  chrome: PageChrome,
  canvas: HTMLCanvasElement,
  dpr: number,
  marks?: PageMarks,
) {
  const g = layout.geo;
  const theme = layout.theme;
  const W = Math.round(g.width * dpr);
  const H = Math.round(g.height * dpr);
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, g.width, g.height);

  const cx = contentLeft(g, index);
  drawChrome(ctx, layout, chrome, cx);
  if (marks?.bookmark) {
    const rb = ribbon(g, index);
    ctx.fillStyle = BOOKMARK_COLOR;
    ctx.beginPath();
    ctx.moveTo(rb.x, 0); ctx.lineTo(rb.x + rb.w, 0); ctx.lineTo(rb.x + rb.w, rb.h);
    ctx.lineTo(rb.x + rb.w / 2, rb.h - rb.notch); ctx.lineTo(rb.x, rb.h); ctx.closePath();
    ctx.fill();
  }

  const page = layout.pages[index];
  if (!page) return;
  ctx.save();
  ctx.translate(cx, g.contentY);
  for (const h of marks?.highlights ?? []) {
    ctx.fillStyle = h.color;
    for (const r of h.rects) roundRect(ctx, r.x - 1.5, r.y, r.w + 3, r.h, 3);
    if (h.note && h.rects.length) {
      const r = h.rects[0];
      ctx.fillStyle = h.note;
      ctx.beginPath();
      ctx.arc(g.contentW + noteDotGap(g, index), r.y + r.h / 2, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  for (const l of page.lines) {
    ctx.fillStyle = l.color;
    ctx.fillRect(l.x, l.y, l.w, l.h);
  }
  for (const im of page.images) {
    try { ctx.drawImage(im.img, im.x, im.y, im.w, im.h); } catch { /* broken image */ }
  }
  ctx.textBaseline = 'alphabetic';
  let cur = -1;
  for (const t of page.text) {
    if (t.f !== cur) {
      cur = t.f;
      const fi = layout.fonts[cur];
      ctx.font = fi.font;
      ctx.fillStyle = fi.color;
      if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = fi.letterSpacing === 'normal' ? '0px' : fi.letterSpacing;
    }
    const fi = layout.fonts[cur];
    const text = fi.transform === 'uppercase' ? t.text.toUpperCase() : fi.transform === 'lowercase' ? t.text.toLowerCase() : t.text;
    ctx.fillText(text, t.x, t.y + fi.ascent);
  }
  ctx.restore();
}

export const BOOKMARK_COLOR = '#c2453a';

/** Bookmark ribbon hanging from the top edge (longer by the status bar it hangs behind), in page coordinates. */
export function ribbon(g: PageGeometry, index: number) {
  return { x: g.width - rightInset(g, index) - 46, w: 18, h: 34 + g.safeTop, notch: 7 };
}

/** Distance from the text column's right edge to the dot that marks a note, in the margin. */
export function noteDotGap(g: PageGeometry, index: number) {
  const margin = g.width - rightInset(g, index) - contentLeft(g, index) - g.contentW;
  return Math.min(10, margin / 2);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
  ctx.fill();
}

/** Header and footer, centred over the text column (`cx` is its left edge). */
function drawChrome(ctx: CanvasRenderingContext2D, layout: ChapterLayout, chrome: PageChrome, cx: number) {
  const g = layout.geo;
  const s = layout.settings;
  const size = Math.max(11, Math.round(s.fontSize * 0.62));
  ctx.font = `400 ${size}px ${fontStack(s.font)}`;
  ctx.fillStyle = layout.theme.muted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const mid = cx + g.contentW / 2;
  ctx.fillText(ellipsize(ctx, chrome.header, g.contentW), mid, g.safeTop + (g.contentY - g.safeTop) / 2 + 2);
  ctx.fillText(chrome.footer, mid, g.height - g.safeBottom - footerHeight(g) / 2 - 2);
  ctx.textAlign = 'start';
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}
