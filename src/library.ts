import { loadPosition, type BookMeta, type Genre } from './store';
import { SITES, type StorySite } from './story';

export interface LibraryActions {
  open(id: string): void;
  add(file: File): void;
  remove(id: string): Promise<void>;
  /** The reader corrected a book's genre. */
  genre(id: string, genre: Genre): Promise<void>;
  sample(): void;
  /** Start the daily review. */
  review(): void;
  /** Close and go back to the open book. */
  close(): void;
  /** Open the story-site browser on a site (Android app only; the button is hidden without this). */
  browse?(site: StorySite): void;
  /**
   * Look for new chapters of downloaded stories: all of them, or those in `ids`. Called again while a
   * check runs, it stops the check (Android app only).
   */
  checkStories?(ids?: string[]): void;
}

const ACCEPT = '.epub,.html,.htm,.xhtml,.txt,application/epub+zip,text/html,text/plain';

const ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
const ICON_GLOBE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></svg>';
const ICON_REFRESH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
const ICON_MORE = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

/** Full-screen grid of stored books, drawn over the reader. */
export class Library {
  readonly el: HTMLElement;
  private grid: HTMLElement;
  private file: HTMLInputElement;
  private coverUrls: string[] = [];
  private books: BookMeta[] = [];
  private questions = new Map<string, number>();

  constructor(parent: HTMLElement, private actions: LibraryActions) {
    this.el = document.createElement('section');
    this.el.className = 'library';
    this.el.setAttribute('aria-label', 'Library');
    this.el.innerHTML = `
      <header class="lib-bar">
        <button class="icon-btn" data-act="back" aria-label="Back to book">${ICON_BACK}</button>
        <h1>Library</h1>
        <button class="lib-review" data-act="review" hidden></button>
        <button class="icon-btn lib-check" data-act="check" aria-label="Check stories for new chapters" hidden>${ICON_REFRESH}</button>
        <div class="lib-browse"${actions.browse ? '' : ' hidden'}>
          <button class="icon-btn" data-act="sites" aria-label="Browse story sites">${ICON_GLOBE}</button>
          <div class="lib-menu" hidden>
            ${(Object.keys(SITES) as StorySite[]).map((k) => `<button data-act="browse" data-site="${k}">${esc(SITES[k].name)}</button>`).join('')}
          </div>
        </div>
        <button class="icon-btn" data-act="add" aria-label="Add book">${ICON_PLUS}</button>
      </header>
      <div class="lib-status" role="status" hidden></div>
      <div class="lib-grid"></div>
      <input type="file" accept="${ACCEPT}" hidden>
    `;
    parent.appendChild(this.el);
    this.grid = this.el.querySelector('.lib-grid')!;
    this.file = this.el.querySelector('input[type=file]')!;
    this.file.addEventListener('change', () => {
      const f = this.file.files?.[0];
      this.file.value = '';
      if (f) actions.add(f);
    });
    this.el.addEventListener('click', (e) => this.onClick(e));
  }

  get isOpen() { return this.el.classList.contains('open'); }

  show(books: BookMeta[], questions = new Map<string, number>(), due = 0) {
    this.books = books;
    this.questions = questions;
    const review = this.el.querySelector<HTMLElement>('.lib-review')!;
    review.hidden = due === 0;
    review.textContent = `Review · ${due}`;
    review.setAttribute('aria-label', `Daily review: ${due} question${due === 1 ? '' : 's'} due`);
    this.el.querySelector<HTMLElement>('.lib-check')!.hidden = !this.actions.checkStories || !books.some((b) => b.source);
    this.render();
    this.el.classList.add('open');
  }

  hide() {
    this.el.classList.remove('open');
    this.closeMenus();
  }

  pickFile() { this.file.click(); }

  /** Progress of a check for new chapters under the header; null when no check runs. */
  setChecking(text: string | null) {
    const status = this.el.querySelector<HTMLElement>('.lib-status')!;
    const btn = this.el.querySelector<HTMLElement>('.lib-check')!;
    status.hidden = text === null;
    status.textContent = text ?? '';
    btn.classList.toggle('spin', text !== null);
    btn.setAttribute('aria-label', text === null ? 'Check stories for new chapters' : 'Stop checking for new chapters');
  }

  private render() {
    for (const u of this.coverUrls) URL.revokeObjectURL(u);
    this.coverUrls = [];
    if (!this.books.length) {
      this.grid.innerHTML = `
        <div class="lib-empty">
          <p>No books yet.</p>
          <p class="hint">Add an EPUB, HTML or text file. It stays on this device.</p>
          <button class="lib-btn" data-act="add">Add a book</button>
          <button class="lib-link" data-act="sample">Read the sample instead</button>
        </div>`;
      return;
    }
    this.grid.innerHTML = this.books.map((b) => {
      const pct = Math.round((loadPosition(b.id)?.progress ?? 0) * 100);
      let cover: string;
      if (b.cover) {
        const url = URL.createObjectURL(b.cover);
        this.coverUrls.push(url);
        cover = `<img src="${url}" alt="">`;
      } else {
        cover = `<div class="lib-gen" style="--hue:${hue(b.title)}"><span>${esc(b.title)}</span><small>${esc(b.author)}</small></div>`;
      }
      if (b.newChapters) cover += `<span class="lib-new">${b.newChapters} new</span>`;
      const n = this.questions.get(b.id) ?? 0;
      const meta = [b.genre === 'fiction' ? 'Fiction' : b.genre === 'nonfiction' ? 'Non-fiction' : '', n ? `${n} question${n === 1 ? '' : 's'}` : '']
        .filter(Boolean).join(' · ');
      const tick = (g: Genre) => (b.genre === g ? ' ✓' : '');
      return `
        <article class="lib-book" data-id="${esc(b.id)}">
          <button class="lib-cover" data-act="open" aria-label="Open ${esc(b.title)}">${cover}</button>
          <div class="lib-info">
            <div class="lib-text">
              <div class="lib-title">${esc(b.title)}</div>
              <div class="lib-author">${esc(b.author)}</div>
            </div>
            <button class="lib-more" data-act="menu" aria-label="More options for ${esc(b.title)}">${ICON_MORE}</button>
            <div class="lib-menu" hidden>
              <button data-act="genre" data-v="fiction">Fiction${tick('fiction')}</button>
              <button data-act="genre" data-v="nonfiction">Non-fiction${tick('nonfiction')}</button>
              ${b.source && this.actions.checkStories ? '<button data-act="check-one">Check for new chapters</button>' : ''}
              <button data-act="delete" class="danger">Remove from library</button>
            </div>
          </div>
          <div class="lib-progress" title="${pct}% read"><i style="width:${pct}%"></i></div>
          <div class="lib-pct">${pct ? `${pct}%` : 'New'}${meta ? ` · ${meta}` : ''}</div>
        </article>`;
    }).join('') + `<button class="lib-sample" data-act="sample">Open the sample book</button>`;
  }

  private async onClick(e: Event) {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLElement>('[data-act]');
    const act = btn?.dataset.act;
    const id = target.closest<HTMLElement>('.lib-book')?.dataset.id;
    if (act !== 'menu' && act !== 'sites') this.closeMenus();
    switch (act) {
      case 'back': this.actions.close(); break;
      case 'add': this.pickFile(); break;
      case 'sites': {
        const menu = btn!.parentElement!.querySelector<HTMLElement>('.lib-menu')!;
        const wasOpen = !menu.hidden;
        this.closeMenus();
        menu.hidden = wasOpen;
        break;
      }
      case 'browse': this.actions.browse?.(btn!.dataset.site as StorySite); break;
      case 'check': this.actions.checkStories?.(); break;
      case 'check-one': if (id) this.actions.checkStories?.([id]); break;
      case 'sample': this.actions.sample(); break;
      case 'review': this.actions.review(); break;
      case 'open': if (id) this.actions.open(id); break;
      case 'menu': {
        const menu = btn!.closest('.lib-book')!.querySelector<HTMLElement>('.lib-menu')!;
        const wasOpen = !menu.hidden;
        this.closeMenus();
        menu.hidden = wasOpen;
        break;
      }
      case 'genre': {
        const g = btn!.dataset.v as Genre;
        const book = this.books.find((b) => b.id === id);
        if (!book) break;
        await this.actions.genre(book.id, g);
        book.genre = g;
        book.genreBy = 'reader';
        this.render();
        break;
      }
      case 'delete': {
        const book = this.books.find((b) => b.id === id);
        if (!book || !confirm(`Remove "${book.title}" from this device?`)) break;
        await this.actions.remove(book.id);
        this.books = this.books.filter((b) => b.id !== book.id);
        this.render();
        break;
      }
    }
  }

  private closeMenus() {
    this.el.querySelectorAll<HTMLElement>('.lib-menu').forEach((m) => { m.hidden = true; });
  }
}

function hue(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
