# Recap Reader

Local-first ebook reader with a WebGL page curl and an on-device reading tutor. Phase 1 is the reading
experience (formats, typography, page turning, library, highlights, notes, bookmarks). Phase 2 writes
multiple-choice questions about what you have read, with a model that runs on your device, and brings them
back with spaced repetition so you remember the book.

## Run

```bash
npm install
npm run dev          # http://localhost:5173, also exposed on your LAN for phone testing
npm run build        # type-check + production build into dist/
```

Phone testing over plain `http://<lan-ip>` works, but service workers (offline install) need
HTTPS or localhost. Use `npm run build && npx vite preview --host` behind an HTTPS tunnel, or
Chrome's `chrome://flags/#unsafely-treat-insecure-origin-as-secure`.

## Quizzes

- **Models (Settings → Quizzes):** Chrome's built-in Gemini Nano (desktop Chrome 148+) or WebLLM (open models
  on WebGPU, including phones; one-time download of 2–3.4 GB, cached by the browser). Auto prefers Gemini Nano.
  Nothing you read leaves the device. WebGPU needs HTTPS or localhost.
- **When questions are written:** in the background, only while the app is open and you have stopped touching
  the screen for a moment, for chapters before the one you are reading (never spoilers). Recent chapters
  first, then earlier ones. Highlighted passages get priority. Each question keeps a quote from the book;
  "Show in book" jumps to it.
- **Fiction vs non-fiction:** the model classifies each book; correct it from the book's ⋯ menu in the library.
- **Fiction:** reopening a novel after 8+ hours offers a short recap of the last chapters read.
- **Non-fiction:** FSRS spaced repetition. Daily review across books (library → Review, up to 20 a day).
  Cards retire once their stability passes 180 days.
- The lightbulb in the toolbar starts a recap of the open book any time.
- `?ai=mock` swaps in a fake model for development and automated tests.

## Deploying

Pushing to `main` builds and deploys to GitHub Pages (`.github/workflows/deploy.yml`; enable Pages with
source "GitHub Actions"). The build uses relative paths, so it works under `/recap-reader/` or any other path.

## Android app (private use)

A Capacitor shell around the same build (`capacitor.config.ts`, `android/`). It needs JDK 21 and the
Android SDK in `~/Android/Sdk` (platform 36, build-tools 36), and `android/local.properties` pointing at it
(`sdk.dir=/home/<you>/Android/Sdk`, not committed).

```bash
npm run android:apk      # web build + cap sync + gradle → android/app/build/outputs/apk/debug/app-debug.apk
npm run android:release  # the same, release build → android/app/build/outputs/apk/release/app-release.apk
```

Both builds are signed with the same key, so either installs over the other. The release build is smaller and
can't be inspected from `chrome://inspect`. The version comes from git: `versionCode` is the number of
commits (Android refuses to install a lower one over a higher one), and `versionName` is `package.json`'s
version plus the commit, with `-dirty` for uncommitted changes. The settings sheet shows the same.

The build signs with the app's own key, named in `android/keystore.properties` (not in git):

```properties
storeFile=/home/<you>/.android/recap-reader.keystore
storePassword=android
keyAlias=androiddebugkey
keyPassword=android
```

Keep a backup of that key file somewhere other than this machine. Android only installs an update signed
with the same key as the installed app; the alternative is uninstalling, which deletes the app's library.
The build stops if the key is missing rather than signing with a new one. (The current key is a copy of the
debug key the first APKs were signed with, so those installs keep updating.)

Build in WSL, install from Windows: WSL has no USB passthrough, so use the Windows `adb.exe`
(`adb.exe install -r android\app\build\outputs\apk\debug\app-debug.apk`). The back button closes the quiz,
sheets, selection and library in turn, then sends the app to the background. The app registers no service
worker; its files are inside the APK.

The globe in the library opens fanfiction.net or Archive of Our Own in a second WebView (`StoryWebPlugin.java`, `src/storyweb.ts`).
You browse there and solve Cloudflare's check yourself; the reader then runs scripts inside that view, so
its requests carry the cookies the view earned. If a page in the view (even a hidden one) turns out to be the
check, the view comes forward with a banner and hides again once it is solved. Pages can message the reader
only from the allowed origins.

On a story page, **Download** saves the story. The reader asks the page for one chapter at a time, about
2.5 s apart (`src/capture.ts`); the page fetches that chapter's raw HTML from its own origin and reads it
without running it (`src/capture-page.ts`), so the ad scripts that rewrite words on the live page never touch
the book. It reads both the desktop (`www.`) and mobile (`m.`) layouts. The story opens after the first
chapter and the browser hides while the rest download. Downloading a story that is already saved fetches
only new chapters. A Cloudflare check mid-download brings the browser back to solve it, then carries on. If
a page can't be read, "Copy details" copies an outline of its structure for diagnosis.

On AO3 the page fetches the whole work in one request (`?view_full_work=true&view_adult=true`) and hands it
over a batch of chapters at a time, with no wait between batches; chapter notes and the "Chapter Text"
heading are left out. Works for registered users need you to log in to AO3 in the browser first. AO3's
"Retry later" rate limit stops the download with a message.

The app draws edge to edge, so pages keep the status and navigation bars, and in landscape the camera cutout,
clear: Capacitor reports them as `--safe-area-inset-*` CSS variables, which `--safe-top`/`-bottom`/`-left`/`-right`
in `style.css` fall back from to `env()`. The page layout measures them and lays out again when they change.
In a two-page spread only each page's outer edge meets the screen edge, so the two pages get mirrored
margins (`contentLeft` in `src/layout.ts`).

The launch screen and the first frame use the reader's paper colour, not a light screen before a dark
theme: the app saves the theme natively (`AppShellPlugin.java`), picks the matching `Launch.*` splash theme for the
next launch (Android 13+; older versions follow the system dark mode), and `MainActivity` paints the window
and WebView in it. An inline script in `index.html` (added by `vite.config.ts`) sets the page's paper before
the app's script loads.

The icon is a drawing, `art/icon.png`. `scripts/icons.py` (needs Pillow) builds the Android launcher icons
from it, including the monochrome layer Android 13+ uses for themed icons, and the web icons in `public/`;
rerun it after changing the drawing. The launch screen shows the book without its tile.

Other apps can hand things to the app (`AppShellPlugin.java`, `onIncoming` in `src/native.ts`):

- **Open with** on an EPUB, HTML or text file, or **Share** on one, imports it. The file is copied into the app's
  cache first (another app's permission to read it ends with the activity), and an EPUB is recognised by its
  content when the name has no extension.
- **Share** on a fanfiction.net or AO3 link: a story already in the library opens and is checked for new
  chapters; a new one opens in the story browser and starts downloading. Tapped story links can open in the app
  too, once enabled under the app's *Open by default › Add links* (the sites can't verify the app, so Android
  leaves them off).

**Check for new chapters** (the refresh button in the library, or a story's ⋯ menu) goes through the
downloaded stories one site at a time in the hidden story browser, paced like downloads. It can be stopped by
tapping the button again. A story you aren't reading gets the new chapters saved and an "N new" badge, and keeps
its place in the library. The story you have open grows in place.

Stories are stored as `.story.json` files (`src/story.ts`) under the site's story id (`ffn:<id>`, `ao3:<id>`) rather than
a hash of their bytes, so new chapters update the same book and highlights, quiz cards and the reading
position stay put. Every field of the page's replies is checked, chapter markup is sanitized and images are
dropped. New chapters are appended to the open book in place. Stories are marked fiction without asking the
model.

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
| `src/ai/` | Gemini Nano and WebLLM backends (WebLLM runs in a worker), quiz settings panel |
| `src/quiz/` | Question generation, background pipeline, FSRS scheduling, sessions, quiz screen |
| `src/main.ts` | Reader state, page cache, input, UI |

## Next

- Tune prompts against real models on real books (question quality, distractors)
- Statistics: retention per book, cards retired
- Export and import of the library and cards
