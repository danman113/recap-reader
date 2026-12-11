// Local-first storage. Books are kept as their original file bytes in IndexedDB, next to a small
// metadata record so the library can list them without parsing every file. Reading positions
// are tiny and live in localStorage.

import { loadBook, type Book } from './book';

// Storage keeps the app's original name ("leaf") so books, positions and annotations saved by
// earlier builds are still found.
const DB = 'leaf';
const FILES = 'books';
const META = 'meta';
const NOTES = 'annotations';

export interface StoredBook { id: string; name: string; type: string; data: ArrayBuffer; added: number }

export interface BookMeta {
  id: string;
  title: string;
  author: string;
  cover?: Blob;
  added: number;
  /** Last time the book was opened; the library is sorted by it. */
  opened: number;
}

let dbPromise: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      if (!db.objectStoreNames.contains(NOTES)) db.createObjectStore(NOTES, { keyPath: 'id' }).createIndex('book', 'bookId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = undefined; reject(req.error); };
  });
  return dbPromise;
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name: string, mode: IDBTransactionMode) {
  return (await open()).transaction(name, mode).objectStore(name);
}

function metaFor(rec: StoredBook, book: Book): BookMeta {
  return { id: rec.id, title: book.title, author: book.author, cover: book.cover, added: rec.added, opened: Date.now() };
}

/** Stores a newly imported file (or re-imports an existing one) and returns its id. */
export async function saveBook(file: File, book: Book): Promise<string> {
  const data = await file.arrayBuffer();
  const id = await hash(data);
  const existing = await getMeta(id);
  const rec: StoredBook = { id, name: file.name, type: file.type, data, added: existing?.added ?? Date.now() };
  const db = await open();
  const t = db.transaction([FILES, META], 'readwrite');
  t.objectStore(FILES).put(rec, id);
  t.objectStore(META).put(metaFor(rec, book), id);
  await new Promise<void>((resolve, reject) => { t.oncomplete = () => resolve(); t.onerror = () => reject(t.error); });
  localStorage.setItem('leaf.last', id);
  return id;
}

export async function getFile(id: string): Promise<File | undefined> {
  const rec = await done<StoredBook | undefined>((await store(FILES, 'readonly')).get(id));
  return rec && new File([rec.data], rec.name, { type: rec.type });
}

async function getMeta(id: string): Promise<BookMeta | undefined> {
  return done<BookMeta | undefined>((await store(META, 'readonly')).get(id));
}

/** All books, most recently opened first. Books stored before metadata existed are backfilled. */
export async function listBooks(): Promise<BookMeta[]> {
  const metas = await done<BookMeta[]>((await store(META, 'readonly')).getAll());
  const known = new Set(metas.map((m) => m.id));
  const ids = (await done((await store(FILES, 'readonly')).getAllKeys())) as string[];
  for (const id of ids.filter((k) => !known.has(k))) {
    try {
      const rec = await done<StoredBook>((await store(FILES, 'readonly')).get(id));
      const book = await loadBook(new File([rec.data], rec.name, { type: rec.type }));
      const meta = { ...metaFor(rec, book), opened: rec.added };
      book.dispose();
      await done((await store(META, 'readwrite')).put(meta, id));
      metas.push(meta);
    } catch (err) {
      console.warn('Could not read stored book', id, err);
    }
  }
  return metas.sort((a, b) => b.opened - a.opened);
}

export async function markOpened(id: string) {
  localStorage.setItem('leaf.last', id);
  const meta = await getMeta(id);
  if (meta) await done((await store(META, 'readwrite')).put({ ...meta, opened: Date.now() }, id));
}

export async function deleteBook(id: string) {
  const db = await open();
  const t = db.transaction([FILES, META, NOTES], 'readwrite');
  t.objectStore(FILES).delete(id);
  t.objectStore(META).delete(id);
  const notes = t.objectStore(NOTES);
  notes.index('book').getAllKeys(id).onsuccess = (e) => {
    for (const key of (e.target as IDBRequest<IDBValidKey[]>).result) notes.delete(key);
  };
  await new Promise<void>((resolve, reject) => { t.oncomplete = () => resolve(); t.onerror = () => reject(t.error); });
  localStorage.removeItem('leaf.pos.' + id);
  if (localStorage.getItem('leaf.last') === id) localStorage.removeItem('leaf.last');
}

// ---------------------------------------------------------------- annotations

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink';

/**
 * A highlight (optionally with a note) or a bookmark. Anchored by character offsets within a
 * chapter's text, so it survives font, size and screen changes.
 */
export interface Annotation {
  id: string;
  bookId: string;
  kind: 'highlight' | 'bookmark';
  chapter: number;
  /** [start, end) offsets in the chapter text; a bookmark uses its page's first offset for both. */
  start: number;
  end: number;
  color: HighlightColor;
  note?: string;
  /** The highlighted words, or the opening words of a bookmarked page. */
  text: string;
  created: number;
  updated: number;
}

export async function listAnnotations(bookId: string): Promise<Annotation[]> {
  const all = await done<Annotation[]>((await store(NOTES, 'readonly')).index('book').getAll(bookId));
  return all.sort((a, b) => a.chapter - b.chapter || a.start - b.start);
}

export async function putAnnotation(a: Annotation) {
  await done((await store(NOTES, 'readwrite')).put(a));
}

export async function deleteAnnotation(id: string) {
  await done((await store(NOTES, 'readwrite')).delete(id));
}

export function newId() {
  return globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function lastBookId(): string | null {
  return localStorage.getItem('leaf.last');
}

export interface Position {
  chapter: number;
  offset: number;
  /** Fraction of the book's text before this position, 0 to 1. */
  progress?: number;
}

export function loadPosition(bookId: string): Position | undefined {
  try { return JSON.parse(localStorage.getItem('leaf.pos.' + bookId) ?? '') as Position; } catch { return undefined; }
}

export function savePosition(bookId: string, p: Position) {
  localStorage.setItem('leaf.pos.' + bookId, JSON.stringify(p));
}

async function hash(buf: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) {
    // Plain-http LAN testing has no SubtleCrypto; FNV-1a is fine for a local id.
    let h = 0x811c9dc5;
    const b = new Uint8Array(buf);
    for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193);
    return (h >>> 0).toString(16) + b.length.toString(16);
  }
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}
