# Recap Reader (0.1, Phase 1)

Local-first ebook reader with a WebGL page curl. Phase 1 covers the reading experience: formats,
typography, page turning, library, highlights, notes and bookmarks. Phase 2 adds AI quizzes and spaced repetition.

## Run

```bash
npm install
npm run dev          # http://localhost:5173, also exposed on your LAN for phone testing
npm run build        # type-check + production build into dist/
```

Phone testing over plain `http://<lan-ip>` works, but service workers (offline install) need
HTTPS or localhost. Use `npm run build && npx vite preview --host` behind an HTTPS tunnel, or
Chrome's `chrome://flags/#unsafely-treat-insecure-origin-as-secure`.

## HTML-in-Canvas

Chrome's HTML-in-Canvas API is in origin trial. To use it for real users, register for the
trial and paste the token into the `<meta http-equiv="origin-trial">` tag in `index.html`.
Locally you can enable `chrome://flags/#canvas-draw-element`. Everywhere else (Safari, Firefox,
iOS) the reader automatically uses the canvas `fillText` rasterizer, which produces the same page.
Append `?raster=text` to the URL to force the fallback for comparison.

## Controls

- Drag from anywhere toward the left to turn forward; toward the right to turn back.
- Wide landscape screens (tablets, desktop windows at least 900 px wide) show two-page spreads; the facing page
  flips over the spine. Settings → Pages forces one or two pages.
  The grabbed edge follows your finger; release velocity decides whether the page completes.
- Tap the right or left third to turn; tap the middle to show the toolbar.
- Press and hold a word to select it; keep dragging to extend, or drag the handles afterwards. The popup
  highlights in one of four colours, adds a note, or copies the text. Tap a highlight to recolour, annotate or remove it.
- The bookmark button in the toolbar bookmarks the current page (a ribbon appears on it). Contents lists chapters,
  highlights and bookmarks in tabs.
- The book button in the toolbar opens the library: add books, switch between them, or remove one from its ⋯ menu.
  Files can also be dropped onto the window.
- Arrow keys, Page Up/Down, Space and the mouse wheel also turn pages.
- `?sample` opens the built-in sample instead of the last book.

## Layout

| File | Purpose |
| --- | --- |
| `src/zip.ts` | Dependency-free ZIP reader (DecompressionStream) |
| `src/book.ts` | EPUB 2/3, HTML and TXT loaders, sanitizing, TOC |
| `src/layout.ts` | CSS-column pagination, word-box extraction, fillText rasterizer |
| `src/htmlcanvas.ts` | HTML-in-Canvas adapter covering Chrome <150, 150-154 and 155+ |
| `src/curl.ts` | WebGL2 cylinder curl, lighting, shadows, fold solver |
| `src/gesture.ts` | Velocity tracker and 2D spring |
| `src/store.ts` | IndexedDB book files, metadata (title, author, cover) and annotations; reading position and progress |
| `src/selection.ts` | Selection overlay, handles and highlight popup |
| `src/library.ts` | Library screen: cover grid, progress, add and remove books |
| `src/settings.ts` | Fonts, themes, typography settings |
| `src/main.ts` | Reader state, page cache, input, UI |

## Next

Phase 2: quiz engine. FSRS scheduling, per-chapter background question generation (OpenAI-compatible
local endpoint, Chrome's built-in Gemini Nano where available, or WebLLM), LLM fiction/non-fiction
classification, recap quizzes and a daily review queue.
