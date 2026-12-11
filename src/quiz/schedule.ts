import { fsrs, generatorParameters, Rating } from 'ts-fsrs';
import type { QuizCard } from '../store';

/**
 * FSRS with day-level steps only: a reading app works in sessions, so the minute-scale learning
 * steps of flashcard apps don't apply.
 */
const scheduler = fsrs(generatorParameters({
  request_retention: 0.9,
  maximum_interval: 3650,
  enable_fuzz: true,
  enable_short_term: false,
}));

/** Once a card's memory stability passes this many days it is considered learned and retired. */
export const RETIRE_DAYS = 180;

/** Records an answer: non-fiction cards are rescheduled, fiction cards just count as shown. */
export function recordAnswer(card: QuizCard, correct: boolean, now = new Date()): QuizCard {
  if (card.genre === 'fiction') return { ...card, shown: (card.shown ?? 0) + 1 };
  const next = scheduler.next(card.memory, now, correct ? Rating.Good : Rating.Again).card;
  return { ...card, memory: next, shown: (card.shown ?? 0) + 1, retired: next.stability >= RETIRE_DAYS };
}

export function isDue(card: QuizCard, now = new Date()) {
  return card.genre === 'nonfiction' && !card.retired && new Date(card.memory.due) <= now;
}
