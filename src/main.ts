import './style.css';
import { chapterTextLengths, loadBook, loadStory, type Book } from './book';
import { ChapterLayout, computeGeometry, contentLeft, rasterizePage, type PageChrome, type PageMarks, type Rect, type SafeArea } from './layout';
import { CurlRenderer, foldFromDrag, type FlatPage, type Fold, type Sheet } from './curl';
import { HtmlInCanvas } from './htmlcanvas';
import { Spring2D, VelocityTracker } from './gesture';
import { DEFAULTS, FONTS, THEMES, ensureFont, loadSettings, saveSettings, type Settings, type ThemeId } from './settings';
import {
  allCards, deleteAnnotation, deleteBook, getFile, lastBookId, listAnnotations, listBooks, loadPosition, markOpened, newId,
  getMeta, putAnnotation, saveBook, savePosition, setGenre, updateCard, type Annotation, type HighlightColor, type QuizCard,
} from './store';
import { HIGHLIGHT_COLORS, SelectionUi, highlightFill } from './selection';
import { Library } from './library';
import { Ai } from './ai';
import { mountAiPanel } from './ai/panel';
import { QuizPipeline } from './quiz/pipeline';
import { QuizUi } from './quiz/quiz-ui';
import { recordAnswer } from './quiz/schedule';
import { RECAP_GAP_MS, countReviewed, dailyCards, dailyCount, lastRead, markRead, recapCards } from './quiz/sessions';
import { sampleBook } from './sample';
import { enableSheetDrag } from './sheet-drag';
import { barsForPaper, isNative, onBackButton, onIncoming, rememberPaper, type Incoming } from './native';
import { StoryBrowser, canBrowseStories } from './storyweb';
import { PACE_MS, StoryCapture, type CaptureBrowser } from './capture';
import {
  ALL_STORY_ORIGINS, SITES, mergeStory, parseStory, parseStoryMessage, siteLinkIn, storyAt, storyBookId, storyFile, storySource,
  type StoryChapter, type StoryInfo, type StorySite,
} from './story';

interface Pos { chapter: number; page: number }

/** Textures of what is on screen: one page, or the left and right pages of a spread. */
interface View { left: WebGLTexture | null; right: WebGLTexture | null }

interface Turn {
  dir: 1 | -1;
  to: Pos;
  /** Grabbed point on the turning page's free edge. */
  gx: number; gy: number;
  /** Where that point currently is (follows the finger). */
  fx: number; fy: number;
  /** Where the grabbed point ends up once the page has turned. */
  awayX: number; awayY: number;
  /** A single-page backward turn starts fully turned away and is pulled back in. */
  startAway: boolean;
  /** The page being turned, and the pages lying flat around and under it. */
  sheet: Sheet;
  flats: FlatPage[];
  /** Textures of the destination view, filled in once rendered. */
  toView: View;
  /** Backward drags move the page faster than the finger so the crest stays under it. */
  gain: number;
  startX: number; startY: number;
  /** `home` is set when settling flat: the release point, which y then follows in from. */
  anim?: { spring: Spring2D; complete: boolean; home?: { x: number; y: number } };
}

const ICONS = {
  quiz: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 3h12v18l-6-5-6 5z"/></svg>',
  bookmarked: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 3h12v18l-6-5-6 5z"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5V5a2 2 0 0 1 2-2h13v16H6.5A2.5 2.5 0 0 0 4 21.5"/><path d="M8 7h7"/></svg>',
  toc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M4 10h10M4 14h16M4 18h10"/></svg>',
  center: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M7 10h10M4 14h16M7 18h10"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M10 10h10M4 14h16M10 18h10"/></svg>',
  justify: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M4 10h16M4 14h16M4 18h16"/></svg>',
};

class Reader {
  private settings = loadSettings();
  private book!: Book;
  private bookId = 'sample';
  /** Text offset where each chapter starts, for whole-book progress. */
  private chapterStarts: number[] = [];
  private totalText = 1;
  private library!: Library;
  private pos: Pos = { chapter: 0, page: 0 };
  private version = 0;
  private layouts = new Map<number, Promise<ChapterLayout>>();
  private textures = new Map<string, Promise<WebGLTexture>>();
  private texLru: string[] = [];
  private freeTextures: WebGLTexture[] = [];
  private renderer: CurlRenderer;
  private hic: HtmlInCanvas;
  private scratch = document.createElement('canvas');
  private queue: Promise<unknown> = Promise.resolve();
  /** The page on screen, or the left page of a spread. */
  private current: WebGLTexture | null = null;
  private currentRight: WebGLTexture | null = null;
  /** Two-page spread layout; positions then always name the left (even) page. */
  private spread = false;
  private turn: Turn | null = null;
  private tracker = new VelocityTracker();
  private pointer: {
    id: number; x: number; y: number; t: number; decided: boolean; blocked: boolean;
    /** Long-press timer that starts a text selection. */
    press?: ReturnType<typeof setTimeout>;
    selecting?: boolean;
  } | null = null;
  private annotations: Annotation[] = [];
  /** Layout of the page on screen, once it has been shown (for hit testing). */
  private shownLayout: ChapterLayout | null = null;
  /** Active text selection: run indices on the shown page, plus the highlight being edited. */
  private sel: { chapter: number; page: number; layout: ChapterLayout; anchor: number; focus: number; existing: Annotation | null } | null = null;
  private selUi!: SelectionUi;
  private tocTab: 'toc' | 'highlights' | 'bookmarks' = 'toc';
  readonly ai = new Ai();
  private aiPanelOff?: () => void;
  readonly pipeline = new QuizPipeline(this.ai, {
    annotations: () => this.annotations,
    onCards: (_bookId, chapter, count) => console.info(`[recap] ${count} questions written for chapter ${chapter + 1}`),
  });
  private quiz!: QuizUi;
  /** fanfiction.net in a real WebView (Android app only). */
  private stories = canBrowseStories ? new StoryBrowser(ALL_STORY_ORIGINS, {
    page: (url) => this.storyPageLoaded(url),
    action: () => this.storyAction(),
    message: (data, origin) => this.receiveStoryMessage(data, origin),
  }) : null;
  /** Where story downloads run: the story browser, or a stand-in in tests. */
  captureBrowser: CaptureBrowser | null = this.stories;
  readonly capture = new StoryCapture({
    browser: {
      evaluate: (script) => this.need(this.captureBrowser).evaluate(script),
      solve: (url) => this.need(this.captureBrowser).solve(url),
    },
    storedChapters: async (site, storyId) => (await getMeta(storyBookId(site, storyId)))?.source?.fetchedChapters ?? 0,
    save: (info, chapters, open) => this.importStoryChapters(info, chapters, open),
    status: (text, notify) => {
      this.stories?.setBanner(text).catch(() => {});
      if (notify) toast(text);
    },
    failed: (text, outline) => {
      console.warn('[stories]', text, outline);
      this.storyOutline = outline || null;
      toast(text);
      const b = this.stories;
      if (!b) return;
      b.setBanner(outline ? `${text}. Tap "Copy details" and paste them into the chat.` : text).catch(() => {});
      b.setAction(outline ? 'Copy details' : undefined).catch(() => {});
      b.show().catch(() => {});
    },
  });
  /** Outline of a page the capture could not read, for "Copy details". */
  private storyOutline: string | null = null;
  /** Story imports run one at a time, so batches of chapters can't overwrite each other. */
  private storyQueue: Promise<unknown> = Promise.resolve();
  /** A shared story link opened in the story browser: download it as soon as its page has loaded. */
  private autoDownload: string | null = null;
  /** The check for new chapters in progress; `stop` ends it after the current story. */
  private checking: { stop: boolean } | null = null;
  /** The quiz on screen is the daily review (counts toward today's limit). */
  private quizIsDaily = false;
  private frameRequested = false;
  private lastFrame = 0;
  private dpr = Math.min(window.devicePixelRatio || 1, 3);

  private stage: HTMLCanvasElement;
  private measure: HTMLDivElement;
  private ui!: { root: HTMLElement; title: HTMLElement; slider: HTMLInputElement; where: HTMLElement; pageNo: HTMLElement };

  constructor(private root: HTMLElement) {
    this.stage = document.createElement('canvas');
    this.stage.id = 'stage';
    this.measure = document.createElement('div');
    this.measure.id = 'measure';
    root.append(this.stage, this.measure);
    this.renderer = new CurlRenderer(this.stage);
    this.hic = new HtmlInCanvas(this.stage, this.renderer.gl);
    this.buildUi();
    this.library = new Library(root, {
      open: (id) => { this.openStored(id).catch((err) => toast(`Could not open book: ${(err as Error).message}`)); },
      add: (file) => this.importFile(file),
      remove: async (id) => {
        await deleteBook(id);
        if (id === this.bookId) await this.open(sampleBook(), 'sample');
      },
      review: () => this.startDaily(),
      genre: async (id, genre) => {
        await setGenre(id, genre, 'reader');
        this.pipeline.genreChanged(id, genre);
      },
      sample: () => { this.open(sampleBook(), 'sample').then(() => this.library.hide()); },
      close: () => this.library.hide(),
      browse: this.stories ? (site) => {
        this.stories!.browse(SITES[site].home).catch((err) => toast(`Could not open ${SITES[site].name}: ${(err as Error).message}`));
      } : undefined,
      checkStories: this.stories ? (ids) => this.checkStories(ids) : undefined,
    });
    this.selUi = new SelectionUi(root, {
      color: (c) => this.applyHighlight(c),
      note: () => this.editNote(),
      copy: () => this.copySelection(),
      remove: () => this.removeSelected(),
      dragHandle: (which, x, y) => this.dragHandle(which, x, y),
      handleReleased: () => this.renderSelection(true),
    });
    this.quiz = new QuizUi(root, {
      answered: (card, correct) => this.answered(card, correct),
      showInBook: (card) => this.showCard(card),
      closed: () => { if (this.library.isOpen) this.openLibrary(); },
    });
    this.bindInput();
    this.applyTheme();
    window.addEventListener('resize', debounce(() => this.relayout(), 150));
    this.watchSafeArea();
  }

  // ------------------------------------------------------------------ book & layout

  async open(book: Book, id: string) {
    this.book?.dispose();
    this.book = book;
    this.bookId = id;
    this.measureBook();
    this.clearSelection();
    this.shownLayout = null;
    try { this.annotations = await listAnnotations(id); } catch (err) { console.warn('Could not load annotations', err); this.annotations = []; }
    this.pipeline.setBook(book, id);
    const saved = loadPosition(id);
    const chapter = Math.min(Math.max(0, saved?.chapter ?? 0), book.chapters.length - 1);
    this.ui.title.innerHTML = `${escapeHtml(book.title)}<small>${escapeHtml(book.author)}</small>`;
    this.pos = { chapter, page: 0 };
    this.hideRecapPrompt();
    const away = Date.now() - lastRead(id);
    await this.relayout(saved?.offset ?? 0);
    if (lastRead(id) && away > RECAP_GAP_MS) this.offerRecap(id);
  }

  /** Where each chapter starts in the whole book's text, for progress. */
  private measureBook() {
    this.chapterStarts = [];
    let total = 0;
    for (const n of chapterTextLengths(this.book)) { this.chapterStarts.push(total); total += n; }
    this.totalText = Math.max(1, total);
  }

  // ------------------------------------------------------------------ stories (story.ts)

  /**
   * A message from the capture script in the story browser. Public so tests can stand in for the
   * Android bridge. Untrusted: parseStoryMessage checks it, and chapter markup is sanitized on load.
   */
  receiveStoryMessage(data: string, origin: string) {
    try { this.capture.receive(parseStoryMessage(data, origin)); } catch (err) { console.warn('[stories] ignored message', err); }
  }

  private need<T>(v: T | null): T {
    if (!v) throw new Error('The story browser is only in the Android app');
    return v;
  }

  /** A page finished loading in the story browser: offer to download stories. */
  private storyPageLoaded(url: string) {
    const b = this.stories!;
    this.storyOutline = null;
    const at = storyAt(url);
    const wanted = this.autoDownload;
    this.autoDownload = null;
    if (wanted && at && storyBookId(at.site, at.storyId) === wanted && !this.capture.downloading) {
      b.setAction().catch(() => {});
      this.capture.start(at.site, at.storyId, true);
      return;
    }
    if (!this.capture.downloading) b.setBanner().catch(() => {});
    b.setAction(at && this.capture.downloading !== storyBookId(at.site, at.storyId) ? 'Download' : undefined).catch(() => {});
  }

  /** The story browser's top-bar button: download the story on screen, or copy a failure's details. */
  private storyAction() {
    const b = this.stories!;
    if (this.storyOutline) {
      b.copy(this.storyOutline).then(() => b.setBanner('Copied. Paste it into the chat.')).catch(() => {});
      return;
    }
    const at = storyAt(b.url);
    if (!at || this.capture.downloading === storyBookId(at.site, at.storyId)) return;
    b.setAction().catch(() => {});
    this.capture.start(at.site, at.storyId, true);
  }

  /**
   * Adds fetched chapters to the stored story (creating it on the first batch) and shows them. The id
   * comes from the site's story id, so highlights, quizzes and the reading position stay with the story.
   * A new story opens on its first batch; later batches, and updates to a story that is not open, are
   * saved without taking the reader away from what they are reading, unless `open` says otherwise.
   */
  importStoryChapters(info: StoryInfo, chapters: Map<number, StoryChapter>, open?: boolean): Promise<void> {
    const run = async () => {
      const id = storyBookId(info.site, info.storyId);
      const stored = await getFile(id);
      const old = stored ? parseStory(await stored.text()) : undefined;
      const story = mergeStory(old, info, chapters);
      if (!story.chapters.length) return;
      const file = storyFile(story);
      const book = loadStory(await file.text());
      const isOpen = this.bookId === id;
      const show = !isOpen && (open ?? !old);
      // An update to a story that is not open is saved in the background and counted as new chapters.
      await saveBook(file, book, {
        id, source: storySource(story), genre: 'fiction',
        touch: isOpen || show || !old,
        newChapters: Math.max(0, story.chapters.length - (old?.chapters.length ?? 0)),
      });
      if (isOpen) {
        if (Math.min(...chapters.keys()) >= this.book.chapters.length) this.appendChapters(book);
        // An earlier chapter changed: reload, which keeps the reading position.
        else await this.open(book, id);
      } else if (show) {
        // Start reading while the rest download in the (now hidden) story browser.
        await this.open(book, id);
        this.library.hide();
        await this.stories?.close();
        toast(story.title);
      }
    };
    const job = this.storyQueue.then(run);
    this.storyQueue = job.catch(() => {});
    return job;
  }

  /**
   * A link another app shared (or a tapped story link). A story already in the library opens and is
   * checked for new chapters; a new one opens in the story browser and downloads once its page loads.
   */
  async openStoryLink(text: string) {
    const b = this.stories;
    const url = siteLinkIn(text);
    if (!b || !url) { toast('Share a fanfiction.net or AO3 story link to download it'); return; }
    // The story browser is needed now: stop a check for new chapters.
    if (this.checking) this.checkStories();
    if (this.capture.downloading) { toast('Wait for the current download to finish'); return; }
    const at = storyAt(url);
    if (!at) { await b.browse(url); return; }
    const id = storyBookId(at.site, at.storyId);
    if (await getMeta(id)) {
      await b.close();
      this.closeSheets();
      await this.openStored(id);
      this.checkStories([id]);
      return;
    }
    this.autoDownload = id;
    await b.browse(url);
  }

  /** Something another app sent: a book file to import, or a story link. */
  async receiveIncoming(item: Incoming) {
    if (item.kind === 'error') toast(item.message);
    else if (item.kind === 'file') await this.importFile(item.file);
    else await this.openStoryLink(item.text);
  }

  /** Starts a check for new chapters (of `ids`, or of every downloaded story), or stops the one running. */
  private checkStories(ids?: string[]) {
    if (this.checking) {
      this.checking.stop = true;
      this.capture.cancel();
      return;
    }
    this.runCheck(ids).catch((err) => toast(`Check stopped: ${(err as Error).message}`));
  }

  /**
   * Asks each story's site for chapters past the stored ones, one story at a time, in the hidden story
   * browser and paced like the downloads. Stories that are not open get the new chapters saved and a
   * badge in the library; the open one grows in place.
   */
  private async runCheck(ids?: string[]) {
    if (!this.stories) return;
    if (this.capture.downloading) { toast('Wait for the current download to finish'); return; }
    const stories = (await listBooks()).filter((m) => m.source && (!ids || ids.includes(m.id)));
    if (!stories.length) return;
    // One site at a time, so the browser loads each site once (sort is stable: recent first within a site).
    stories.sort((a, b) => a.source!.site.localeCompare(b.source!.site));
    const run = { stop: false };
    this.checking = run;
    let updated = 0, added = 0, failed = 0;
    try {
      for (let i = 0; i < stories.length && !run.stop; i++) {
        const m = stories[i], src = m.source!;
        this.library.setChecking(stories.length > 1 ? `Checking ${i + 1} of ${stories.length} · ${m.title}` : `Checking ${m.title}…`);
        if (i > 0) await new Promise((r) => setTimeout(r, PACE_MS));
        if (run.stop) break;
        let error: string | undefined;
        try {
          await this.onSite(src.site);
          const r = await this.capture.start(src.site, src.storyId, false, true);
          if (r.cancelled) break;
          if (r.added) { updated++; added += r.added; }
          error = r.error;
        } catch (err) {
          error = (err as Error).message;
        }
        if (error) {
          console.warn('[stories] check failed', m.id, error);
          failed++;
          // The person closed a Cloudflare check: the rest would only ask again.
          if (/Cloudflare check/.test(error)) { run.stop = true; break; }
        }
      }
    } finally {
      this.checking = null;
      this.library.setChecking(null);
    }
    const found = updated
      ? `${added} new chapter${added === 1 ? '' : 's'}${stories.length > 1 ? ` in ${updated} ${updated === 1 ? 'story' : 'stories'}` : ''}`
      : run.stop ? '' : 'No new chapters';
    toast([run.stop ? 'Stopped' : '', found, failed ? `${failed} could not be checked` : ''].filter(Boolean).join(' · '));
    if (this.library.isOpen) await this.openLibrary();
  }

  /** Makes sure the story browser has a page of `site` loaded, so the download script can run there. */
  private async onSite(site: StorySite) {
    const b = this.stories!;
    let here = '';
    try { here = new URL(b.url).origin; } catch { /* nothing loaded yet */ }
    if (SITES[site].origins.includes(here) && !b.challenged) return;
    await b.visit(SITES[site].home);
  }

  /** New chapters at the end of the open book, without disturbing the page on screen. */
  private appendChapters(book: Book) {
    const n = this.book.chapters.length;
    this.book.chapters.push(...book.chapters.slice(n));
    this.book.toc.push(...book.toc.slice(n));
    this.measureBook();
    this.updateProgress();
  }

  private geometry() {
    const W = window.innerWidth;
    return computeGeometry(this.spread ? Math.floor(W / 2) : W, window.innerHeight, this.settings, this.safe, this.spread);
  }

  /**
   * Edges of the screen the pages keep text clear of: the status and navigation bars, and in landscape the
   * camera cutout or a side navigation bar (the app draws edge to edge on Android).
   */
  private safe: SafeArea = { top: 0, bottom: 0, left: 0, right: 0 };

  /**
   * Measures the insets through an invisible element sized by the --safe-* CSS variables (style.css), and
   * lays out again whenever they change: Capacitor sets them after load and on rotation.
   */
  private watchSafeArea() {
    // Two boxes, so that insets swapping sides (turning the phone from one landscape to the other)
    // still changes a size the observer sees.
    const probe = (w: string, h: string) => {
      const el = document.createElement('div');
      el.style.cssText = `position:fixed;left:0;top:0;width:var(${w});height:var(${h});visibility:hidden;pointer-events:none`;
      document.body.appendChild(el);
      return el;
    };
    const topLeft = probe('--safe-left', '--safe-top'), bottomRight = probe('--safe-right', '--safe-bottom');
    const read = () => {
      const a = topLeft.getBoundingClientRect(), b = bottomRight.getBoundingClientRect();
      const next: SafeArea = { top: a.height, bottom: b.height, left: a.width, right: b.width };
      const old = this.safe;
      if (next.top === old.top && next.bottom === old.bottom && next.left === old.left && next.right === old.right) return false;
      this.safe = next;
      return true;
    };
    read();
    const later = debounce(() => { if (read() && this.book) this.relayout(); }, 100);
    const ro = new ResizeObserver(later);
    ro.observe(topLeft);
    ro.observe(bottomRight);
  }

  private wantSpread() {
    const W = window.innerWidth, H = window.innerHeight;
    const mode = this.settings.pages;
    if (mode === 'single') return false;
    if (mode === 'spread') return W >= 480;
    return W >= 900 && W >= H * 1.2;
  }

  /** In a spread, the left page of the spread containing `page`. */
  private snap(page: number) {
    return this.spread ? page - (page % 2) : page;
  }

  private layout(ch: number): Promise<ChapterLayout> {
    let p = this.layouts.get(ch);
    if (!p) {
      const version = this.version;
      p = this.serial(async () => {
        await ensureFont(this.settings.font, this.settings.fontSize);
        const l = await ChapterLayout.create(this.measure, this.book.chapters[ch].html, this.book.language, this.geometry(), this.settings, THEMES[this.settings.theme]);
        if (version !== this.version) l.destroy();
        return l;
      });
      this.layouts.set(ch, p);
      // Keep at most the current chapter and its neighbours laid out.
      for (const [k, v] of this.layouts) {
        if (Math.abs(k - ch) > 1 && Math.abs(k - this.pos.chapter) > 1) { v.then((l) => l.destroy()); this.layouts.delete(k); }
      }
    }
    return p;
  }

  /** Re-paginate (settings or viewport changed) while keeping the reader on the same words. */
  private async relayout(keepOffset?: number) {
    let offset = keepOffset;
    if (offset === undefined) {
      const cur = this.layouts.get(this.pos.chapter);
      offset = cur ? (await cur).pageStartOffsets[this.pos.page] ?? 0 : 0;
    }
    this.version++;
    for (const p of this.layouts.values()) p.then((l) => l.destroy());
    this.layouts.clear();
    for (const t of this.textures.values()) t.then((tex) => this.freeTextures.push(tex));
    this.textures.clear();
    this.texLru = [];
    this.turn = null;
    this.clearSelection();
    this.shownLayout = null;
    this.spread = this.wantSpread();
    this.renderer.resize(window.innerWidth, window.innerHeight, this.dpr);
    const l = await this.layout(this.pos.chapter);
    this.pos.page = this.snap(l.pageForOffset(offset));
    await this.show(this.pos);
  }

  private async show(p: Pos, view?: View) {
    this.pos = p;
    this.prefetch();
    if (view?.left) { this.current = view.left; this.currentRight = view.right; this.requestFrame(); }
    const v = await this.viewTextures(p);
    if (this.pos !== p) return;
    this.current = v.left;
    this.currentRight = v.right;
    this.shownLayout = await this.layout(p.chapter);
    this.requestFrame();
    this.updateProgress();
    this.persist();
    this.pipeline.setPosition(p.chapter);
  }

  private async viewTextures(p: Pos): Promise<View> {
    const [left, right] = await Promise.all([
      this.pageTexture(p),
      this.spread ? this.pageTexture({ chapter: p.chapter, page: p.page + 1 }) : null,
    ]);
    return { left, right };
  }

  private async next(p: Pos): Promise<Pos | null> {
    const l = await this.layout(p.chapter);
    const step = this.spread ? 2 : 1;
    if (p.page + step < l.pageCount) return { chapter: p.chapter, page: p.page + step };
    if (p.chapter + 1 < this.book.chapters.length) return { chapter: p.chapter + 1, page: 0 };
    return null;
  }

  private async prev(p: Pos): Promise<Pos | null> {
    if (p.page > 0) return { chapter: p.chapter, page: this.snap(p.page - 1) };
    if (p.chapter > 0) {
      const l = await this.layout(p.chapter - 1);
      return { chapter: p.chapter - 1, page: this.snap(l.pageCount - 1) };
    }
    return null;
  }

  private neighbours: { at: Pos | null; next: Pos | null; prev: Pos | null } = { at: null, next: null, prev: null };
  private neighboursReady: Promise<void> = Promise.resolve();

  private prefetch() {
    const at = this.pos;
    this.neighboursReady = Promise.all([this.next(at), this.prev(at)]).then(([n, p]) => {
      if (at !== this.pos) return;
      this.neighbours = { at, next: n, prev: p };
      if (n) this.viewTextures(n);
      if (p) this.viewTextures(p);
    });
  }

  /** Texture of one page. In a spread, the page after a chapter's last one is blank paper. */
  private pageTexture(p: Pos): Promise<WebGLTexture> {
    const key = `${this.version}:${p.chapter}:${p.page}`;
    this.texLru = this.texLru.filter((k) => k !== key);
    this.texLru.push(key);
    let t = this.textures.get(key);
    if (!t) {
      const version = this.version;
      t = this.layout(p.chapter).then((layout) => this.serial(async () => {
        const tex = this.freeTextures.pop() ?? this.renderer.createTexture();
        if (version !== this.version) return tex;
        const blank = p.page >= layout.pageCount;
        // Spreads follow print convention: book title over the left page, chapter over the right.
        const header = this.spread && p.page % 2 === 0 ? this.book.title : this.book.chapters[p.chapter].title;
        const chrome: PageChrome = blank ? { header: '', footer: '' } : { header, footer: `${p.page + 1} / ${layout.pageCount}` };
        const marks = this.marksFor(layout, p);
        const ok = !blank && await this.hic.capture(layout, p.page, chrome, tex, this.dpr, marks);
        if (!ok) {
          rasterizePage(layout, p.page, chrome, this.scratch, this.dpr, marks);
          this.renderer.upload(tex, this.scratch);
        }
        return tex;
      }));
      this.textures.set(key, t);
      // Current view and both neighbours: 3 pages, or 6 in a spread, plus a little slack.
      while (this.texLru.length > (this.spread ? 12 : 7)) {
        const old = this.texLru.shift()!;
        this.textures.get(old)?.then((tex) => this.freeTextures.push(tex));
        this.textures.delete(old);
      }
    }
    return t;
  }

  /** Layout and capture share one DOM host, so they run one at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private persist() {
    const l = this.layouts.get(this.pos.chapter);
    const { chapter, page } = this.pos;
    l?.then((layout) => {
      const offset = layout.pageStartOffsets[page] ?? 0;
      const atEnd = chapter === this.book.chapters.length - 1 && page >= layout.pageCount - (this.spread ? 2 : 1);
      const progress = atEnd ? 1 : Math.min(1, ((this.chapterStarts[chapter] ?? 0) + offset) / this.totalText);
      savePosition(this.bookId, { chapter, offset, progress });
      markRead(this.bookId);
    });
  }

  // ------------------------------------------------------------------ turning

  private get W() { return window.innerWidth; }
  private get H() { return window.innerHeight; }

  private radiusFor(t: Turn) {
    const pw = this.spread ? this.W / 2 : this.W;
    const rMin = Math.max(14, pw * 0.05), rMax = Math.max(26, pw * 0.13);
    const D = Math.hypot(t.gx - t.fx, t.gy - t.fy);
    const r = Math.min(rMax, rMin + D * 0.07);
    // A spread page is bound at the spine. Tighten the roll as it lands so the fold never
    // passes the spine (that needs R <= remaining / π) and the page settles flat.
    return this.spread ? Math.min(r, Math.max(1.5, Math.abs(t.fx - t.awayX) * 0.25)) : r;
  }

  /** Keeps the grabbed point between its resting place and its turned-away place. */
  private travel(t: Turn, x: number) {
    return clamp(x, Math.min(t.gx, t.awayX), Math.max(t.gx, t.awayX));
  }

  private beginTurn(dir: 1 | -1, gy: number, startX: number, startY: number): Turn | null | 'pending' {
    if (this.neighbours.at !== this.pos) return 'pending';
    const to = dir === 1 ? this.neighbours.next : this.neighbours.prev;
    if (!to) return null;
    document.body.classList.add('hidden-ui');
    this.clearSelection();
    const W = this.W, half = W / 2;
    const cur = this.current, curR = this.currentRight;
    const base = { dir, to, gy, fy: gy, toView: { left: null, right: null }, gain: 1, startX, startY };
    let t: Turn;
    if (!this.spread) {
      const rMax = Math.max(26, W * 0.13);
      const awayX = -W - 2 * rMax - 16;
      if (dir === 1) {
        t = { ...base, gx: W, fx: W, awayX, awayY: gy - this.H * 0.04, startAway: false,
          sheet: { front: cur, back: null, x0: 0, x1: W }, flats: [{ tex: null, x0: 0, x1: W, shadow: true }] };
      } else {
        t = { ...base, gx: W, fx: awayX, awayX, awayY: gy - this.H * 0.04, startAway: true,
          gain: (W - awayX) / Math.max(W * 0.55, W - startX),
          sheet: { front: null, back: null, x0: 0, x1: W }, flats: [{ tex: cur, x0: 0, x1: W, shadow: true }] };
      }
    } else if (dir === 1) {
      // The right page lifts at its outer edge and flips over the spine onto the left.
      t = { ...base, gx: W, fx: W, awayX: 0, awayY: gy, startAway: false,
        sheet: { front: curR, back: null, x0: half, x1: W },
        flats: [{ tex: cur, x0: 0, x1: half, shadow: false }, { tex: null, x0: half, x1: W, shadow: true }] };
    } else {
      t = { ...base, gx: 0, fx: 0, awayX: W, awayY: gy, startAway: false,
        sheet: { front: cur, back: null, x0: 0, x1: half },
        flats: [{ tex: null, x0: 0, x1: half, shadow: true }, { tex: curR, x0: half, x1: W, shadow: false }] };
    }
    const from = this.pos;
    this.viewTextures(to).then((v) => {
      if (this.turn !== t || this.pos !== from) return;
      t.toView = v;
      if (!this.spread) {
        if (dir === 1) t.flats[0].tex = v.left; else t.sheet.front = v.left;
      } else if (dir === 1) {
        t.sheet.back = v.left;       // printed on the back of the turning right page
        t.flats[1].tex = v.right;    // revealed underneath it
      } else {
        t.sheet.back = v.right;
        t.flats[0].tex = v.left;
      }
      this.requestFrame();
    });
    return t;
  }

  private dragTo(t: Turn, x: number, y: number) {
    const H = this.H;
    const dy = clamp(y - t.startY, -H * 0.35, H * 0.35);
    if (t.startAway) {
      t.fx = this.travel(t, t.awayX + (x - t.startX) * t.gain);
      t.fy = t.gy + dy * 0.5;
    } else {
      t.fx = this.travel(t, t.gx + (x - t.startX));
      t.fy = t.gy + dy;
    }
    this.requestFrame();
  }

  private release(t: Turn, vx: number, vy: number) {
    const fvx = vx * (t.startAway ? t.gain : 1);
    const fvy = vy * (t.startAway ? 0.5 : 1);
    const toward = Math.sign(t.awayX - t.gx);
    const away = Math.abs(t.fx - t.gx) / Math.abs(t.awayX - t.gx);   // 0 resting, 1 turned
    const vAway = fvx * toward;                                     // > 0: moving toward turned
    const flick = 280;
    const complete = t.startAway
      ? vAway < -flick || (vAway < flick && 1 - away > 0.32)
      : vAway > flick || (vAway > -flick && away > 0.32);
    this.animateTurn(t, complete, fvx, fvy);
  }

  private animateTurn(t: Turn, complete: boolean, vx: number, vy: number) {
    const toAway = complete !== t.startAway;
    const tx = toAway ? t.awayX : t.gx;
    const ty = toAway ? t.awayY : t.gy;
    const spring = new Spring2D(complete ? 150 : 210, complete ? 24 : 29);
    spring.set(t.fx, t.fy, vx, vy, tx, ty);
    t.anim = { spring, complete, home: toAway ? undefined : { x: t.fx, y: t.fy } };
    this.lastFrame = performance.now();
    this.requestFrame();
  }

  private finishTurn(t: Turn) {
    this.turn = null;
    if (t.anim?.complete) {
      this.show(t.to, t.toView);
    } else {
      this.requestFrame();
    }
  }

  /** Tap or keyboard: run the same physics with a synthetic flick from near the corner. */
  private async autoTurn(dir: 1 | -1) {
    if (this.turn) this.settleNow();
    await this.neighboursReady;
    if (this.turn || this.pointer) return;
    const W = this.W, H = this.H;
    const gy = H * 0.86;
    const t = this.beginTurn(dir, gy, dir === 1 ? W : 0, gy);
    if (t === 'pending') return;
    if (!t) return this.bump();
    this.turn = t;
    if (this.spread) this.animateTurn(t, true, -dir * W * 3.2, -H * 0.3);
    else if (dir === 1) this.animateTurn(t, true, -W * 4.2, -H * 1.1);
    else this.animateTurn(t, true, W * 5.5, -H * 0.6);
  }

  private settleNow() {
    const t = this.turn;
    if (!t) return;
    if (t.anim) {
      t.fx = t.anim.spring.tx;
      t.fy = t.anim.spring.ty;
      this.finishTurn(t);
    } else {
      this.turn = null;
    }
  }

  private bump() {
    toast(this.pos.chapter === 0 && this.pos.page === 0 ? 'Start of book' : 'End of book');
  }

  // ------------------------------------------------------------------ frame loop

  private requestFrame() {
    if (this.frameRequested) return;
    this.frameRequested = true;
    requestAnimationFrame((now) => this.frame(now));
  }

  /** The resting view: one page, or both pages of the spread. */
  private viewFlats(): FlatPage[] {
    const W = this.W;
    return this.spread
      ? [{ tex: this.current, x0: 0, x1: W / 2, shadow: false }, { tex: this.currentRight, x0: W / 2, x1: W, shadow: false }]
      : [{ tex: this.current, x0: 0, x1: W, shadow: false }];
  }

  private frame(now: number) {
    this.frameRequested = false;
    const dt = (now - this.lastFrame) / 1000;
    this.lastFrame = now;
    const t = this.turn;
    let fold: Fold | null = null;
    if (t?.anim) {
      const done = t.anim.spring.step(dt);
      t.fx = this.travel(t, t.anim.spring.x);
      const home = t.anim.home;
      if (home) {
        // Settling flat: y follows x in, so both arrive together. Springing y on its own lets
        // a fast flick bring the edge home while y still lags, and that offset lifts a corner.
        const k = clamp(Math.abs(t.gx - t.fx) / Math.max(1, Math.abs(t.gx - home.x)), 0, 1);
        t.fy = t.gy + (home.y - t.gy) * k;
      } else {
        t.fy = t.anim.spring.y;
      }
      // Finish once the page has effectively landed instead of creeping the last pixels.
      const landed = home ? Math.abs(t.fx - t.gx) <= 0.5 : Math.abs(t.fx - t.awayX) < 3 && Math.abs(t.anim.spring.vx) < 400;
      if (done || landed) { this.finishTurn(t); return; }
      this.requestFrame();
    }
    if (t) {
      // Vertical offset alone must never curl the page; keep the fold within ~56° of vertical.
      const lift = Math.abs(t.gx - t.fx);
      let cap = lift * 1.5;
      if (this.spread) {
        // A bound page cannot fold across the spine: the closer the fold gets to it, the more
        // upright the fold has to be. (Fold tilt across half the page height ≤ its distance.)
        const dist = Math.abs((t.gx + t.fx) / 2 - this.W / 2);
        cap = Math.min(cap, (2 * dist * lift) / this.H);
      }
      const fy = t.gy + clamp(t.fy - t.gy, -cap, cap);
      fold = foldFromDrag(t.gx, t.gy, t.fx, fy, this.radiusFor(t));
    }
    const theme = THEMES[this.settings.theme];
    this.renderer.render({
      flats: t && fold ? t.flats : this.viewFlats(),
      sheet: t && fold ? t.sheet : null,
      fold,
      paper: hexToRgb(theme.paper),
      back: hexToRgb(theme.back),
      dark: this.isDark(),
      spine: this.spread,
    });
  }

  // ------------------------------------------------------------------ input

  private bindInput() {
    const s = this.stage;
    // Long-press selects text here; keep the system menu and native selection out of it.
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    // Any input postpones background question writing, so it never competes with a page turn.
    for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const) {
      window.addEventListener(type, () => this.pipeline.activity(), { passive: true, capture: true });
    }
    s.addEventListener('pointerdown', (e) => {
      if (this.pointer) return;
      s.setPointerCapture(e.pointerId);
      if (this.turn) this.settleNow();
      const p: NonNullable<Reader['pointer']> = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), decided: false, blocked: false };
      this.pointer = p;
      this.tracker.reset();
      this.tracker.add(e.clientX, e.clientY);
      if (this.sel) {
        // Touching the page outside the popup dismisses the selection and nothing else.
        this.clearSelection();
        p.decided = p.blocked = true;
        return;
      }
      if (e.button === 0) p.press = setTimeout(() => this.beginSelection(p), 480);
    });
    s.addEventListener('pointermove', (e) => {
      const p = this.pointer;
      if (!p || p.id !== e.pointerId) return;
      for (const ev of e.getCoalescedEvents?.() ?? [e]) this.tracker.add(ev.clientX, ev.clientY, ev.timeStamp || performance.now());
      if (p.selecting) { this.extendSelection(e.clientX, e.clientY); return; }
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      if (!p.decided) {
        if (Math.hypot(dx, dy) < 8) return;
        clearTimeout(p.press);
        p.decided = true;
        if (Math.abs(dy) > Math.abs(dx) * 1.4) { p.blocked = true; return; }
        const dir: 1 | -1 = dx < 0 ? 1 : -1;
        const t = this.beginTurn(dir, clamp(p.y, this.H * 0.06, this.H * 0.94), p.x, p.y);
        if (!t || t === 'pending') { p.blocked = true; if (!t) this.bump(); return; }
        this.turn = t;
      }
      if (!p.blocked && this.turn) this.dragTo(this.turn, e.clientX, e.clientY);
    });
    const end = (e: PointerEvent) => {
      const p = this.pointer;
      if (!p || p.id !== e.pointerId) return;
      this.pointer = null;
      clearTimeout(p.press);
      if (p.selecting) { this.renderSelection(e.type === 'pointerup'); if (e.type !== 'pointerup') this.clearSelection(); return; }
      if (!p.decided) {
        if (e.type === 'pointerup' && performance.now() - p.t < 450) this.tap(e.clientX, e.clientY);
        return;
      }
      if (this.turn && !this.turn.anim) {
        const v = this.tracker.velocity();
        this.release(this.turn, e.type === 'pointercancel' ? 0 : v.x, e.type === 'pointercancel' ? 0 : v.y);
      }
    };
    s.addEventListener('pointerup', end);
    s.addEventListener('pointercancel', end);
    window.addEventListener('keydown', (e) => {
      if (this.library.isOpen) {
        if (e.key === 'Escape') this.library.hide();
        return;
      }
      if (this.quiz.isOpen) return;
      if (e.key === 'Escape' && this.sel) { this.clearSelection(); return; }
      if ((e.target as HTMLElement)?.closest?.('.sheet')) return;
      if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); this.autoTurn(1); }
      if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); this.autoTurn(-1); }
    });
    window.addEventListener('wheel', throttle((e: WheelEvent) => {
      if (this.library.isOpen || this.quiz.isOpen || (e.target as HTMLElement)?.closest?.('.sheet')) return;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(d) > 4) this.autoTurn(d > 0 ? 1 : -1);
    }, 380), { passive: true });

    // Drag-and-drop import on desktop.
    const drop = document.createElement('div');
    drop.className = 'drop';
    document.body.appendChild(drop);
    window.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('on'); });
    window.addEventListener('dragleave', () => drop.classList.remove('on'));
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('on');
      const f = e.dataTransfer?.files[0];
      if (f) this.importFile(f);
    });
  }

  private tap(x: number, y: number) {
    // Tapping a highlight opens it for editing.
    const hit = this.highlightAt(x, y);
    if (hit) { this.selectAnnotation(hit.a, hit.page); return; }
    const W = this.W;
    if (x > W * 0.7) this.autoTurn(1);
    else if (x < W * 0.3) this.autoTurn(-1);
    else document.body.classList.toggle('hidden-ui');
  }

  async importFile(file: File) {
    try {
      toast('Opening…');
      const book = await loadBook(file);
      if (!book.chapters.length) throw new Error('No readable content found');
      const id = await saveBook(file, book);
      await this.open(book, id);
      this.library.hide();
      toast(book.title);
    } catch (err) {
      console.error(err);
      toast(`Could not open ${file.name}: ${(err as Error).message}`);
    }
  }

  async openStored(id: string) {
    const file = await getFile(id);
    if (!file) throw new Error('Book is no longer stored on this device');
    await this.open(await loadBook(file), id);
    await markOpened(id);
    this.library.hide();
  }

  async openLibrary() {
    this.closeSheets();
    const [books, cards] = await Promise.all([listBooks(), allCards().catch(() => [])]);
    const counts = new Map<string, number>();
    for (const c of cards) if (!c.retired) counts.set(c.bookId, (counts.get(c.bookId) ?? 0) + 1);
    this.library.show(books, counts, await dailyCount().catch(() => 0));
  }

  // ------------------------------------------------------------------ quizzes

  private async genreOf(bookId: string) {
    return bookId === 'sample' ? 'nonfiction' : (await getMeta(bookId))?.genre ?? 'nonfiction';
  }

  /** Recap of the open book, on demand. Explains why when there is nothing to ask yet. */
  async startRecap() {
    this.hideRecapPrompt();
    const cards = await recapCards(this.bookId, this.pos.chapter);
    if (!cards.length) {
      const st = await this.ai.status();
      // Problems with the model point to the Quizzes settings, with a button that opens them.
      const fix = !this.ai.config.enabled ? `Quizzes are off. Turn them on under ${SETTINGS_ICON} › Quizzes.`
        : st.state === 'download' ? `Download a quiz model under ${SETTINGS_ICON} › Quizzes.`
        : st.state === 'unsupported' ? `This device can’t run the chosen model. See ${SETTINGS_ICON} › Quizzes.`
        : '';
      if (fix) toast(fix, { html: true, action: { label: 'Open', run: () => this.openQuizSettings() } });
      else toast(this.pipeline.status ? 'Still writing questions for the chapters you’ve read…' : 'Questions appear once you finish a chapter.');
      return;
    }
    this.quizIsDaily = false;
    this.quiz.open((await this.genreOf(this.bookId)) === 'fiction' ? 'The story so far' : 'Recap', cards);
  }

  /** Opens the settings sheet scrolled to the Quizzes section. */
  private openQuizSettings() {
    this.openSheet('settings');
    // Jump straight there; a smooth scroll fights the sheet's slide-in animation.
    const sheet = this.ui.root.querySelector<HTMLElement>('[data-sheet=settings]')!;
    const panel = sheet.querySelector<HTMLElement>('.ai-panel');
    if (panel) sheet.scrollTop = panel.offsetTop - 8;
  }

  async startDaily() {
    const cards = await dailyCards();
    if (!cards.length) { toast('Nothing due. Come back tomorrow.'); return; }
    this.quizIsDaily = true;
    this.quiz.open('Daily review', cards);
  }

  private answered(card: QuizCard, correct: boolean) {
    updateCard(recordAnswer(card, correct)).catch((err) => console.error(err));
    if (this.quizIsDaily) countReviewed();
  }

  /** Opens the passage a question came from, switching books if needed. */
  private async showCard(card: QuizCard) {
    try {
      if (card.bookId !== this.bookId) {
        if (card.bookId === 'sample') await this.open(sampleBook(), 'sample');
        else await this.openStored(card.bookId);
      }
      this.library.hide();
      await this.goTo(card.chapter, card.start);
    } catch (err) {
      toast(`Could not open the book: ${(err as Error).message}`);
    }
  }

  private recapPrompt?: HTMLElement;

  /** After a break, offer a short recap of the last chapters read. */
  private async offerRecap(bookId: string) {
    const cards = await recapCards(bookId, this.pos.chapter);
    if (cards.length < 3 || bookId !== this.bookId || this.library.isOpen) return;
    const fiction = (await this.genreOf(bookId)) === 'fiction';
    const el = (this.recapPrompt ??= document.createElement('div'));
    el.className = 'recap-prompt';
    el.setAttribute('role', 'dialog');
    el.innerHTML = `
      <div class="recap-text"><b>${fiction ? 'Pick up the story' : 'Quick recap'}</b>
        <span>${cards.length} questions on what you read last time</span></div>
      <button class="recap-later" data-r="later">Not now</button>
      <button class="recap-go" data-r="go">Start</button>`;
    el.onclick = (e) => {
      const r = (e.target as HTMLElement).closest<HTMLElement>('[data-r]')?.dataset.r;
      if (r === 'go') this.startRecap();
      if (r) this.hideRecapPrompt();
    };
    this.root.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
  }

  private hideRecapPrompt() {
    this.recapPrompt?.classList.remove('show');
  }

  // ------------------------------------------------------------------ UI

  private buildUi() {
    const ui = document.createElement('div');
    ui.innerHTML = `
      <div class="bar top">
        <button class="icon-btn" data-act="library" aria-label="Library">${ICONS.book}</button>
        <div class="title"></div>
        <button class="icon-btn" data-act="quiz" aria-label="Quiz me on what I've read">${ICONS.quiz}</button>
        <button class="icon-btn" data-act="bookmark" aria-label="Bookmark this page" aria-pressed="false">${ICONS.bookmark}</button>
        <button class="icon-btn" data-act="toc" aria-label="Contents">${ICONS.toc}</button>
        <button class="icon-btn" data-act="settings" aria-label="Reading settings">Aa</button>
      </div>
      <div class="bar bottom">
        <div class="progress-row"><span class="where"></span><span class="pageno"></span></div>
        <div class="progress-row"><input type="range" min="0" max="0" value="0" aria-label="Page in chapter"></div>
      </div>
      <div class="sheet-backdrop"></div>
      <div class="sheet" data-sheet="settings"><div class="grip" aria-hidden="true"></div><div class="body"></div></div>
      <div class="sheet" data-sheet="toc"><div class="grip" aria-hidden="true"></div>
        <div class="tabs" role="tablist">
          <button role="tab" data-tab="toc">Contents</button>
          <button role="tab" data-tab="highlights">Highlights</button>
          <button role="tab" data-tab="bookmarks">Bookmarks</button>
        </div>
        <div class="toc"></div>
      </div>
      <div class="sheet" data-sheet="note"><div class="grip" aria-hidden="true"></div><div class="body"></div></div>
    `;
    this.root.appendChild(ui);
    // The bars overlay the page, so they stay out of the way until the reader taps the middle.
    document.body.classList.add('hidden-ui');
    const $ = <T extends Element>(sel: string) => ui.querySelector(sel) as T;
    this.ui = { root: ui, title: $('.title'), slider: $('input[type=range]'), where: $('.where'), pageNo: $('.pageno') };
    ui.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest('[data-act]')?.getAttribute('data-act');
      if (act === 'library') this.openLibrary();
      if (act === 'settings') this.openSheet('settings');
      if (act === 'toc') this.openSheet('toc');
      if (act === 'bookmark') this.toggleBookmark();
      if (act === 'quiz') this.startRecap();
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab;
      if (tab) { this.tocTab = tab as Reader['tocTab']; this.renderToc(); }
    });
    $('.sheet-backdrop').addEventListener('click', () => this.closeSheets());
    ui.querySelectorAll<HTMLElement>('.sheet').forEach((sheet) => enableSheetDrag(sheet, $('.sheet-backdrop'), () => this.closeSheets()));
    this.ui.slider.addEventListener('input', () => {
      this.show({ chapter: this.pos.chapter, page: this.snap(+this.ui.slider.value) });
    });
  }

  private openSheet(name: string) {
    if (name === 'settings') this.renderSettings();
    if (name === 'toc') this.renderToc();
    this.ui.root.querySelector(`[data-sheet=${name}]`)!.classList.add('open');
    this.ui.root.querySelector('.sheet-backdrop')!.classList.add('open');
  }

  /** Android back button: closes the topmost open thing. False when nothing was open. */
  back(): boolean {
    if (this.quiz.isOpen) { this.quiz.close(); return true; }
    if (this.ui.root.querySelector('.sheet.open')) { this.closeSheets(); return true; }
    if (this.sel) { this.clearSelection(); return true; }
    if (this.library.isOpen) { this.library.hide(); return true; }
    return false;
  }

  private closeSheets() {
    this.ui.root.querySelectorAll('.sheet.open,.sheet-backdrop.open').forEach((el) => el.classList.remove('open'));
  }

  private renderToc() {
    const sheet = this.ui.root.querySelector('[data-sheet=toc]')!;
    sheet.querySelectorAll<HTMLElement>('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === this.tocTab)));
    const box = sheet.querySelector('.toc')!;
    const chapterTitle = (i: number) => escapeHtml(this.book.chapters[i]?.title ?? '');
    if (this.tocTab === 'toc') {
      box.innerHTML = this.book.toc.map((t, i) =>
        `<a href="#" data-i="${i}" class="d${Math.min(t.depth, 2)} ${t.chapter === this.pos.chapter ? 'current' : ''}">${escapeHtml(t.title)}</a>`).join('');
      box.querySelectorAll<HTMLElement>('a').forEach((a) => a.addEventListener('click', (e) => {
        e.preventDefault();
        this.goTo(this.book.toc[+a.dataset.i!].chapter, 0);
      }));
      return;
    }
    const kind = this.tocTab === 'highlights' ? 'highlight' : 'bookmark';
    const items = this.annotations.filter((a) => a.kind === kind);
    if (!items.length) {
      box.innerHTML = `<p class="toc-empty">${kind === 'highlight'
        ? 'No highlights yet. Press and hold a word to select text.'
        : 'No bookmarks yet. Show the toolbar and tap the bookmark button.'}</p>`;
      return;
    }
    box.innerHTML = items.map((a) => kind === 'highlight'
      ? `<a href="#" data-id="${a.id}" class="ann"><span class="ann-sw" style="background:rgb(${HIGHLIGHT_COLORS[a.color].rgb})"></span>
           <span class="ann-body"><span class="ann-quote">${escapeHtml(a.text)}</span>
           ${a.note ? `<span class="ann-note">${escapeHtml(a.note)}</span>` : ''}
           <small>${chapterTitle(a.chapter)}</small></span></a>`
      : `<a href="#" data-id="${a.id}" class="ann"><span class="ann-body"><span class="ann-quote">${chapterTitle(a.chapter)}</span>
           <small>${escapeHtml(a.text)}…</small></span>
           <span class="ann-pct">${Math.round(this.progressAt(a.chapter, a.start) * 100)}%</span></a>`).join('');
    box.querySelectorAll<HTMLElement>('a').forEach((el) => el.addEventListener('click', (e) => {
      e.preventDefault();
      const a = this.annotations.find((x) => x.id === el.dataset.id);
      if (a) this.goTo(a.chapter, a.start);
    }));
  }

  private async goTo(chapter: number, offset: number) {
    this.closeSheets();
    const l = await this.layout(chapter);
    this.show({ chapter, page: this.snap(l.pageForOffset(offset)) });
  }

  private progressAt(chapter: number, offset: number) {
    return Math.min(1, ((this.chapterStarts[chapter] ?? 0) + offset) / this.totalText);
  }

  // ------------------------------------------------------------------ annotations

  private isDark() {
    return this.settings.theme === 'dark' || this.settings.theme === 'black' || this.settings.theme === 'gray';
  }

  /** Page range [start, next page start) in chapter offsets. */
  private pageSpan(layout: ChapterLayout, page: number): [number, number] {
    const start = page === 0 ? 0 : layout.pageStartOffsets[page] ?? 0;
    const end = page + 1 < layout.pageCount ? layout.pageStartOffsets[page + 1] : Infinity;
    return [start, end];
  }

  private bookmarksOn(layout: ChapterLayout, p: Pos) {
    const [start, end] = this.pageSpan(layout, p.page);
    return this.annotations.filter((a) => a.kind === 'bookmark' && a.chapter === p.chapter && a.start >= start && a.start < end);
  }

  /** Bookmarks on the page on screen, or on either page of the spread. */
  private spreadBookmarks(layout: ChapterLayout) {
    const own = this.bookmarksOn(layout, this.pos);
    return this.spread ? own.concat(this.bookmarksOn(layout, { chapter: this.pos.chapter, page: this.pos.page + 1 })) : own;
  }

  private marksFor(layout: ChapterLayout, p: Pos): PageMarks {
    const dark = this.isDark();
    return {
      highlights: this.annotations
        .filter((a) => a.kind === 'highlight' && a.chapter === p.chapter)
        .map((a) => ({
          rects: layout.rectsFor(p.page, a.start, a.end),
          color: highlightFill(a.color, dark),
          note: a.note ? `rgb(${HIGHLIGHT_COLORS[a.color].rgb})` : null,
        }))
        .filter((h) => h.rects.length > 0),
      bookmark: this.bookmarksOn(layout, p).length > 0,
    };
  }

  /** Re-render cached pages of a chapter after its annotations changed. */
  private async refreshChapter(ch: number) {
    const shown = [this.current, this.currentRight];
    for (const [k, t] of [...this.textures]) {
      if (k.split(':')[1] !== String(ch)) continue;
      this.textures.delete(k);
      this.texLru = this.texLru.filter((x) => x !== k);
      // Textures on screen are recycled only once their replacements are ready.
      t.then((tex) => { if (!shown.includes(tex)) this.freeTextures.push(tex); });
    }
    if (this.pos.chapter === ch) {
      await this.show(this.pos);
      for (const tex of shown) if (tex && tex !== this.current && tex !== this.currentRight) this.freeTextures.push(tex);
    }
    this.updateBookmarkButton();
  }

  private async saveAnnotation(a: Annotation) {
    a.updated = Date.now();
    const i = this.annotations.findIndex((x) => x.id === a.id);
    if (i >= 0) this.annotations[i] = a; else this.annotations.push(a);
    this.annotations.sort((x, y) => x.chapter - y.chapter || x.start - y.start);
    try { await putAnnotation(a); } catch (err) { toast('Could not save'); console.error(err); }
    this.refreshChapter(a.chapter);
  }

  private async dropAnnotation(a: Annotation) {
    this.annotations = this.annotations.filter((x) => x.id !== a.id);
    try { await deleteAnnotation(a.id); } catch (err) { console.error(err); }
    this.refreshChapter(a.chapter);
  }

  private async toggleBookmark() {
    const l = this.shownLayout;
    if (!l) return;
    const existing = this.spreadBookmarks(l);
    if (existing.length) {
      for (const a of existing) await this.dropAnnotation(a);
      toast('Bookmark removed');
      return;
    }
    const start = l.pageStartOffsets[this.pos.page] ?? 0;
    const text = l.text.slice(start, start + 120).replace(/\s+/g, ' ').trim().split(' ').slice(0, 10).join(' ');
    await this.saveAnnotation({
      id: newId(), bookId: this.bookId, kind: 'bookmark', chapter: this.pos.chapter, start, end: start,
      color: 'yellow', text, created: Date.now(), updated: Date.now(),
    });
    toast('Page bookmarked');
  }

  private updateBookmarkButton() {
    const l = this.shownLayout;
    const b = this.ui.root.querySelector<HTMLElement>('[data-act=bookmark]')!;
    const marked = !!l && this.spreadBookmarks(l).length > 0;
    b.innerHTML = marked ? ICONS.bookmarked : ICONS.bookmark;
    b.setAttribute('aria-pressed', String(marked));
    b.setAttribute('aria-label', marked ? 'Remove bookmark' : 'Bookmark this page');
  }

  /** Left edge on screen of a page in the current view. */
  private pageOriginX(page: number) {
    return this.spread && page !== this.pos.page ? this.W / 2 : 0;
  }

  /** Page and content coordinates of a screen point (relative to `page` if given). */
  private toContent(x: number, y: number, page = this.spread && x >= this.W / 2 ? this.pos.page + 1 : this.pos.page) {
    const g = this.shownLayout!.geo;
    return { page, x: x - this.pageOriginX(page) - contentLeft(g, page), y: y - g.contentY };
  }

  private highlightAt(x: number, y: number): { a: Annotation; page: number } | null {
    const l = this.shownLayout;
    if (!l || this.turn) return null;
    const c = this.toContent(x, y);
    const i = l.hitRun(c.page, c.x, c.y);
    if (i < 0) return null;
    const r = l.pages[c.page].text[i];
    const a = this.annotations.find((a) => a.kind === 'highlight' && a.chapter === this.pos.chapter && a.start < r.e && a.end > r.o);
    return a ? { a, page: c.page } : null;
  }

  private beginSelection(p: NonNullable<Reader['pointer']>) {
    const l = this.shownLayout;
    if (this.pointer !== p || p.decided || this.turn || !l) return;
    const c = this.toContent(p.x, p.y);
    const i = l.hitRun(c.page, c.x, c.y);
    if (i < 0) return;
    p.decided = p.blocked = p.selecting = true;
    this.sel = { chapter: this.pos.chapter, page: c.page, layout: l, anchor: i, focus: i, existing: null };
    navigator.vibrate?.(8);
    this.renderSelection(false);
  }

  private extendSelection(x: number, y: number) {
    const sel = this.sel;
    if (!sel) return;
    const c = this.toContent(x, y, sel.page);
    const i = sel.layout.hitRun(sel.page, c.x, c.y, true);
    if (i >= 0 && i !== sel.focus) { sel.focus = i; this.renderSelection(false); }
  }

  private dragHandle(which: 'start' | 'end', x: number, y: number) {
    const sel = this.sel;
    if (!sel) return;
    const c = this.toContent(x, y, sel.page);
    const i = sel.layout.hitRun(sel.page, c.x, c.y, true);
    if (i < 0) return;
    const lo = Math.min(sel.anchor, sel.focus), hi = Math.max(sel.anchor, sel.focus);
    if (which === 'start') { sel.anchor = hi; sel.focus = Math.min(i, hi); } else { sel.anchor = lo; sel.focus = Math.max(i, lo); }
    this.renderSelection(false);
  }

  private selectAnnotation(a: Annotation, page: number) {
    const l = this.shownLayout!;
    const runs = l.pages[page].text;
    const first = runs.findIndex((r) => r.e > a.start);
    let last = -1;
    for (let i = runs.length - 1; i >= 0; i--) if (runs[i].o < a.end) { last = i; break; }
    if (first < 0 || last < first) return;
    this.sel = { chapter: this.pos.chapter, page, layout: l, anchor: first, focus: last, existing: a };
    this.renderSelection(true);
  }

  /** Chapter offsets and text covered by the selection. */
  private selRange() {
    const sel = this.sel!;
    const runs = sel.layout.pages[sel.page].text;
    const lo = runs[Math.min(sel.anchor, sel.focus)], hi = runs[Math.max(sel.anchor, sel.focus)];
    let start = lo.o, end = hi.e;
    // An existing highlight that continues onto other pages keeps its far ends.
    const ex = sel.existing;
    if (ex) {
      if (ex.start < (runs[0]?.o ?? 0) && Math.min(sel.anchor, sel.focus) === 0) start = ex.start;
      if (ex.end > (runs[runs.length - 1]?.e ?? 0) && Math.max(sel.anchor, sel.focus) === runs.length - 1) end = ex.end;
    }
    return { start, end, text: sel.layout.text.slice(start, end).replace(/\s+/g, ' ').trim() };
  }

  private renderSelection(popup: boolean) {
    const sel = this.sel;
    if (!sel) return;
    const { start, end } = this.selRange();
    const g = sel.layout.geo;
    const ox = this.pageOriginX(sel.page) + contentLeft(g, sel.page);
    const rects: Rect[] = sel.layout.rectsFor(sel.page, start, end).map((r) => ({ ...r, x: r.x + ox, y: r.y + g.contentY }));
    this.selUi.show({ rects, existing: sel.existing, popup });
  }

  private clearSelection() {
    this.sel = null;
    this.selUi?.hide();
  }

  private async applyHighlight(color: HighlightColor) {
    if (!this.sel) return;
    const { start, end, text } = this.selRange();
    const ex = this.sel.existing;
    const a: Annotation = ex
      ? { ...ex, start, end, text, color }
      : { id: newId(), bookId: this.bookId, kind: 'highlight', chapter: this.sel.chapter, start, end, color, text, created: Date.now(), updated: Date.now() };
    this.clearSelection();
    await this.saveAnnotation(a);
  }

  private async removeSelected() {
    const ex = this.sel?.existing;
    this.clearSelection();
    if (ex) await this.dropAnnotation(ex);
  }

  private async copySelection() {
    if (!this.sel) return;
    const { text } = this.selRange();
    this.clearSelection();
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copying needs HTTPS or localhost'); }
  }

  /** Opens the note editor for the selection, highlighting it first if needed. */
  private editNote() {
    if (!this.sel) return;
    const { start, end, text } = this.selRange();
    const ex = this.sel.existing;
    const a: Annotation = ex
      ? { ...ex, start, end, text }
      : { id: newId(), bookId: this.bookId, kind: 'highlight', chapter: this.sel.chapter, start, end, color: 'yellow', text, created: Date.now(), updated: Date.now() };
    this.clearSelection();
    const body = this.ui.root.querySelector('[data-sheet=note] .body')!;
    body.innerHTML = `
      <blockquote class="note-quote" style="border-color:rgb(${HIGHLIGHT_COLORS[a.color].rgb})">${escapeHtml(a.text)}</blockquote>
      <textarea class="note-text" rows="4" placeholder="Your note" aria-label="Note">${escapeHtml(a.note ?? '')}</textarea>
      <div class="note-actions">
        ${a.note ? '<button class="note-btn ghost" data-note="clear">Delete note</button>' : ''}
        <span style="flex:1"></span>
        <button class="note-btn ghost" data-note="cancel">Cancel</button>
        <button class="note-btn" data-note="save">Save</button>
      </div>`;
    const ta = body.querySelector<HTMLTextAreaElement>('textarea')!;
    body.querySelectorAll<HTMLElement>('[data-note]').forEach((b) => b.addEventListener('click', () => {
      const act = b.dataset.note;
      this.closeSheets();
      if (act === 'cancel') return;
      const note = act === 'clear' ? '' : ta.value.trim();
      this.saveAnnotation({ ...a, note: note || undefined });
    }));
    this.openSheet('note');
    setTimeout(() => ta.focus(), 250);
  }

  private renderSettings() {
    const s = this.settings;
    const body = this.ui.root.querySelector('[data-sheet=settings] .body')!;
    const seg = (key: string, items: [string, string][], val: string) =>
      `<div class="seg" data-key="${key}">${items.map(([v, l]) => `<button data-v="${v}" class="${v === val ? 'on' : ''}" aria-label="${v}">${l}</button>`).join('')}</div>`;
    body.innerHTML = `
      <div class="row"><div class="fonts">${FONTS.map((f) => `<button data-font="${f.name}" class="${f.name === s.font ? 'on' : ''}" style="font-family:${f.stack}">${f.name}</button>`).join('')}</div></div>
      <div class="row"><label>Size</label><input type="range" data-key="fontSize" min="13" max="34" step="1" value="${s.fontSize}"><output>${s.fontSize}</output></div>
      <div class="row"><label>Line spacing</label><input type="range" data-key="lineHeight" min="1.1" max="2.2" step="0.05" value="${s.lineHeight}"><output>${s.lineHeight.toFixed(2)}</output></div>
      <div class="row"><label>Margins</label><input type="range" data-key="marginX" min="8" max="96" step="2" value="${s.marginX}"><output>${s.marginX}</output></div>
      <div class="row"><label>Max width</label><input type="range" data-key="maxLineWidth" min="360" max="1100" step="20" value="${s.maxLineWidth}"><output>${s.maxLineWidth}</output></div>
      <div class="row"><label>Pages</label>${seg('pages', [['auto', 'Auto'], ['single', 'One'], ['spread', 'Two']], s.pages)}</div>
      <div class="row"><label>Alignment</label>${seg('align', [['left', ICONS.left], ['center', ICONS.center], ['right', ICONS.right], ['justify', ICONS.justify]], s.align)}</div>
      <div class="row"><label>Hyphenation</label><input class="switch" type="checkbox" data-key="hyphenate" ${s.hyphenate ? 'checked' : ''}></div>
      <div class="row"><label>Theme</label><div class="swatches">${(Object.keys(THEMES) as ThemeId[]).map((id) =>
        `<button data-theme="${id}" class="${id === s.theme ? 'on' : ''}" style="background:${THEMES[id].paper};color:${THEMES[id].ink}" aria-label="${THEMES[id].label}">Aa</button>`).join('')}</div></div>
      <div class="row"><label></label><button class="icon-btn" style="width:auto;padding:0 12px;font:500 13px system-ui" data-reset>Reset to defaults</button></div>
      <div class="ai-panel"></div>
      <p class="app-version">Recap Reader ${escapeHtml(__APP_VERSION__)}</p>
    `;
    this.aiPanelOff?.();
    this.aiPanelOff = mountAiPanel(body.querySelector('.ai-panel')!, this.ai);
    // A mouse wheel only scrolls vertically; turn it sideways over the font row.
    const fonts = body.querySelector<HTMLElement>('.fonts')!;
    fonts.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || fonts.scrollWidth <= fonts.clientWidth) return;
      e.preventDefault();
      fonts.scrollBy({ left: e.deltaY, behavior: e.deltaMode === 0 && Math.abs(e.deltaY) < 50 ? 'auto' : 'smooth' });
    }, { passive: false });
    const updateFade = () => {
      fonts.classList.toggle('more-left', fonts.scrollLeft > 2);
      fonts.classList.toggle('more-right', fonts.scrollLeft + fonts.clientWidth < fonts.scrollWidth - 2);
    };
    fonts.addEventListener('scroll', updateFade, { passive: true });
    requestAnimationFrame(() => {
      // Bring the selected font into view sideways only; scrollIntoView would also scroll the sheet.
      const on = fonts.querySelector<HTMLElement>('.on');
      if (on) {
        const f = fonts.getBoundingClientRect(), b = on.getBoundingClientRect();
        if (b.left < f.left || b.right > f.right) fonts.scrollLeft += b.left - f.left - (f.width - b.width) / 2;
      }
      updateFade();
    });
    const relayout = debounce(() => this.relayout(), 220);
    const update = (patch: Partial<Settings>, layoutChange = true) => {
      Object.assign(this.settings, patch);
      saveSettings(this.settings);
      this.applyTheme();
      if (layoutChange) relayout();
    };
    body.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((inp) => inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      (inp.nextElementSibling as HTMLOutputElement).value = inp.dataset.key === 'lineHeight' ? v.toFixed(2) : String(v);
      update({ [inp.dataset.key!]: v } as Partial<Settings>);
    }));
    body.querySelector<HTMLInputElement>('[data-key=hyphenate]')!.addEventListener('change', (e) => update({ hyphenate: (e.target as HTMLInputElement).checked }));
    body.querySelectorAll<HTMLButtonElement>('.seg[data-key] button').forEach((b) => b.addEventListener('click', () => {
      update({ [b.parentElement!.dataset.key!]: b.dataset.v } as Partial<Settings>);
      b.parentElement!.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    }));
    body.querySelectorAll<HTMLButtonElement>('[data-font]').forEach((b) => b.addEventListener('click', () => {
      update({ font: b.dataset.font! });
      body.querySelectorAll('[data-font]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    body.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach((b) => b.addEventListener('click', () => {
      update({ theme: b.dataset.theme as ThemeId });
      body.querySelectorAll('[data-theme]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    body.querySelector('[data-reset]')!.addEventListener('click', () => {
      update({ ...DEFAULTS });
      this.renderSettings();
    });
  }

  private applyTheme() {
    const t = THEMES[this.settings.theme];
    const r = document.documentElement.style;
    r.setProperty('--paper', t.paper);
    r.setProperty('--ui', t.ui);
    r.setProperty('--ui-ink', t.uiInk);
    r.setProperty('--muted', t.muted);
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', t.paper);
    barsForPaper(t.paper);
    rememberPaper(this.settings.theme, t.paper);
  }

  private async updateProgress() {
    const l = await this.layout(this.pos.chapter);
    const ch = this.book.chapters[this.pos.chapter];
    this.ui.where.textContent = `${ch.title}`;
    const n = this.pos.page + 1;
    const pages = this.spread && n < l.pageCount ? `Pages ${n}–${n + 1}` : `Page ${n}`;
    this.ui.pageNo.textContent = `${pages} of ${l.pageCount} · Chapter ${this.pos.chapter + 1}/${this.book.chapters.length}`;
    this.ui.slider.step = this.spread ? '2' : '1';
    this.ui.slider.max = String(this.snap(l.pageCount - 1));
    this.ui.slider.value = String(this.pos.page);
    this.updateBookmarkButton();
  }
}

// ------------------------------------------------------------------ helpers

function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, v)); }

function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout>;
  return (...a: A) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function throttle<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let last = 0;
  return (...a: A) => { const now = performance.now(); if (now - last > ms) { last = now; fn(...a); } };
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

let toastTimer: ReturnType<typeof setTimeout>;
/** Short message at the bottom. `html` must be trusted markup; `action` adds a button. */
function toast(msg: string, opts: { html?: boolean; action?: { label: string; run: () => void } } = {}) {
  let el = document.querySelector<HTMLDivElement>('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  const text = document.createElement('span');
  if (opts.html) text.innerHTML = msg; else text.textContent = msg;
  el.replaceChildren(text);
  if (opts.action) {
    const b = document.createElement('button');
    b.className = 'toast-action';
    b.textContent = opts.action.label;
    const run = opts.action.run;
    b.addEventListener('click', () => { el!.classList.remove('show'); run(); });
    el.appendChild(b);
  }
  el.classList.toggle('has-action', !!opts.action);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el!.classList.remove('show'), opts.action ? 4500 : 1800);
}

/** The settings button as it looks in the toolbar, for use inside messages. */
const SETTINGS_ICON = '<span class="toast-aa" aria-label="Settings">Aa</span>';

// ------------------------------------------------------------------ boot

async function boot() {
  const reader = new Reader(document.getElementById('app')!);
  (window as unknown as { recap: Reader }).recap = reader;
  const wantSample = new URLSearchParams(location.search).has('sample');
  const lastId = wantSample ? null : lastBookId();
  let opened = false;
  if (lastId) {
    try { await reader.openStored(lastId); opened = true; } catch (err) { console.warn('Could not reopen last book', err); }
  }
  if (!opened) {
    await reader.open(sampleBook(), 'sample');
    // Books exist but none is current (e.g. the last one was removed): start in the library.
    if (!wantSample && (await listBooks()).length) await reader.openLibrary();
  }
  onBackButton(() => reader.back());
  // Files and links other apps sent, including the one that launched the app.
  onIncoming((item) => reader.receiveIncoming(item));
  // The Android app ships its files inside the APK, so it needs no offline cache.
  if (import.meta.env.PROD && !isNative && 'serviceWorker' in navigator) navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}

boot();
