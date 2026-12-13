import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { DEFAULTS, THEMES } from './src/settings';

/** "0.1.0 · 423ac32": package version and commit, shown in the settings sheet. */
function appVersion() {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  try {
    const sha = execSync('git describe --always --dirty --abbrev=7', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return `${version} · ${sha}`;
  } catch {
    return version;
  }
}

/**
 * Paints the page in the saved theme's paper colour before the app's script has loaded, so opening the
 * app in a dark theme doesn't flash the default light paper first.
 */
function launchPaper(): Plugin {
  const papers = Object.fromEntries(Object.entries(THEMES).map(([id, t]) => [id, t.paper]));
  const script = `<script>try{var p=${JSON.stringify(papers)}[JSON.parse(localStorage.getItem('leaf.settings')||'{}').theme||${JSON.stringify(DEFAULTS.theme)}];if(p){document.documentElement.style.setProperty('--paper',p);document.querySelector('meta[name=theme-color]').setAttribute('content',p)}}catch(e){}</script>`;
  return {
    name: 'launch-paper',
    transformIndexHtml: (html) => html.replace('<!-- launch-paper -->', script),
  };
}

export default defineConfig({
  // Relative asset URLs, so the build works at any path (GitHub Pages serves it under /recap-reader/).
  base: './',
  server: { host: true },
  build: { target: 'es2022' },
  // The WebLLM worker imports a large, code-split library.
  worker: { format: 'es' },
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  plugins: [launchPaper()],
});
