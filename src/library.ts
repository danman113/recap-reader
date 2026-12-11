import { loadPosition, type BookMeta } from './store';

export interface LibraryActions {
  open(id: string): void;
  add(file: File): void;
  remove(id: string): Promise<void>;
  sample(): void;
  /** Close and go back to the open book. */
  close(): void;
}

const ACCEPT = '.epub,.html,.htm,.xhtml,.txt,application/epub+zip,text/html,text/plain';

const ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
const ICON_MORE = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

/** Full-screen grid of stored books, drawn over the reader. */
export class Library {
  readonly el: HTMLElement;
  private grid: HTMLElement;
  private file: HTMLInputElement;
  private coverUrls: string[] = [];
  private books: BookMeta[] = [];

  constructor(parent: HTMLElement, private actions: LibraryActions) {
    this.el = document.createElement('section');
    this.el.className = 'library';
    this.el.setAttribute('aria-label', 'Library');
    this.el.innerHTML = `
      <header class="lib-bar">
        <button class="icon-btn" data-act="back" aria-label="Back to book">${ICON_BACK}</button>
        <h1>Library</h1>
        <button class="icon-btn" data-act="add" aria-label="Add book">${ICON_PLUS}</button>
      </header>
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

  show(books: BookMeta[]) {
    this.books = books;
    this.render();
    this.el.classList.add('open');
  }

  hide() {
    this.el.classList.remove('open');
    this.closeMenus();
  }

  pickFile() { this.file.click(); }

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
      return `
        <article class="lib-book" data-id="${esc(b.id)}">
          <button class="lib-cover" data-act="open" aria-label="Open ${esc(b.title)}">${cover}</button>
          <div class="lib-info">
            <div class="lib-text">
              <div class="lib-title">${esc(b.title)}</div>
              <div class="lib-author">${esc(b.author)}</div>
            </div>
            <button class="lib-more" data-act="menu" aria-label="More options for ${esc(b.title)}">${ICON_MORE}</button>
            <div class="lib-menu" hidden><button data-act="delete">Remove from library</button></div>
          </div>
          <div class="lib-progress" title="${pct}% read"><i style="width:${pct}%"></i></div>
          <div class="lib-pct">${pct ? `${pct}%` : 'New'}</div>
        </article>`;
    }).join('') + `<button class="lib-sample" data-act="sample">Open the sample book</button>`;
  }

  private async onClick(e: Event) {
    const target = e.target as HTMLElement;
    const btn = target.closest<HTMLElement>('[data-act]');
    const act = btn?.dataset.act;
    const id = target.closest<HTMLElement>('.lib-book')?.dataset.id;
    if (act !== 'menu') this.closeMenus();
    switch (act) {
      case 'back': this.actions.close(); break;
      case 'add': this.pickFile(); break;
      case 'sample': this.actions.sample(); break;
      case 'open': if (id) this.actions.open(id); break;
      case 'menu': {
        const menu = btn!.closest('.lib-book')!.querySelector<HTMLElement>('.lib-menu')!;
        const wasOpen = !menu.hidden;
        this.closeMenus();
        menu.hidden = wasOpen;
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
