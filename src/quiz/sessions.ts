import { allCards, cardsFor, type QuizCard } from '../store';
import { isDue } from './schedule';

export const RECAP_SIZE = 5;
export const DAILY_LIMIT = 20;
/** Reopening a book after this long offers a recap. */
export const RECAP_GAP_MS = 8 * 60 * 60 * 1000;

/**
 * Recap for the open book: questions from the last few chapters read (only chapters before the
 * current one, so nothing is spoiled). Non-fiction puts due cards first.
 */
export async function recapCards(bookId: string, currentChapter: number): Promise<QuizCard[]> {
  const cards = (await cardsFor(bookId)).filter((c) => c.chapter < currentChapter && !c.retired);
  if (!cards.length) return [];
  const chapters = [...new Set(cards.map((c) => c.chapter))].sort((a, b) => b - a).slice(0, 3);
  const recent = cards.filter((c) => chapters.includes(c.chapter));
  const now = new Date();
  // Due first, then least shown, then latest chapter; a little shuffle so recaps vary.
  const score = (c: QuizCard) => (isDue(c, now) ? 0 : 100) + (c.shown ?? 0) * 10 + (chapters.indexOf(c.chapter)) + Math.random() * 3;
  const pick = recent.sort((a, b) => score(a) - score(b)).slice(0, RECAP_SIZE);
  // Ask in reading order.
  return pick.sort((a, b) => a.chapter - b.chapter || a.start - b.start);
}

function todayKey() {
  const d = new Date();
  return `leaf.reviewed.${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function reviewedToday(): number {
  return Number(localStorage.getItem(todayKey()) ?? 0);
}

export function countReviewed(n = 1) {
  localStorage.setItem(todayKey(), String(reviewedToday() + n));
}

/** Non-fiction cards due across all books, oldest first, within today's limit. */
export async function dailyCards(): Promise<QuizCard[]> {
  const now = new Date();
  const due = (await allCards()).filter((c) => isDue(c, now));
  due.sort((a, b) => new Date(a.memory.due).getTime() - new Date(b.memory.due).getTime());
  return due.slice(0, Math.max(0, DAILY_LIMIT - reviewedToday()));
}

/** How many reviews the library button should advertise. */
export async function dailyCount(): Promise<number> {
  return (await dailyCards()).length;
}

const READ_KEY = 'leaf.read.';

/** When the reader last turned a page in this book. */
export function lastRead(bookId: string): number {
  return Number(localStorage.getItem(READ_KEY + bookId) ?? 0);
}

export function markRead(bookId: string) {
  localStorage.setItem(READ_KEY + bookId, String(Date.now()));
}
