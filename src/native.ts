// Glue for the Capacitor Android shell. Everything here is a no-op in the browser build.

import { Capacitor, SystemBars, SystemBarsStyle, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export const isNative = Capacitor.isNativePlatform();

/** Something another app handed over (AppShellPlugin.java). A file is a copy in the app's cache. */
type Queued =
  | { kind: 'file'; path: string; name: string; type: string }
  | { kind: 'text'; text: string }
  | { kind: 'error'; message: string };

interface ShellPlugin {
  setPaper(o: { theme: string; color: string }): Promise<void>;
  takeIncoming(): Promise<{ items: Queued[] }>;
  discard(o: { path: string }): Promise<void>;
  addListener(e: 'incoming', f: () => void): Promise<PluginListenerHandle>;
}

const Shell = registerPlugin<ShellPlugin>('Shell');

export type Incoming = { kind: 'file'; file: File } | { kind: 'text'; text: string } | { kind: 'error'; message: string };

/**
 * Calls `handle` with each file or link other apps send to the app ("Open with", Share, a tapped story
 * link), one at a time, in the order they arrived: first whatever launched the app, then anything later.
 */
export async function onIncoming(handle: (item: Incoming) => Promise<void>) {
  if (!isNative) return;
  let busy = Promise.resolve();
  const drain = () => {
    busy = busy.then(async () => {
      const { items } = await Shell.takeIncoming();
      for (const q of items) {
        try {
          await handle(q.kind === 'file' ? { kind: 'file', file: await readCopy(q) } : q);
        } catch (err) {
          console.error('[incoming]', err);
          await handle({ kind: 'error', message: `Could not open ${q.kind === 'file' ? q.name : 'that'}: ${(err as Error).message}` }).catch(() => {});
        }
      }
    }).catch((err) => console.error('[incoming]', err));
  };
  await Shell.addListener('incoming', drain);
  drain();
}

/** Reads a copied file through the app's local server, then deletes the copy. */
async function readCopy(q: { path: string; name: string; type: string }): Promise<File> {
  try {
    const res = await fetch(Capacitor.convertFileSrc(`file://${q.path}`));
    if (!res.ok) throw new Error(`read failed (${res.status})`);
    return new File([await res.blob()], q.name, { type: q.type });
  } finally {
    Shell.discard({ path: q.path }).catch(() => {});
  }
}

/** Remembers the reader's theme so the next launch starts in its paper colour, not a light screen. */
export function rememberPaper(theme: string, paper: string) {
  if (!isNative) return;
  Shell.setPaper({ theme, color: paper }).catch(() => {});
}

/**
 * Routes the Android back button to `back`, which closes the topmost open thing and returns true.
 * When nothing is open the app goes to the background instead of exiting, like a browser tab would
 * keep its place.
 */
export async function onBackButton(back: () => boolean) {
  if (!isNative) return;
  const { App } = await import('@capacitor/app');
  await App.addListener('backButton', () => {
    if (!back()) App.minimizeApp();
  });
}

/** Status and navigation bar icons that stay readable on the reader's paper colour (`#rrggbb`). */
export async function barsForPaper(paper: string) {
  if (!isNative) return;
  const n = parseInt(paper.slice(1), 16);
  const luma = 0.2126 * (n >> 16 & 255) + 0.7152 * (n >> 8 & 255) + 0.0722 * (n & 255);
  // LIGHT means a light background, i.e. dark icons.
  await SystemBars.setStyle({ style: luma > 140 ? SystemBarsStyle.Light : SystemBarsStyle.Dark }).catch(() => {});
}
