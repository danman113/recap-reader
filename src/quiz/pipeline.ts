import type { Ai } from '../ai';
import type { Book } from '../book';
import { getMeta, jobsFor, putCards, setGenre, type Annotation, type Genre } from '../store';
import { classifyBook, generateChapter } from './generate';

export interface PipelineHooks {
  /** Highlights in the open book (used to steer questions). */
  annotations(): Annotation[];
  /** New cards were stored for a book. */
  onCards(bookId: string, chapter: number, count: number): void;
  /** The book's genre became known or changed. */
  onGenre?(bookId: string, genre: Genre): void;
}

/** Wait this long after the last touch before using the GPU, so page turns never stutter. */
const IDLE_MS = 2500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Writes questions in the background for chapters the reader has finished, newest first, then
 * works back through earlier chapters. Only runs while the model is ready (it never starts a
 * download by itself) and the reader is idle.
 */
export class QuizPipeline {
  private book?: Book;
  private bookId = '';
  private genre?: Genre;
  /** Chapters strictly before this one have been read. */
  private readUpTo = 0;
  private running = false;
  private abort?: AbortController;
  private lastActivity = 0;
  /** Chapters that failed this session; retried next session rather than in a loop. */
  private failed = new Set<string>();
  /** What the pipeline is doing, for the UI. */
  status = '';

  constructor(private ai: Ai, private hooks: PipelineHooks) {
    ai.onChange(() => this.kick());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.kick(); });
  }

  setBook(book: Book, bookId: string) {
    this.abort?.abort();
    this.book = book;
    this.bookId = bookId;
    this.genre = undefined;
    this.readUpTo = 0;
  }

  /** The reader is now in `chapter`; earlier chapters count as read. */
  setPosition(chapter: number) {
    if (chapter <= this.readUpTo) return;
    this.readUpTo = chapter;
    this.kick();
  }

  /** Call on every touch or key press. */
  activity() { this.lastActivity = performance.now(); }

  /** Genre for the open book: the reader's choice, else the model's, else ask the model. */
  async bookGenre(signal?: AbortSignal): Promise<Genre> {
    if (this.genre) return this.genre;
    if (this.bookId === 'sample') return (this.genre = 'nonfiction');
    const meta = await getMeta(this.bookId);
    if (meta?.genre) return (this.genre = meta.genre);
    const genre = await classifyBook(this.ai, this.book!, signal);
    await setGenre(this.bookId, genre, 'ai');
    this.hooks.onGenre?.(this.bookId, genre);
    return (this.genre = genre);
  }

  /** The reader corrected the genre: future chapters use it (existing cards are kept). */
  genreChanged(bookId: string, genre: Genre) {
    if (bookId === this.bookId) this.genre = genre;
  }

  kick() {
    if (this.running) return;
    this.running = true;
    this.run().finally(() => { this.running = false; });
  }

  private async run() {
    while (this.book && !document.hidden) {
      if (!(await this.ai.ready())) { this.status = ''; return; }
      const book = this.book, bookId = this.bookId;
      const done = new Set((await jobsFor(bookId)).filter((j) => j.status !== 'failed').map((j) => j.chapter));
      let next = -1;
      for (let ch = Math.min(this.readUpTo, book.chapters.length) - 1; ch >= 0; ch--) {
        if (!done.has(ch) && !this.failed.has(`${bookId}:${ch}`)) { next = ch; break; }
      }
      if (next < 0) { this.status = ''; return; }

      await this.waitForIdle();
      if (this.book !== book) continue;
      const abort = (this.abort = new AbortController());
      const key = `${bookId}:${next}`;
      try {
        const genre = await this.bookGenre(abort.signal);
        this.status = `Writing questions for “${book.chapters[next].title}”…`;
        const highlights = this.hooks.annotations()
          .filter((a) => a.kind === 'highlight' && a.chapter === next)
          .map((a) => ({ start: a.start, end: a.end }));
        const cards = await generateChapter(this.ai, {
          bookId, bookTitle: book.title, author: book.author, chapter: next,
          chapterTitle: book.chapters[next].title, html: book.chapters[next].html, genre, highlights,
        }, abort.signal);
        if (this.book !== book) continue;
        await putCards(cards, { key, bookId, chapter: next, status: cards.length ? 'done' : 'empty', cards: cards.length, at: Date.now() });
        if (cards.length) this.hooks.onCards(bookId, next, cards.length);
      } catch (err) {
        if (abort.signal.aborted) continue;
        console.warn('[recap] could not write questions for chapter', next, err);
        this.failed.add(key);
        await putCards([], { key, bookId, chapter: next, status: 'failed', cards: 0, at: Date.now(), error: (err as Error).message });
      } finally {
        this.status = '';
      }
      await sleep(300);
    }
  }

  private async waitForIdle() {
    for (;;) {
      const wait = IDLE_MS - (performance.now() - this.lastActivity);
      if (wait <= 0) return;
      await sleep(wait);
    }
  }
}
