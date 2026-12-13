// Downloads a story through the story browser.
//
// The reader drives the loop and the pacing (the browser view is hidden most of the time, and timers in
// hidden pages get throttled); the page only answers for the chapters it is asked for (capture-page.ts):
// one per request on fanfiction.net, a batch from one whole-work request on AO3. Requests that reach the
// site are spaced like a person reading, a few seconds apart.
//
// When Cloudflare answers with its check instead of a chapter, the browser loads that page and shows it to
// the person; once they have solved it the same chapter is asked for again.

import { captureScript } from './capture-page';
import { storyBookId, type StoryChapter, type StoryInfo, type StoryMessage, type StorySite } from './story';

/** Time between requests that reach the site. */
export const PACE_MS = 2500;
/** Chapters saved together after the first (each save rewrites the story file). */
const BATCH = 5;
const REPLY_TIMEOUT_MS = 60_000;

export interface CaptureBrowser {
  /** Runs a script in the page in the browser. */
  evaluate<T>(script: string): Promise<T>;
  /** Loads `url` in the browser and resolves once no Cloudflare check is pending (rejects if abandoned). */
  solve(url: string): Promise<void>;
}

export interface CaptureHost {
  browser: CaptureBrowser;
  /** Chapters of the story already stored. */
  storedChapters(site: StorySite, storyId: string): Promise<number>;
  /** Saves fetched chapters (and the latest info). `open` opens the story in the reader. */
  save(info: StoryInfo, chapters: Map<number, StoryChapter>, open: boolean): Promise<void>;
  /** Progress, shown in the browser's banner; `notify` also tells the reader. */
  status(text: string, notify: boolean): void;
  /** The download stopped. `outline` describes a page that could not be read. */
  failed(text: string, outline?: string): void;
}

export interface CaptureResult {
  /** New chapters saved. */
  added: number;
  /** Why the download stopped early, if it did. */
  error?: string;
  /** It was cancelled (or replaced by another download). */
  cancelled?: boolean;
}

export class StoryCapture {
  private run = 0;
  private nextReq = 1;
  private pending = new Map<number, (m: StoryMessage) => void>();
  /** Book id ("ffn:1234") of the story being downloaded, if any. */
  downloading: string | null = null;

  constructor(private host: CaptureHost) {}

  /** A reply from the page (already checked by parseStoryMessage). */
  receive(msg: StoryMessage) {
    const f = this.pending.get(msg.req);
    if (f) { this.pending.delete(msg.req); f(msg); }
  }

  /** Stops the download in progress after its current request. */
  cancel() {
    this.run++;
    this.downloading = null;
  }

  /**
   * Downloads the story's chapters that are not stored yet, starting with the last stored one (to learn
   * how many there are now). `open` opens the story as soon as there is something to read. `quiet` (an
   * update check going through many stories) reports neither the result nor a failure to the host, only
   * in the returned result; a Cloudflare check is still shown, since nothing goes on without it.
   */
  async start(site: StorySite, storyId: string, open: boolean, quiet = false): Promise<CaptureResult> {
    const run = ++this.run;
    this.downloading = storyBookId(site, storyId);
    const live = () => run === this.run;
    let added = 0;
    const fail = (text: string, outline?: string): CaptureResult => {
      if (!quiet) this.host.failed(text, outline);
      return { added, error: text };
    };
    try {
      const stored = await this.host.storedChapters(site, storyId);
      let i = Math.max(0, stored - 1);
      let info: StoryInfo | undefined;
      let batch = new Map<number, StoryChapter>();
      let saves = 0;
      // The first request of a download, and the first after the page reloaded, reads the site afresh.
      let fresh = true;
      for (;;) {
        if (!live()) return { added, cancelled: true };
        this.host.status(`Downloading chapter ${i + 1}${info ? ` of ${info.chapterCount}` : ''}…`, false);
        const reply = await this.request(site, storyId, i, fresh);
        if (!live()) return { added, cancelled: true };
        if (reply.type === 'challenge') {
          this.host.status('Cloudflare is checking this browser. Complete the check to continue.', false);
          await this.host.browser.solve(reply.url);
          fresh = true;
          continue;
        }
        if (reply.type === 'error') return fail(`Could not read chapter ${i + 1}: ${reply.message}`, reply.outline);
        fresh = false;
        if (reply.info.site !== site || reply.info.storyId !== storyId || reply.chapters.some((c, k) => c.index !== i + k)) {
          throw new Error('The page answered for another chapter');
        }
        info = reply.info;
        for (const c of reply.chapters) {
          if (c.index >= stored) { batch.set(c.index, { title: c.title, html: c.html }); added++; }
        }
        i += reply.chapters.length;
        const more = reply.chapters.length > 0 && (i < info.chapterCount || reply.hasNext);
        if (saves === 0 || batch.size >= BATCH || !more) {
          await this.host.save(info, batch, saves === 0 && open);
          saves++;
          batch = new Map();
        }
        if (!more) break;
        // Space requests that reach the site like a person reading; chapters the page already has need no wait.
        if (reply.fetched) await new Promise((r) => setTimeout(r, PACE_MS));
      }
      this.host.status(added ? `Downloaded ${added} chapter${added === 1 ? '' : 's'}` : 'No new chapters', !quiet);
      return { added };
    } catch (err) {
      if (!live()) return { added, cancelled: true };
      return fail(`Download stopped: ${(err as Error).message}`);
    } finally {
      if (live()) this.downloading = null;
    }
  }

  /** Asks the page for chapters from `index`; retries once if the page does not answer (e.g. it was navigating). */
  private async request(site: StorySite, storyId: string, index: number, fresh: boolean, attempt = 0): Promise<StoryMessage> {
    const req = this.nextReq++;
    const reply = new Promise<StoryMessage | null>((resolve) => {
      this.pending.set(req, resolve);
      setTimeout(() => { if (this.pending.delete(req)) resolve(null); }, REPLY_TIMEOUT_MS);
    });
    try {
      await this.host.browser.evaluate<boolean>(captureScript(site, req, storyId, index, fresh));
    } catch (err) {
      this.pending.delete(req);
      throw err;
    }
    const r = await reply;
    if (r) return r;
    if (attempt < 1) return this.request(site, storyId, index, fresh, attempt + 1);
    throw new Error('The page did not answer');
  }
}
