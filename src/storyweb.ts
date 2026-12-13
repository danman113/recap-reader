// The story-site browser of the Android app (android/.../StoryWebPlugin.java): a real WebView over
// the reader, where the person browses fanfiction.net and solves Cloudflare's check themselves.
// The reader runs scripts inside it, so requests carry the cookies that view earned.
//
// Captcha forwarding: whenever a page in the view turns out to be Cloudflare's check, the view is
// shown with a banner, even if it was working hidden in the background. Once a normal page loads
// again, the banner goes and a background view hides itself again.

import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNative } from './native';

export const FFN_ORIGINS = ['https://www.fanfiction.net', 'https://m.fanfiction.net'];

interface StoryWebPlugin {
  open(o: { url: string; origins: string[]; visible?: boolean }): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
  destroy(): Promise<void>;
  load(o: { url: string }): Promise<void>;
  /** `result` is the JSON encoding of the script's value. Promises are not awaited. */
  evaluate(o: { script: string }): Promise<{ result: string }>;
  setScript(o: { script?: string }): Promise<void>;
  setAction(o: { label?: string }): Promise<void>;
  setBanner(o: { text?: string }): Promise<void>;
  copy(o: { text: string }): Promise<void>;
  addListener(e: 'pageStarted', f: (ev: { url: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'pageLoaded', f: (ev: { url: string; title: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'loadError', f: (ev: { url: string; description: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'message', f: (ev: { data: string; origin: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'action' | 'closed', f: () => void): Promise<PluginListenerHandle>;
}

const StoryWeb = registerPlugin<StoryWebPlugin>('StoryWeb');

/** The story browser can only exist in the Android app. */
export const canBrowseStories = isNative;

const CHALLENGE_BANNER = 'Cloudflare is checking this browser. Complete the check below to continue.';

export interface StoryBrowserEvents {
  /** A normal (non-challenge) page finished loading. */
  page?(url: string, title: string): void;
  /** The top bar's action button was tapped. */
  action?(): void;
  /** A message a page posted with `recapBridge.postMessage`. Untrusted content. */
  message?(data: string, origin: string): void;
  /** The person closed the view (Close or back on the first page). */
  closed?(): void;
}

export class StoryBrowser {
  /** The person is browsing (true), as opposed to work running in a hidden view. */
  private browsing = false;
  private challenge = false;
  private ready?: Promise<void>;
  private waiters: { resolve(): void; reject(e: Error): void }[] = [];
  /** Waiting for the next page load to finish (resolve) or fail (reject). */
  private loadWaiters: { resolve(): void; reject(e: Error): void }[] = [];
  url = '';

  constructor(private origins: string[], private on: StoryBrowserEvents = {}) {}

  /** Opens the view on `url` for the person to browse. */
  async browse(url: string) {
    await this.listen();
    this.browsing = true;
    await StoryWeb.open({ url, origins: this.origins, visible: true });
  }

  /** Loads `url` in a hidden view (it shows itself only if Cloudflare asks for a check). */
  async background(url: string) {
    await this.listen();
    this.browsing = false;
    await StoryWeb.open({ url, origins: this.origins, visible: false });
  }

  /** Runs `script` in the current page and returns its value. */
  async evaluate<T>(script: string): Promise<T> {
    const { result } = await StoryWeb.evaluate({ script });
    return JSON.parse(result) as T;
  }

  setAction(label?: string) { return StoryWeb.setAction({ label }); }
  setBanner(text?: string) { return StoryWeb.setBanner({ text }); }
  setScript(script?: string) { return StoryWeb.setScript({ script }); }
  load(url: string) { return StoryWeb.load({ url }); }
  show() { return StoryWeb.show(); }
  copy(text: string) { return StoryWeb.copy({ text }); }

  /**
   * Loads `url` and resolves once it has loaded with no Cloudflare check pending. If it turns out to be
   * the check, the view shows itself and this waits for the person to solve it (rejects if they close
   * the view instead).
   */
  async solve(url: string) {
    const loaded = this.nextLoad();
    await StoryWeb.load({ url });
    await loaded;
    await this.untilClear();
  }

  /**
   * Loads `url` in the hidden view (creating it if needed) and resolves once it has loaded with no
   * Cloudflare check pending, so scripts can run on that site. Background work starts with this.
   */
  async visit(url: string) {
    const loaded = this.nextLoad();
    await this.background(url);
    await loaded;
    await this.untilClear();
  }

  /** True while the person is browsing in the view. */
  get isBrowsing() { return this.browsing; }

  private nextLoad() {
    return new Promise<void>((resolve, reject) => {
      const w = { resolve, reject };
      this.loadWaiters.push(w);
      setTimeout(() => {
        const i = this.loadWaiters.indexOf(w);
        if (i >= 0) { this.loadWaiters.splice(i, 1); reject(new Error('The site did not load')); }
      }, 45_000);
    });
  }

  async close() {
    this.browsing = false;
    await StoryWeb.hide();
  }

  /** True while the view shows Cloudflare's check. */
  get challenged() { return this.challenge; }

  /**
   * Resolves once no check is pending: at once, or after the person has solved it. Rejects if they
   * close the view instead. Background work awaits this before going on.
   */
  untilClear(): Promise<void> {
    if (!this.challenge) return Promise.resolve();
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  private listen() {
    this.ready ??= (async () => {
      await StoryWeb.addListener('pageLoaded', (ev) => { this.pageLoaded(ev.url, ev.title); });
      await StoryWeb.addListener('loadError', (ev) => {
        for (const w of this.loadWaiters.splice(0)) w.reject(new Error(`Could not load the site (${ev.description})`));
      });
      await StoryWeb.addListener('message', (ev) => this.on.message?.(ev.data, ev.origin));
      await StoryWeb.addListener('action', () => this.on.action?.());
      await StoryWeb.addListener('closed', () => this.closed());
    })();
    return this.ready;
  }

  private async pageLoaded(url: string, title: string) {
    this.url = url;
    const isChallenge = await this.isChallengePage(url, title);
    if (isChallenge && !this.challenge) {
      this.challenge = true;
      await StoryWeb.setBanner({ text: CHALLENGE_BANNER });
      await StoryWeb.show();
    } else if (!isChallenge && this.challenge) {
      this.challenge = false;
      await StoryWeb.setBanner({});
      if (!this.browsing) await StoryWeb.hide();
      for (const w of this.waiters.splice(0)) w.resolve();
    }
    if (!isChallenge) this.on.page?.(url, title);
    for (const w of this.loadWaiters.splice(0)) w.resolve();
  }

  private closed() {
    this.browsing = false;
    if (this.challenge) {
      this.challenge = false;
      StoryWeb.setBanner({});
      for (const w of this.waiters.splice(0)) w.reject(new Error('The Cloudflare check was not completed'));
    }
    this.on.closed?.();
  }

  private async isChallengePage(url: string, title: string) {
    if (/^just a moment/i.test(title)) return true;
    try {
      if (/(^|\.)cloudflare\.com$/.test(new URL(url).hostname)) return true;
      // Set only by the challenge page. (Cloudflare also puts /cdn-cgi/challenge-platform/ scripts on
      // ordinary pages, so those prove nothing.)
      return await this.evaluate<boolean>("typeof window._cf_chl_opt !== 'undefined'");
    } catch {
      return false;
    }
  }
}
