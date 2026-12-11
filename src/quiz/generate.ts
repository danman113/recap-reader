import { createEmptyCard } from 'ts-fsrs';
import type { Ai } from '../ai';
import type { Book } from '../book';
import { chapterText } from '../book';
import { newId, type Genre, type QuizCard } from '../store';

// ---------------------------------------------------------------- classification

const GENRE_SCHEMA = {
  type: 'object',
  properties: { genre: { type: 'string', enum: ['fiction', 'nonfiction'] } },
  required: ['genre'],
  additionalProperties: false,
};

/** Asks the model whether a book is fiction or non-fiction, from its title, contents and opening. */
export async function classifyBook(ai: Ai, book: Book, signal?: AbortSignal): Promise<Genre> {
  const opening = book.chapters.map((c) => chapterText(c.html)).find((t) => t.trim().length > 1500)
    ?? chapterText(book.chapters[0]?.html ?? '');
  const toc = book.toc.slice(0, 25).map((t) => `- ${t.title}`).join('\n');
  const reply = await ai.json<{ genre: Genre }>({
    system: 'You classify books as fiction (novels, short stories, plays, narrative poetry) or nonfiction (everything else: essays, history, science, biography, self-help, reference, textbooks).',
    prompt: `Title: ${book.title}\nAuthor: ${book.author || 'unknown'}\n\nContents:\n${toc}\n\nOpening:\n${squash(opening).slice(0, 1800)}\n\nIs this book fiction or nonfiction?`,
    schema: GENRE_SCHEMA,
    temperature: 0,
    signal,
  });
  return reply.genre === 'fiction' ? 'fiction' : 'nonfiction';
}

// ---------------------------------------------------------------- questions

interface RawQuestion { question: string; correct: string; wrong: string[]; quote: string }

const SYSTEM: Record<Genre, string> = {
  fiction:
    'You write multiple-choice questions that help a reader remember the story of a novel they are reading. ' +
    'Ask about what happened, who did what and why, how characters relate to each other, and important places and objects. ' +
    'Skip trivial details. Each question has exactly one correct answer and three wrong answers that are plausible for this story ' +
    'and similar in length and style to the correct one. Use only facts from the passage. Never say "the passage" or "the text". ' +
    'Write in the same language as the passage.',
  nonfiction:
    'You write multiple-choice questions that help a reader remember a nonfiction book they are reading. ' +
    'Ask about the key ideas, claims, definitions, arguments and examples, so that answering requires understanding rather than recalling exact wording. ' +
    'Each question has exactly one correct answer and three wrong answers that are plausible but clearly wrong to someone who understood the passage, ' +
    'similar in length and style to the correct one. Use only facts from the passage. Never say "the passage" or "the text". ' +
    'Write in the same language as the passage.',
};

function questionSchema(n: number) {
  return {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: n,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            correct: { type: 'string' },
            wrong: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
            quote: { type: 'string' },
          },
          required: ['question', 'correct', 'wrong', 'quote'],
          additionalProperties: false,
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  };
}

export interface ChapterSource {
  bookId: string;
  bookTitle: string;
  author: string;
  chapter: number;
  chapterTitle: string;
  html: string;
  genre: Genre;
  /** Highlighted passages in this chapter (chapter offsets). */
  highlights: { start: number; end: number }[];
}

/** Splits text into paragraph-aligned chunks of at most `max` characters. */
export function chunkText(text: string, max: number): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + max);
    if (end < text.length) {
      // Prefer a paragraph break, then a sentence end, in the last third of the window.
      const floor = start + Math.floor(max * 0.66);
      const para = text.lastIndexOf('\n', end);
      const sentence = Math.max(text.lastIndexOf('. ', end), text.lastIndexOf('." ', end), text.lastIndexOf('.” ', end));
      if (para > floor) end = para + 1;
      else if (sentence > floor) end = sentence + 2;
    }
    const piece = text.slice(start, end);
    if (piece.trim().length > 200) out.push({ start, text: piece });
    start = end;
  }
  return out;
}

/** Questions per chunk and per chapter: recaps stay short, non-fiction covers more ideas. */
const PER_CHUNK: Record<Genre, number> = { fiction: 2, nonfiction: 3 };
const PER_CHAPTER: Record<Genre, number> = { fiction: 6, nonfiction: 10 };

/** Writes the questions for one chapter. Returns an empty list for chapters with too little text. */
export async function generateChapter(ai: Ai, src: ChapterSource, signal?: AbortSignal): Promise<QuizCard[]> {
  const text = chapterText(src.html);
  if (text.replace(/\s+/g, '').length < 600) return [];
  // ~3.5 characters per token, minus room for the instructions.
  const maxChars = Math.min(7000, Math.floor((await ai.inputTokens()) * 3.2) - 900);
  let chunks = chunkText(text, maxChars);
  const perChunk = PER_CHUNK[src.genre];
  const maxChunks = Math.max(1, Math.floor(PER_CHAPTER[src.genre] / perChunk));
  if (chunks.length > maxChunks) {
    // Spread the chunks we can afford evenly over the chapter, keeping highlighted ones.
    const marked = (c: { start: number; text: string }) => src.highlights.some((h) => h.start < c.start + c.text.length && h.end > c.start);
    const keep = new Set(chunks.filter(marked).slice(0, maxChunks));
    for (let i = 0; keep.size < maxChunks && i < maxChunks; i++) keep.add(chunks[Math.floor((i + 0.5) * chunks.length / maxChunks)]);
    chunks = chunks.filter((c) => keep.has(c));
  }

  const cards: QuizCard[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    signal?.throwIfAborted();
    const marked = src.highlights
      .filter((h) => h.start < chunk.start + chunk.text.length && h.end > chunk.start)
      .map((h) => squash(text.slice(h.start, h.end)))
      .filter((t) => t.length > 12)
      .slice(0, 5);
    const prompt =
      `From "${src.bookTitle}"${src.author ? ` by ${src.author}` : ''}, ${src.chapterTitle ? `"${src.chapterTitle}"` : `chapter ${src.chapter + 1}`}:\n\n` +
      `<<<\n${squashKeepParas(chunk.text)}\n>>>\n\n` +
      (marked.length ? `The reader highlighted these lines; prefer questions about them:\n${marked.map((m) => `- ${m}`).join('\n')}\n\n` : '') +
      `Write ${perChunk} questions. For each give the question, the correct answer, three wrong answers, ` +
      `and a quote: one sentence copied exactly from the passage that supports the correct answer.`;
    let reply: { questions: RawQuestion[] };
    try {
      reply = await ai.json({ system: SYSTEM[src.genre], prompt, schema: questionSchema(perChunk), temperature: 0.5, signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      console.warn('[recap] question generation failed for a chunk', err);
      continue;
    }
    for (const q of reply.questions ?? []) {
      const card = toCard(q, src, text, chunk, seen);
      if (card) cards.push(card);
    }
  }
  return cards;
}

/** Validates a model answer and turns it into a card, or returns null if it is unusable. */
function toCard(q: RawQuestion, src: ChapterSource, text: string, chunk: { start: number; text: string }, seen: Set<string>): QuizCard | null {
  const question = squash(q.question ?? '');
  const correct = squash(q.correct ?? '');
  const wrong = (q.wrong ?? []).map((w) => squash(w)).filter(Boolean);
  if (question.length < 8 || question.length > 320 || !correct || correct.length > 200 || wrong.length !== 3) return null;
  const all = [correct, ...wrong];
  if (new Set(all.map(norm)).size !== 4 || all.some((o) => o.length > 200)) return null;
  const key = norm(question);
  if (seen.has(key)) return null;
  seen.add(key);

  // Anchor to the quoted sentence if it really is in the chunk; otherwise to the whole chunk.
  const quote = squash(q.quote ?? '');
  const at = quote.length > 15 ? findQuote(chunk.text, quote) : null;
  const start = at ? chunk.start + at.start : chunk.start;
  const end = at ? chunk.start + at.end : chunk.start + chunk.text.length;

  // Shuffle so the right answer is not always first.
  const options = shuffle(all);
  return {
    id: newId(),
    bookId: src.bookId,
    bookTitle: src.bookTitle,
    chapterTitle: src.chapterTitle,
    chapter: src.chapter,
    start,
    end,
    question,
    options,
    answer: options.indexOf(correct),
    quote: at ? squash(text.slice(start, end)) : quote,
    genre: src.genre,
    created: Date.now(),
    memory: createEmptyCard(new Date()),
  };
}

/** Finds a quote in text, tolerating whitespace and case differences, by its opening words. */
function findQuote(text: string, quote: string): { start: number; end: number } | null {
  const words = quote.split(' ').slice(0, 8).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(words.join('\\s+'), 'i');
  const m = re.exec(text);
  if (!m) return null;
  const end = Math.min(text.length, m.index + Math.max(m[0].length, quote.length + 10));
  // Extend to the end of the sentence.
  const stop = text.slice(m.index + m[0].length, end + 200).search(/[.!?…]["”’)]?(\s|$)/);
  return { start: m.index, end: stop >= 0 ? m.index + m[0].length + stop + 1 : end };
}

function shuffle<T>(a: T[]): T[] {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const squashKeepParas = (s: string) => s.replace(/[ \t\r\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
