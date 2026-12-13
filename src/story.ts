// Stories from story sites (fanfiction.net, Archive of Our Own), as the reader stores them.
//
// A story is kept as one `.story.json` file in the same store as EPUBs, so the library, quizzes,
// highlights and positions treat it like any other book. Unlike a book file, its id comes from the site's
// story id ("ffn:1234", "ao3:5678"), not from a hash of its bytes, so fetching new chapters updates the same book and
// keeps everything anchored to it. Annotations and quiz cards point at (chapter index, text offset),
// which stays valid when chapters are appended.
//
// Everything in here arrives from a web page and is untrusted: `parseStory` and `parseStoryMessage`
// check every field, and chapter markup is sanitized when the book is loaded (book.ts).

export type StorySite = 'ffn' | 'ao3';

export interface StoryChapter {
  title: string;
  /** Chapter body markup as the site serves it; sanitized on load. */
  html: string;
}

/** What the site says about a story, apart from its chapters. */
export interface StoryInfo {
  site: StorySite;
  /** The site's id for the story (digits). */
  storyId: string;
  /** The story's first page on the site. */
  url: string;
  title: string;
  author: string;
  summary: string;
  /** BCP 47 tag when known, e.g. "en". */
  language: string;
  /** Chapters the site lists, which can be more than have been fetched. */
  chapterCount: number;
  /** When the site says the story last changed (ms since epoch), if it says. */
  updated?: number;
}

export interface Story extends StoryInfo {
  format: 'recap-story';
  version: 1;
  /** Fetched chapters, in order, without gaps. */
  chapters: StoryChapter[];
  /** When chapters were last fetched. */
  fetched: number;
}

/** Kept in the library's metadata, for the update check (no need to parse the story file). */
export interface StorySource {
  site: StorySite;
  storyId: string;
  url: string;
  chapterCount: number;
  fetchedChapters: number;
  updated?: number;
  fetched: number;
}

export const STORY_EXT = '.story.json';

export interface SiteDef {
  name: string;
  /** Where browsing starts. */
  home: string;
  origins: string[];
  /** The story id in a story page's path, e.g. /s/1234/2/Title or /works/5678/chapters/9. */
  storyPath: RegExp;
}

export const SITES: Record<StorySite, SiteDef> = {
  ffn: {
    name: 'fanfiction.net', home: 'https://www.fanfiction.net/',
    origins: ['https://www.fanfiction.net', 'https://m.fanfiction.net'], storyPath: /^\/s\/(\d+)/,
  },
  ao3: {
    name: 'Archive of Our Own', home: 'https://archiveofourown.org/',
    origins: ['https://archiveofourown.org', 'https://www.archiveofourown.org'], storyPath: /^\/works\/(\d+)/,
  },
};

export const SITE_ORIGINS = Object.fromEntries(Object.entries(SITES).map(([k, v]) => [k, v.origins])) as Record<StorySite, string[]>;

/** Every origin the story browser may load and run scripts in. */
export const ALL_STORY_ORIGINS = Object.values(SITES).flatMap((s) => s.origins);

/** The site and story id of a story page, else null. */
export function storyAt(url: string): { site: StorySite; storyId: string } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  for (const [site, def] of Object.entries(SITES) as [StorySite, SiteDef][]) {
    const m = def.origins.includes(u.origin) ? def.storyPath.exec(u.pathname) : null;
    if (m) return { site, storyId: m[1] };
  }
  return null;
}

/**
 * The first link to a story site in shared text ("Title by Author https://…"), as a URL the story
 * browser accepts: https, and fanfiction.net's bare domain moved to www. Null if there is none.
 */
export function siteLinkIn(text: string): string | null {
  for (const [raw] of text.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    let u: URL;
    try { u = new URL(raw.replace(/[).,;!?]+$/, '')); } catch { continue; }
    u.protocol = 'https:';
    if (u.hostname === 'fanfiction.net') u.hostname = 'www.fanfiction.net';
    if (ALL_STORY_ORIGINS.includes(u.origin)) return u.href;
  }
  return null;
}

const LIMITS = { text: 300, summary: 4000, html: 4_000_000, chapters: 5000 };

export function storyBookId(site: StorySite, storyId: string) {
  return `${site}:${storyId}`;
}

export function isStoryFileName(name: string) {
  return name.toLowerCase().endsWith(STORY_EXT);
}

export function storyFile(story: Story): File {
  return new File([JSON.stringify(story)], `${story.site}-${story.storyId}${STORY_EXT}`, { type: 'application/json' });
}

export function storySource(story: Story): StorySource {
  return {
    site: story.site, storyId: story.storyId, url: story.url, chapterCount: story.chapterCount,
    fetchedChapters: story.chapters.length, updated: story.updated, fetched: story.fetched,
  };
}

/** Parses a stored `.story.json` file. Throws on anything malformed. */
export function parseStory(text: string): Story {
  const o = JSON.parse(text) as Record<string, unknown>;
  if (o?.format !== 'recap-story' || o.version !== 1) throw new Error('Not a story file');
  const info = checkInfo(o);
  if (!Array.isArray(o.chapters) || o.chapters.length > LIMITS.chapters) throw new Error('Bad chapter list');
  return {
    format: 'recap-story', version: 1, ...info,
    chapters: o.chapters.map((c) => checkChapter(c)),
    fetched: num(o.fetched, 'fetched'),
  };
}

/**
 * Adds fetched chapters to a story (or starts one). `chapters` maps chapter index (0-based) to
 * content; an index already present is replaced, the rest are appended. Chapters after a gap are
 * dropped, so the list never has holes. Info (title, chapter count, …) comes from `info`.
 */
export function mergeStory(old: Story | undefined, info: StoryInfo, chapters: Map<number, StoryChapter>, now = Date.now()): Story {
  if (old && (old.site !== info.site || old.storyId !== info.storyId)) throw new Error('Different story');
  const list = old ? old.chapters.slice() : [];
  for (const [i, c] of [...chapters].sort((a, b) => a[0] - b[0])) {
    if (i < list.length) list[i] = c;
    else if (i === list.length) list.push(c);
  }
  return {
    format: 'recap-story', version: 1, ...info,
    chapterCount: Math.max(info.chapterCount, list.length),
    chapters: list,
    fetched: chapters.size ? now : old?.fetched ?? now,
  };
}

// ---------------------------------------------------------------- bridge messages

/**
 * Replies from the capture script in the story browser (capture-page.ts). The reader asks for the
 * chapters from an index on; `req` matches a reply to its request.
 * - chapters: the story's info as the page shows it, one or more consecutive chapters from the index
 *   asked for, whether more follow, and whether the page made a request to the site for them (if not,
 *   the reader need not wait before asking for more).
 * - challenge: Cloudflare answered with its check instead of the page; `url` is the page to solve it on.
 * - error: the chapter could not be read; `outline` sketches the page's structure for diagnosis.
 */
export type StoryMessage =
  | { type: 'chapters'; req: number; info: StoryInfo; chapters: ({ index: number } & StoryChapter)[]; hasNext: boolean; fetched: boolean }
  | { type: 'challenge'; req: number; url: string }
  | { type: 'error'; req: number; message: string; outline: string };

/** Checks a message from the story browser. `origin` is where the bridge says it came from. */
export function parseStoryMessage(data: string, origin: string): StoryMessage {
  const site = (Object.keys(SITE_ORIGINS) as StorySite[]).find((s) => SITE_ORIGINS[s].includes(origin));
  if (!site) throw new Error(`Message from unexpected origin ${origin}`);
  const o = JSON.parse(data) as Record<string, unknown>;
  const req = int(o?.req, 'req', 1, Number.MAX_SAFE_INTEGER);
  switch (o?.type) {
    case 'chapters': {
      const info = checkInfo(o.info as Record<string, unknown>);
      if (info.site !== site) throw new Error('Story is from another site');
      if (!Array.isArray(o.chapters) || o.chapters.length > LIMITS.chapters) throw new Error('Bad chapter list');
      const chapters = o.chapters.map((c: Record<string, unknown>) => ({ index: int(c?.index, 'index', 0, LIMITS.chapters - 1), ...checkChapter(c) }));
      return { type: 'chapters', req, info, chapters, hasNext: o.hasNext === true, fetched: o.fetched !== false };
    }
    case 'challenge':
      return { type: 'challenge', req, url: siteUrl(site, str(o.url, 'url', 2000)) };
    case 'error':
      return { type: 'error', req, message: str(o.message, 'message', LIMITS.summary), outline: str(o.outline ?? '', 'outline', 20_000) };
    default:
      throw new Error('Unknown message');
  }
}

/** `url` normalized, if it is on one of the site's origins. */
function siteUrl(site: StorySite, url: string) {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('Bad url'); }
  if (!SITE_ORIGINS[site].includes(parsed.origin)) throw new Error('Url is not on the site');
  return parsed.href;
}

// ---------------------------------------------------------------- field checks

function checkInfo(o: Record<string, unknown>): StoryInfo {
  if (!o || typeof o !== 'object') throw new Error('Missing story info');
  const site = o.site as StorySite;
  if (!Object.hasOwn(SITES, site)) throw new Error('Unknown story site');
  const info: StoryInfo = {
    site, storyId: id(o.storyId), url: siteUrl(site, str(o.url, 'url', 2000)),
    title: str(o.title, 'title', LIMITS.text) || 'Untitled',
    author: str(o.author, 'author', LIMITS.text),
    summary: str(o.summary, 'summary', LIMITS.summary),
    language: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(String(o.language ?? '')) ? String(o.language) : '',
    chapterCount: int(o.chapterCount, 'chapterCount', 0, LIMITS.chapters),
  };
  if (o.updated !== undefined) info.updated = num(o.updated, 'updated');
  return info;
}

function checkChapter(c: unknown): StoryChapter {
  const o = c as Record<string, unknown>;
  if (!o || typeof o !== 'object') throw new Error('Bad chapter');
  return { title: str(o.title, 'chapter title', LIMITS.text), html: str(o.html, 'chapter html', LIMITS.html) };
}

function id(v: unknown) {
  if (typeof v !== 'string' || !/^\d{1,12}$/.test(v)) throw new Error('Bad story id');
  return v;
}

function str(v: unknown, name: string, max: number) {
  if (typeof v !== 'string') throw new Error(`Bad ${name}`);
  if (v.length > max) throw new Error(`${name} is too long`);
  return v;
}

function num(v: unknown, name: string) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Bad ${name}`);
  return v;
}

function int(v: unknown, name: string, min: number, max: number) {
  const n = num(v, name);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Bad ${name}`);
  return n;
}
