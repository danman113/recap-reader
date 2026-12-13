export type Align = 'left' | 'center' | 'right' | 'justify';
export type ThemeId = 'light' | 'sepia' | 'gray' | 'dark' | 'black';
/** Pages on screen: two-page spreads in wide landscape (auto), or always one or two. */
export type PageLayout = 'auto' | 'single' | 'spread';

export interface Settings {
  font: string;
  fontSize: number;      // px
  lineHeight: number;    // unitless
  align: Align;
  hyphenate: boolean;
  marginX: number;       // px, minimum side margin
  maxLineWidth: number;  // px, caps the text column on wide screens
  theme: ThemeId;
  pages: PageLayout;
  /** Version of the saved settings, for migrations (see loadSettings). */
  v?: number;
}

export interface Theme {
  label: string;
  paper: string;
  ink: string;
  muted: string;
  /** Color of the reverse side of a turning page. */
  back: string;
  ui: string;
  uiInk: string;
}

/** Paper colours are repeated in android/app/src/main/res/values/paper.xml (the launch screen). */
export const THEMES: Record<ThemeId, Theme> = {
  light: { label: 'Light', paper: '#fbfaf7', ink: '#1d1d1b', muted: '#8b8880', back: '#f0eee8', ui: '#ffffff', uiInk: '#1d1d1b' },
  sepia: { label: 'Sepia', paper: '#f4ecd8', ink: '#3b2f22', muted: '#9a8a70', back: '#e9dfc6', ui: '#fbf5e6', uiInk: '#3b2f22' },
  gray:  { label: 'Gray',  paper: '#5a5d61', ink: '#e8e6e1', muted: '#a9aaa8', back: '#505357', ui: '#4a4d51', uiInk: '#f0eee9' },
  dark:  { label: 'Dark',  paper: '#1e1f21', ink: '#d6d3cc', muted: '#7d7b76', back: '#2a2b2e', ui: '#2a2b2e', uiInk: '#e6e3dc' },
  black: { label: 'Black', paper: '#000000', ink: '#c9c6bf', muted: '#6c6a66', back: '#141414', ui: '#111111', uiInk: '#d8d5ce' },
};

/** Google Fonts offered in the reader. `css` is the css2 family query. */
export const FONTS: { name: string; css: string; stack: string }[] = [
  { name: 'Literata', css: 'Literata:ital,opsz,wght@0,7..72,400;0,7..72,700;1,7..72,400', stack: "'Literata', Georgia, serif" },
  { name: 'Lora', css: 'Lora:ital,wght@0,400;0,700;1,400', stack: "'Lora', Georgia, serif" },
  { name: 'EB Garamond', css: 'EB+Garamond:ital,wght@0,400;0,700;1,400', stack: "'EB Garamond', Garamond, serif" },
  { name: 'Source Serif 4', css: 'Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,700;1,8..60,400', stack: "'Source Serif 4', Georgia, serif" },
  { name: 'Merriweather', css: 'Merriweather:ital,wght@0,400;0,700;1,400', stack: "'Merriweather', Georgia, serif" },
  { name: 'Atkinson Hyperlegible', css: 'Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400', stack: "'Atkinson Hyperlegible', system-ui, sans-serif" },
  { name: 'Inter', css: 'Inter:ital,opsz,wght@0,14..32,400;0,14..32,700;1,14..32,400', stack: "'Inter', system-ui, sans-serif" },
  { name: 'Lexend', css: 'Lexend:wght@400;700', stack: "'Lexend', system-ui, sans-serif" },
];

export const DEFAULTS: Settings = {
  font: 'Literata',
  fontSize: 19,
  lineHeight: 1.55,
  align: 'left',
  hyphenate: true,
  marginX: 28,
  maxLineWidth: 680,
  theme: 'sepia',
  pages: 'auto',
  v: 2,
};

const KEY = 'leaf.settings';   // original app name, kept so saved settings survive

export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    // Text was justified by default before version 2, and every save stored the whole object, so a
    // saved 'justify' usually means the old default rather than a choice: move it to the new default.
    if (!saved.v && saved.align === 'justify') delete saved.align;
    return { ...DEFAULTS, ...saved, v: DEFAULTS.v };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function fontStack(name: string) {
  return FONTS.find((f) => f.name === name)?.stack ?? 'Georgia, serif';
}

const loaded = new Set<string>();

/** Inject the Google Fonts stylesheet and wait until the faces are usable (canvas needs them loaded). */
export async function ensureFont(name: string, sizePx: number) {
  const f = FONTS.find((x) => x.name === name);
  if (!f) return;
  if (!loaded.has(name)) {
    loaded.add(name);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${f.css}&display=block`;
    const ready = new Promise((r) => { link.onload = r; link.onerror = r; });
    document.head.appendChild(link);
    await ready;
  }
  const fam = `'${f.name}'`;
  await Promise.race([
    Promise.all([
      document.fonts.load(`400 ${sizePx}px ${fam}`),
      document.fonts.load(`700 ${sizePx}px ${fam}`),
      document.fonts.load(`italic 400 ${sizePx}px ${fam}`),
    ]),
    new Promise((r) => setTimeout(r, 4000)),
  ]).catch(() => {});
}
