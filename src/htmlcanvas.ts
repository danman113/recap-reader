import type { ChapterLayout, PageChrome, PageMarks } from './layout';
import { BOOKMARK_COLOR, contentLeft, flowStyle, footerHeight, noteDotGap, ribbon } from './layout';
import { fontStack } from './settings';

/**
 * Chrome's HTML-in-Canvas API (origin trial, extended through Chrome 160).
 * The API shape has moved between releases, so every call is feature-detected:
 *   Chrome 155+:     canvas content="drawable", children marked `drawable`,
 *                    gl.texElementSubImage2D(target, level, x, y, element) into pre-allocated storage
 *   Chrome 150-154:  gl.texElementImage2D(target, internalFormat, element)
 *   Chrome < 150:    canvas layoutsubtree, gl.texElementImage2D(target, level, ifmt, fmt, type, element)
 * Any failure disables the path for the session and the caller falls back to rasterizePage().
 */

type GLX = WebGL2RenderingContext & {
  texElementSubImage2D?: (t: number, level: number, x: number, y: number, el: Element) => void;
  texElementImage2D?: (...args: unknown[]) => void;
};
type CanvasX = HTMLCanvasElement & {
  captureElementImage?: (el: Element) => { width: number; height: number };
  requestPaint?: () => void;
};

export class HtmlInCanvas {
  private page?: HTMLDivElement;
  private flow?: HTMLDivElement;
  private header?: HTMLDivElement;
  private footer?: HTMLDivElement;
  /** Highlights and bookmark ribbon; sits before the text so it paints underneath. */
  private marks?: HTMLDivElement;
  private currentLayout?: ChapterLayout;
  private fbo?: WebGLFramebuffer;
  private verified = false;
  enabled: boolean;

  constructor(private canvas: CanvasX, private gl: GLX) {
    const forced = new URLSearchParams(location.search).get('raster');
    this.enabled = forced !== 'text' && (typeof gl.texElementSubImage2D === 'function' || typeof gl.texElementImage2D === 'function');
    if (this.enabled) {
      canvas.setAttribute('content', 'drawable');
      canvas.setAttribute('layoutsubtree', '');
    }
  }

  /** Draws page `index` of `layout` into `tex`. Returns false if the caller should rasterize instead. */
  async capture(layout: ChapterLayout, index: number, chrome: PageChrome, tex: WebGLTexture, dpr: number, marks?: PageMarks): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      this.prepare(layout, index, chrome, marks);
      await this.waitForPaint();
      const gl = this.gl;
      const el = this.page!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      if (typeof gl.texElementSubImage2D === 'function') {
        const img = this.canvas.captureElementImage?.(el);
        const w = Math.ceil(img?.width ?? layout.geo.width * dpr);
        const h = Math.ceil(img?.height ?? layout.geo.height * dpr);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el);
      } else {
        try {
          gl.texElementImage2D!(gl.TEXTURE_2D, gl.RGBA8, el);
        } catch {
          gl.texElementImage2D!(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
        }
      }
      if (gl.getError() !== gl.NO_ERROR) throw new Error('GL error during capture');
      // One readback proves the API really painted; repeating it would stall the GPU every page.
      if (!this.verified) {
        if (!this.looksPainted(tex)) throw new Error('empty capture');
        this.verified = true;
      }
      return true;
    } catch (err) {
      console.warn('[leaf] HTML-in-Canvas unavailable, using fillText rasterizer', err);
      this.enabled = false;
      this.page?.remove();
      return false;
    }
  }

  private prepare(layout: ChapterLayout, index: number, chrome: PageChrome, marks?: PageMarks) {
    const g = layout.geo;
    if (!this.page) {
      this.page = document.createElement('div');
      this.page.setAttribute('drawable', '');
      this.page.className = 'hic-page';
      this.header = document.createElement('div');
      this.footer = document.createElement('div');
      this.marks = document.createElement('div');
      const clip = document.createElement('div');
      clip.className = 'hic-clip';
      this.flow = document.createElement('div');
      this.flow.className = 'leaf-flow';
      clip.appendChild(this.flow);
      this.page.append(this.header, this.marks, clip, this.footer);
      this.canvas.appendChild(this.page);
    }
    const s = layout.settings;
    const t = layout.theme;
    const cx = contentLeft(g, index);
    // Centred over the text column, which a side inset can push off the page's centre.
    const chromeCss = `position:absolute;left:${cx}px;width:${g.contentW}px;text-align:center;font:400 ${Math.max(11, Math.round(s.fontSize * 0.62))}px ${fontStack(s.font)};color:${t.muted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
    this.page.style.cssText = `position:absolute;left:0;top:0;width:${g.width}px;height:${g.height}px;background:${t.paper};overflow:hidden;pointer-events:none;user-select:none;-webkit-user-select:none;`;
    const headerH = g.contentY - g.safeTop, footerH = footerHeight(g);
    this.header!.style.cssText = chromeCss + `top:${g.safeTop}px;height:${headerH}px;line-height:${headerH + 4}px;`;
    this.footer!.style.cssText = chromeCss + `bottom:${g.safeBottom}px;height:${footerH}px;line-height:${footerH - 4}px;`;
    this.header!.textContent = chrome.header;
    this.footer!.textContent = chrome.footer;
    const clip = this.flow!.parentElement as HTMLDivElement;
    clip.style.cssText = `position:absolute;left:${cx}px;top:${g.contentY}px;width:${g.contentW}px;height:${g.contentH}px;overflow:hidden;`;
    if (this.currentLayout !== layout) {
      this.currentLayout = layout;
      this.flow!.setAttribute('style', flowStyle(g, s, t));
      this.flow!.lang = layout.el.lang;
      this.flow!.innerHTML = layout.el.innerHTML;
    }
    this.flow!.style.transform = `translateX(${-index * (g.contentW + g.gap)}px)`;
    let html = '';
    for (const h of marks?.highlights ?? []) {
      for (const r of h.rects) {
        html += `<div style="position:absolute;left:${cx + r.x - 1.5}px;top:${g.contentY + r.y}px;width:${r.w + 3}px;height:${r.h}px;border-radius:3px;background:${h.color}"></div>`;
      }
      if (h.note && h.rects.length) {
        const r = h.rects[0];
        html += `<div style="position:absolute;left:${cx + g.contentW + noteDotGap(g, index) - 3}px;top:${g.contentY + r.y + r.h / 2 - 3}px;width:6px;height:6px;border-radius:50%;background:${h.note}"></div>`;
      }
    }
    if (marks?.bookmark) {
      const rb = ribbon(g, index);
      html += `<div style="position:absolute;left:${rb.x}px;top:0;width:${rb.w}px;height:${rb.h}px;background:${BOOKMARK_COLOR};clip-path:polygon(0 0,100% 0,100% 100%,50% ${rb.h - rb.notch}px,0 100%)"></div>`;
    }
    this.marks!.innerHTML = html;
  }

  private waitForPaint() {
    return new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); this.canvas.removeEventListener('paint', done); resolve(); };
      const timer = setTimeout(done, 120);
      this.canvas.addEventListener('paint', done);
      this.canvas.requestPaint?.();
    });
  }

  /** Reads a few texels back; an all-transparent texture means the capture silently failed. */
  private looksPainted(tex: WebGLTexture) {
    const gl = this.gl;
    this.fbo ??= gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const px = new Uint8Array(4);
    gl.readPixels(2, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return px[3] > 0;
  }
}
