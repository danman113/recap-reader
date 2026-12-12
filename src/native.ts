// Glue for the Capacitor Android shell. Everything here is a no-op in the browser build.

import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';

export const isNative = Capacitor.isNativePlatform();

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
