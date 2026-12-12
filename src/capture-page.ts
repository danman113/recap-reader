// Runs INSIDE the story site's page, in the Android story browser (StoryWebPlugin), not in the reader.
// It is sent as source text (`captureScript`), so `captureStory` must not refer to anything outside
// itself: no imports, no module-level names.
//
// It fetches pages as raw HTML from the page's own origin, so the requests carry the cookies the view
// earned (Cloudflare's check, an AO3 login), and parses them without running them: the ad scripts that
// rewrite words on a live page never run, and nothing they insert ends up in the book.
//
// fanfiction.net: one chapter per request. Two layouts: www. (desktop: #profile_top, #chap_select,
// #storytext) and m. (mobile, which an Android WebView is sent to). Where a marker is missing it falls back
// to the block with the most paragraph text, the "Chapters: N" line, and links to the next chapter.
//
// Archive of Our Own: the whole work in one request (?view_full_work=true), kept in the page between
// requests, and handed to the reader a batch of chapters at a time.

declare global {
  interface Window { recapBridge?: { postMessage(data: string): void } }
}

/**
 * Answers request `req` with chapters of story `storyId` from `index` (0-based) on. `fresh` (the first
 * request of a download) makes AO3 fetch the work again rather than use the copy kept from before.
 */
export async function captureStory(site: string, req: number, storyId: string, index: number, fresh: boolean): Promise<void> {
  const post = (msg: Record<string, unknown>) => window.recapBridge?.postMessage(JSON.stringify({ req, ...msg }));
  const squash = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  let doc: Document | undefined;

  /** Tag#id.class (text length) per element, a few levels deep: enough to see how a page is built. */
  const outline = (d: Document | undefined) => {
    if (!d?.body) return '';
    const lines: string[] = [];
    const walk = (el: Element, depth: number) => {
      if (lines.length > 150 || depth > 6) return;
      if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH|LINK|META|BR)$/.test(el.tagName)) return;
      const id = el.id ? `#${el.id}` : '';
      const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
      const len = el.textContent?.length ?? 0;
      const href = el.getAttribute('href');
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim().slice(0, 50);
      if (len > 0 || el.children.length) {
        lines.push(`${'  '.repeat(depth)}${el.tagName.toLowerCase()}${id}${cls} (${len})${href ? ` href=${href.slice(0, 60)}` : ''}${own ? ` "${own}"` : ''}`);
      }
      for (const c of Array.from(el.children)) walk(c, depth + 1);
    };
    walk(d.body, 0);
    return `${location.host} ${d.title}\n${lines.join('\n')}`.slice(0, 15000);
  };

  /** The page at `url`, parsed; null when Cloudflare answered with its check (already reported). */
  const get = async (url: string): Promise<Document | null> => {
    const res = await fetch(url, { credentials: 'include' });
    const html = await res.text();
    if (res.headers.get('cf-mitigated') === 'challenge' || /window\._cf_chl_opt|<title>Just a moment/i.test(html)) {
      post({ type: 'challenge', url });
      return null;
    }
    if (res.status === 429 || /<title>[^<]*Retry later/i.test(html)) throw new Error('The site is asking to slow down. Try again in a few minutes');
    if (!res.ok) throw new Error(`The site answered ${res.status}`);
    doc = new DOMParser().parseFromString(html, 'text/html');
    if (/\/users\/login/.test(new URL(res.url).pathname)) throw new Error('This story is only for logged-in users. Log in here, then tap Download again');
    return doc;
  };

  /** Strips what never belongs in a book from a chapter body. */
  const clean = (body: Element) => {
    for (const el of Array.from(body.querySelectorAll('script, style, noscript, iframe, ins, form, button, .landmark'))) el.remove();
    return body;
  };

  // ---------------------------------------------------------------- Archive of Our Own

  const ao3 = async () => {
    type Work = { workId: string; info: Record<string, unknown>; chapters: { title: string; html: string }[] };
    const store = window as unknown as { __recapAo3?: Work };
    let work = store.__recapAo3;
    let fetched = false;
    if (fresh || !work || work.workId !== storyId) {
      const d = await get(`${location.origin}/works/${storyId}?view_full_work=true&view_adult=true`);
      if (!d) return;
      fetched = true;
      const box = d.querySelector('#chapters');
      if (!box && d.querySelector('#loginform, form#new_user, form[action*="/users/login"]')) {
        throw new Error('This story is only for logged-in users. Log in here, then tap Download again');
      }
      if (!box) throw new Error('No work text on the page');
      const parts = Array.from(box.querySelectorAll(':scope > div.chapter'));
      const chapters = parts.length
        ? parts.map((ch) => {
          const body = ch.querySelector(':scope > div.userstuff') ?? ch.querySelector('div.userstuff');
          return { title: squash(ch.querySelector('h3.title')), html: body ? clean(body).innerHTML : '' };
        })
        : [{ title: '', html: clean(box.querySelector('div.userstuff') ?? box).innerHTML }];
      if (!chapters.some((c) => c.html.trim())) throw new Error('No work text on the page');
      const preface = d.querySelector('#workskin .preface') ?? d;
      const title = squash(preface.querySelector('h2.title'));
      const authors = Array.from(preface.querySelectorAll('.byline a[rel="author"]')).map((a) => squash(a)).join(', ') || squash(preface.querySelector('.byline')) || 'Anonymous';
      if (chapters.length === 1 && !chapters[0].title) chapters[0].title = title;
      const day = (sel: string) => { const t = Date.parse(`${squash(d.querySelector(sel))}T00:00:00Z`); return Number.isFinite(t) ? t : 0; };
      const updated = day('dd.status') || day('dd.published');
      const lang = d.querySelector('dd.language')?.getAttribute('lang') ?? '';
      work = {
        workId: storyId,
        info: {
          site: 'ao3', storyId, url: `${location.origin}/works/${storyId}`, title: title.slice(0, 300) || 'Untitled', author: authors.slice(0, 300),
          summary: squash(preface.querySelector('.summary blockquote.userstuff')).slice(0, 4000),
          language: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(lang) ? lang : '', chapterCount: chapters.length, ...(updated ? { updated } : {}),
        },
        chapters: chapters.map((c) => ({ title: c.title.slice(0, 300), html: c.html })),
      };
      store.__recapAo3 = work;
    }
    // A batch of chapters, kept well under what one message should carry.
    const out: { index: number; title: string; html: string }[] = [];
    let size = 0;
    for (let i = index; i < work.chapters.length && (out.length === 0 || size + work.chapters[i].html.length < 1_500_000); i++) {
      out.push({ index: i, ...work.chapters[i] });
      size += work.chapters[i].html.length;
    }
    post({ type: 'chapters', info: work.info, chapters: out, hasNext: index + out.length < work.chapters.length, fetched });
  };

  // ---------------------------------------------------------------- fanfiction.net

  const ffn = async () => {
    const d = await get(`${location.origin}/s/${storyId}/${index + 1}/`);
    if (!d) return;

    // Story text: the known containers, else the block with the most paragraph text.
    let body = d.querySelector('#storytext, #storycontent');
    if (!body) {
      let best = 0;
      for (const el of Array.from(d.querySelectorAll('div, section, article, td'))) {
        let len = 0;
        for (const c of Array.from(el.children)) if (c.tagName === 'P') len += c.textContent?.length ?? 0;
        if (len > best) { best = len; body = el; }
      }
      if (best < 200) body = null;
    }
    if (!body) throw new Error('No story text on the page');
    clean(body);

    // The line with "Rated: … - English - … - Chapters: 12 - Words: …"; the shortest element holding it.
    let meta = '';
    for (const el of Array.from(d.querySelectorAll('span, div'))) {
      const t = squash(el);
      if (t.includes('Rated:') && t.length < 700 && (!meta || t.length < meta.length)) meta = t;
    }
    const chapSelect = (d.querySelector('#chap_select') as HTMLSelectElement | null)
      ?? (Array.from(d.querySelectorAll('select')).find((s) => s.options.length > 0 && Array.from(s.options).every((o, i) => o.value === String(i + 1))) ?? null);
    const next = new RegExp(`/s/${storyId}/${index + 2}(?:[/'"?#]|$)`);
    const hasNext = Array.from(d.querySelectorAll('a[href], [onclick]')).some((el) => next.test(el.getAttribute('href') ?? '') || next.test(el.getAttribute('onclick') ?? ''));
    const counted = Number((/Chapters:\s*([\d,]+)/.exec(meta)?.[1] ?? '0').replace(/,/g, ''));
    const chapterCount = Math.max(counted, chapSelect?.options.length ?? 0, hasNext ? index + 2 : index + 1);

    // Chapter title: the chapter list's entry ("3. Title"), else a "Chapter 3: Title" line, else none.
    let title = chapSelect?.options[index] ? squash(chapSelect.options[index]).replace(/^\d+\.\s*/, '') : '';
    if (!title) {
      for (const el of Array.from(d.querySelectorAll('b, h1, h2, h3, h4, div, span'))) {
        const t = squash(el);
        if (t.length < 160 && new RegExp(`^Chapter\\s+${index + 1}\\b`, 'i').test(t) && !el.querySelector('div')) { title = t; break; }
      }
    }

    const languages: Record<string, string> = {
      English: 'en', Spanish: 'es', French: 'fr', German: 'de', Portuguese: 'pt', Italian: 'it', Russian: 'ru', Dutch: 'nl',
      Polish: 'pl', Indonesian: 'id', Tagalog: 'tl', Swedish: 'sv', Finnish: 'fi', Chinese: 'zh', Japanese: 'ja', Vietnamese: 'vi',
    };
    const language = languages[/Rated:[^-]*-\s*([A-Za-z]+)\s*-/.exec(meta)?.[1] ?? ''] ?? '';
    const times = Array.from(d.querySelectorAll('[data-xutime]')).map((el) => Number(el.getAttribute('data-xutime')) * 1000).filter((n) => n > 0);
    const header = d.querySelector('#profile_top') ?? d.querySelector('#content') ?? d.body;
    const storyTitle = squash(d.querySelector('#profile_top b.xcontrast_txt')) || squash(header.querySelector('b'))
      || d.title.replace(/\s*(Chapter \d+.*)?\s*\|\s*FanFiction.*$/i, '').replace(/^Fanfic:\s*/i, '').trim();
    const author = squash(header.querySelector('a[href^="/u/"]')) || squash(d.querySelector('a[href^="/u/"]'));
    const summary = squash(d.querySelector('#profile_top > div.xcontrast_txt'));

    post({
      type: 'chapters',
      info: {
        site: 'ffn', storyId, url: `${location.origin}/s/${storyId}/1/`, title: storyTitle.slice(0, 300), author: author.slice(0, 300),
        summary: summary.slice(0, 4000), language, chapterCount, ...(times.length ? { updated: Math.max(...times) } : {}),
      },
      chapters: [{ index, title: title.slice(0, 300), html: body.innerHTML }],
      hasNext,
      fetched: true,
    });
  };

  try {
    if (site === 'ao3') await ao3();
    else await ffn();
  } catch (err) {
    post({ type: 'error', message: String((err as Error)?.message ?? err), outline: outline(doc) });
  }
}

/** The script that asks the page for chapters from `index` (0-based); its reply comes back as a bridge message. */
export function captureScript(site: string, req: number, storyId: string, index: number, fresh: boolean) {
  return `(${captureStory.toString()})(${JSON.stringify(site)}, ${req}, ${JSON.stringify(storyId)}, ${index}, ${fresh}); true`;
}
