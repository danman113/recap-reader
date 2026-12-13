import { ZipArchive } from './zip';
import { isStoryFileName, parseStory } from './story';

export interface Chapter {
  title: string;
  /** Sanitized body markup. Image sources already point at blob: URLs. */
  html: string;
}

export interface TocEntry {
  title: string;
  chapter: number;
  depth: number;
}

export interface Book {
  title: string;
  author: string;
  /** BCP 47 tag; hyphenation only works when the browser knows the language. */
  language: string;
  chapters: Chapter[];
  toc: TocEntry[];
  /** Cover image from the package, if it declares one (EPUB only). */
  cover?: Blob;
  dispose(): void;
}

export async function loadBook(file: File): Promise<Book> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.epub')) return loadEpub(await file.arrayBuffer());
  // A zip under another name (apps sharing a file don't always keep its extension) can only be an EPUB here.
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4) return loadEpub(await file.arrayBuffer());
  const text = await file.text();
  if (isStoryFileName(name)) return loadStory(text);
  if (name.endsWith('.html') || name.endsWith('.htm') || name.endsWith('.xhtml')) {
    return loadHtml(text, file.name);
  }
  return loadText(text, file.name);
}

// ---------------------------------------------------------------- EPUB

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  svg: 'image/svg+xml', webp: 'image/webp', avif: 'image/avif',
};

export async function loadEpub(buf: ArrayBuffer): Promise<Book> {
  const zip = new ZipArchive(buf);
  const urls: string[] = [];
  const blobCache = new Map<string, Promise<string>>();

  const container = parseXml(await zip.text('META-INF/container.xml'));
  const opfPath = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('EPUB has no package document');
  const opf = parseXml(await zip.text(opfPath));
  const opfDir = dirname(opfPath);

  const meta = (tag: string) =>
    opf.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', tag)[0]?.textContent?.trim() ?? '';

  const manifest = new Map<string, { href: string; type: string; props: string }>();
  for (const item of Array.from(opf.getElementsByTagName('item'))) {
    manifest.set(item.getAttribute('id') ?? '', {
      href: resolvePath(opfDir, item.getAttribute('href') ?? ''),
      type: item.getAttribute('media-type') ?? '',
      props: item.getAttribute('properties') ?? '',
    });
  }

  const spineEl = opf.getElementsByTagName('spine')[0];
  const spine = Array.from(opf.getElementsByTagName('itemref'))
    .filter((r) => r.getAttribute('linear') !== 'no')
    .map((r) => manifest.get(r.getAttribute('idref') ?? ''))
    .filter((m): m is NonNullable<typeof m> => !!m && /html/.test(m.type));

  const blobUrl = (path: string) => {
    let p = blobCache.get(path);
    if (!p) {
      p = zip.bytes(path).then((bytes) => {
        const ext = path.split('.').pop()?.toLowerCase() ?? '';
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME_BY_EXT[ext] ?? 'application/octet-stream' }));
        urls.push(url);
        return url;
      }).catch(() => '');
      blobCache.set(path, p);
    }
    return p;
  };

  const chapters: Chapter[] = [];
  const pathToChapter = new Map<string, number>();
  for (const item of spine) {
    const doc = parseMarkup(await zip.text(item.href));
    const body = doc.body ?? doc.getElementsByTagName('body')[0] ?? doc.documentElement;
    await rewriteMedia(body, dirname(item.href), blobUrl);
    sanitize(body);
    if (!body.textContent?.trim() && !body.querySelector('img,svg')) continue;
    pathToChapter.set(item.href, chapters.length);
    chapters.push({ title: firstHeading(body) ?? `Section ${chapters.length + 1}`, html: serializeChildren(body) });
  }

  // Table of contents: EPUB 3 nav first, then NCX.
  let toc: TocEntry[] = [];
  const navItem = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'));
  if (navItem) {
    try {
      const nav = parseMarkup(await zip.text(navItem.href));
      const tocNav = Array.from(nav.getElementsByTagName('nav')).find(
        (n) => (n.getAttribute('epub:type') ?? n.getAttributeNS('http://www.idpf.org/2007/ops', 'type')) === 'toc',
      ) ?? nav.getElementsByTagName('nav')[0];
      if (tocNav) {
        const walk = (ol: Element, depth: number) => {
          for (const li of Array.from(ol.children)) {
            const a = li.querySelector('a');
            if (a) {
              const href = resolvePath(dirname(navItem.href), (a.getAttribute('href') ?? '').split('#')[0]);
              const ch = pathToChapter.get(href);
              if (ch !== undefined) toc.push({ title: a.textContent?.trim() ?? '', chapter: ch, depth });
            }
            const sub = Array.from(li.children).find((c) => c.localName === 'ol');
            if (sub) walk(sub, depth + 1);
          }
        };
        const ol = Array.from(tocNav.getElementsByTagName('ol'))[0];
        if (ol) walk(ol, 0);
      }
    } catch { /* fall through to NCX */ }
  }
  const ncxId = spineEl?.getAttribute('toc');
  const ncx = ncxId ? manifest.get(ncxId) : undefined;
  if (!toc.length && ncx) {
    const doc = parseXml(await zip.text(ncx.href));
    const walk = (parent: Element, depth: number) => {
      for (const np of Array.from(parent.children).filter((c) => c.localName === 'navPoint')) {
        const src = np.getElementsByTagName('content')[0]?.getAttribute('src') ?? '';
        const ch = pathToChapter.get(resolvePath(dirname(ncx.href), src.split('#')[0]));
        const label = np.getElementsByTagName('text')[0]?.textContent?.trim() ?? '';
        if (ch !== undefined) toc.push({ title: label, chapter: ch, depth });
        walk(np, depth + 1);
      }
    };
    const navMap = doc.getElementsByTagName('navMap')[0];
    if (navMap) walk(navMap, 0);
  }
  // Prefer TOC labels for chapter titles.
  for (const t of toc) if (t.depth === 0 && t.title) chapters[t.chapter].title = t.title;
  if (!toc.length) toc = chapters.map((c, i) => ({ title: c.title, chapter: i, depth: 0 }));

  return {
    title: meta('title') || 'Untitled',
    author: meta('creator'),
    language: meta('language') || 'en',
    chapters,
    toc,
    cover: await findCover(zip, opf, manifest),
    dispose: () => urls.forEach((u) => URL.revokeObjectURL(u)),
  };
}

/** EPUB 3 `cover-image` property, then the EPUB 2 `<meta name="cover">`, then an image named like a cover. */
async function findCover(zip: ZipArchive, opf: Document, manifest: Map<string, { href: string; type: string; props: string }>): Promise<Blob | undefined> {
  const items = [...manifest.entries()];
  const isImage = (m: { type: string }) => m.type.startsWith('image/');
  const metaId = Array.from(opf.getElementsByTagName('meta')).find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const item =
    items.find(([, m]) => m.props.split(/\s+/).includes('cover-image'))?.[1] ??
    (metaId ? manifest.get(metaId) : undefined) ??
    items.find(([id, m]) => isImage(m) && /cover/i.test(id + m.href))?.[1];
  if (!item || !isImage(item)) return undefined;
  try {
    return new Blob([(await zip.bytes(item.href)) as BlobPart], { type: item.type });
  } catch {
    return undefined;
  }
}

async function rewriteMedia(root: Element, baseDir: string, blobUrl: (p: string) => Promise<string>) {
  const jobs: Promise<void>[] = [];
  for (const img of Array.from(root.getElementsByTagName('img'))) {
    const src = img.getAttribute('src');
    if (src && !/^(data|https?):/.test(src)) {
      jobs.push(blobUrl(resolvePath(baseDir, src)).then((u) => img.setAttribute('src', u)));
    }
  }
  // SVG <image> elements (common for covers).
  for (const im of Array.from(root.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'image'))) {
    const href = im.getAttribute('href') ?? im.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (href && !/^(data|https?):/.test(href)) {
      jobs.push(blobUrl(resolvePath(baseDir, href)).then((u) => {
        im.setAttribute('href', u);
        im.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', u);
      }));
    }
  }
  await Promise.all(jobs);
}

// ---------------------------------------------------------------- story (story.ts)

/**
 * A story fetched from a story site. Each chapter starts with its title as a heading, then the
 * site's markup, sanitized like any other book's.
 */
export function loadStory(text: string): Book {
  const story = parseStory(text);
  const chapters = story.chapters.map((c, i) => {
    const title = c.title.trim() || `Chapter ${i + 1}`;
    const body = new DOMParser().parseFromString(c.html, 'text/html').body;
    sanitize(body);
    // Images would be fetched from the site by the reader itself: drop them (stories rarely have any).
    body.querySelectorAll('img,picture,source,svg').forEach((el) => el.remove());
    return { title, html: `<h2>${esc(title)}</h2>${body.innerHTML}` };
  });
  return {
    title: story.title, author: story.author,
    language: story.language || document.documentElement.lang || 'en',
    chapters,
    toc: chapters.map((c, i) => ({ title: c.title, chapter: i, depth: 0 })),
    dispose() {},
  };
}

// ---------------------------------------------------------------- HTML / TXT

export function loadHtml(markup: string, fileName: string): Book {
  const doc = new DOMParser().parseFromString(markup, 'text/html');
  sanitize(doc.body);
  // Split at top-level h1/h2 boundaries.
  const chapters: Chapter[] = [];
  let current = document.createElement('div');
  const flush = () => {
    if (current.textContent?.trim()) {
      chapters.push({ title: firstHeading(current) ?? `Part ${chapters.length + 1}`, html: current.innerHTML });
    }
    current = document.createElement('div');
  };
  for (const node of Array.from(doc.body.childNodes)) {
    if (node instanceof Element && /^h[12]$/i.test(node.tagName) && current.textContent?.trim()) flush();
    current.appendChild(document.importNode(node, true));
  }
  flush();
  const title = doc.title || fileName.replace(/\.\w+$/, '');
  return finish(title, chapters.length ? chapters : [{ title, html: doc.body.innerHTML }]);
}

export function loadText(text: string, fileName: string): Book {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const chapterRe = /^\s*(chapter|book|part|prologue|epilogue)\b[^\n]{0,60}$/i;
  const chapters: Chapter[] = [];
  let title = '';
  let paras: string[] = [];
  let buf: string[] = [];
  const endPara = () => {
    if (buf.length) paras.push(`<p>${esc(buf.join(' '))}</p>`);
    buf = [];
  };
  const flush = () => {
    endPara();
    if (paras.length) chapters.push({ title: title || `Part ${chapters.length + 1}`, html: (title ? `<h2>${esc(title)}</h2>` : '') + paras.join('') });
    paras = [];
  };
  for (const line of lines) {
    if (chapterRe.test(line) && line.trim().length < 70) {
      flush();
      title = line.trim();
    } else if (!line.trim()) endPara();
    else buf.push(line.trim());
  }
  flush();
  return finish(fileName.replace(/\.\w+$/, ''), chapters);
}

function finish(title: string, chapters: Chapter[]): Book {
  return {
    title, author: '', language: document.documentElement.lang || 'en', chapters,
    toc: chapters.map((c, i) => ({ title: c.title, chapter: i, depth: 0 })),
    dispose() {},
  };
}

/** Plain text of a chapter; character offsets match the layout's (and annotations'). */
export function chapterText(html: string): string {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content.textContent ?? '';
}

/** Text length of each chapter, in the same units as the layout's character offsets. */
export function chapterTextLengths(book: Book): number[] {
  return book.chapters.map((c) => chapterText(c.html).length);
}

// ---------------------------------------------------------------- helpers

const DROP = new Set(['script', 'style', 'link', 'meta', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'audio', 'video', 'noscript', 'title', 'head']);

function sanitize(root: Element) {
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (DROP.has(el.localName)) { el.remove(); continue; }
    for (const attr of Array.from(el.attributes)) {
      const n = attr.name.toLowerCase();
      if (n.startsWith('on') || n === 'style' || n === 'width' && el.localName !== 'svg' || n === 'height' && el.localName !== 'svg') {
        el.removeAttribute(attr.name);
      }
      if (n === 'href' && el.localName === 'a') el.removeAttribute(attr.name);
    }
  }
}

function firstHeading(root: Element): string | undefined {
  const h = root.querySelector('h1,h2,h3');
  const t = h?.textContent?.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, 120) : undefined;
}

function serializeChildren(el: Element): string {
  // XHTML documents serialize with xmlns noise; importing into an HTML div normalizes it.
  const div = document.createElement('div');
  for (const n of Array.from(el.childNodes)) div.appendChild(document.importNode(n, true));
  return div.innerHTML;
}

function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, 'application/xml');
}

function parseMarkup(text: string): Document {
  const xml = new DOMParser().parseFromString(text, 'application/xhtml+xml');
  if (!xml.getElementsByTagName('parsererror').length) return xml;
  return new DOMParser().parseFromString(text, 'text/html');
}

function dirname(p: string) {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i + 1);
}

function resolvePath(base: string, rel: string): string {
  let path = rel;
  try { path = decodeURIComponent(rel); } catch { /* keep raw */ }
  if (path.startsWith('/')) path = path.slice(1);
  else path = base + path;
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (seg === '..') out.pop();
    else if (seg !== '.' && seg !== '') out.push(seg);
  }
  return out.join('/');
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
