import type { QuizCard } from '../store';

export interface QuizActions {
  /** Called once per question, when it is answered. */
  answered(card: QuizCard, correct: boolean): void;
  /** Jump to the passage a question came from (closes the quiz). */
  showInBook(card: QuizCard): void;
  closed(): void;
}

const ICON_CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

/** Full-screen multiple-choice quiz, one question at a time. */
export class QuizUi {
  private el: HTMLElement;
  private body: HTMLElement;
  private cards: QuizCard[] = [];
  private i = 0;
  private picked: number | null = null;
  private correct = 0;

  constructor(root: HTMLElement, private actions: QuizActions) {
    this.el = document.createElement('section');
    this.el.className = 'quiz';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.innerHTML = `
      <header class="quiz-bar">
        <div class="quiz-title"></div>
        <div class="quiz-count"></div>
        <button class="icon-btn" data-q="close" aria-label="Close quiz">${ICON_CLOSE}</button>
      </header>
      <div class="quiz-progress"><i></i></div>
      <div class="quiz-body"></div>`;
    root.appendChild(this.el);
    this.body = this.el.querySelector('.quiz-body')!;
    this.el.addEventListener('click', (e) => this.onClick(e));
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (e.key === 'Escape') { this.close(); return; }
      if (this.picked === null && /^[1-4]$/.test(e.key)) { this.pick(+e.key - 1); return; }
      if (this.picked !== null && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight')) { e.preventDefault(); this.next(); }
    }, true);
  }

  get isOpen() { return this.el.classList.contains('open'); }

  open(title: string, cards: QuizCard[]) {
    this.cards = cards;
    this.i = 0;
    this.correct = 0;
    this.el.querySelector('.quiz-title')!.textContent = title;
    this.el.classList.add('open');
    this.render();
  }

  close() {
    if (!this.isOpen) return;
    this.el.classList.remove('open');
    this.actions.closed();
  }

  private render() {
    const n = this.cards.length;
    const done = this.i >= n;
    this.el.querySelector('.quiz-count')!.textContent = done ? '' : `${this.i + 1} / ${n}`;
    (this.el.querySelector('.quiz-progress i') as HTMLElement).style.width = `${(Math.min(this.i, n) / n) * 100}%`;
    this.picked = null;
    if (done) {
      const pct = this.correct / n;
      const verdict = pct === 1 ? 'Perfect recall.' : pct >= 0.7 ? 'Nicely remembered.' : pct >= 0.4 ? 'Some of it stuck.' : 'Worth another look.';
      this.body.innerHTML = `
        <div class="quiz-done">
          <div class="quiz-score">${this.correct}<span>/${n}</span></div>
          <p>${verdict}</p>
          <p class="quiz-sub">Questions you missed come back sooner; ones you know drift further apart.</p>
          <button class="quiz-btn" data-q="finish">Done</button>
        </div>`;
      return;
    }
    const c = this.cards[this.i];
    const where = [c.bookTitle, c.chapterTitle].filter((t): t is string => !!t).map(esc).join(' · ');
    this.body.innerHTML = `
      <div class="quiz-card">
        ${where ? `<div class="quiz-where">${where}</div>` : ''}
        <h2 class="quiz-q">${esc(c.question)}</h2>
        <div class="quiz-options">${c.options.map((o, k) =>
          `<button class="quiz-opt" data-opt="${k}"><span class="quiz-key">${k + 1}</span><span>${esc(o)}</span></button>`).join('')}</div>
        <div class="quiz-after" hidden>
          <blockquote class="quiz-quote"></blockquote>
          <div class="quiz-actions">
            <button class="quiz-link" data-q="show">Show in book</button>
            <button class="quiz-btn" data-q="next">${this.i + 1 < n ? 'Next' : 'See results'}</button>
          </div>
        </div>
      </div>`;
  }

  private pick(k: number) {
    if (this.picked !== null) return;
    const c = this.cards[this.i];
    this.picked = k;
    const right = k === c.answer;
    if (right) this.correct++;
    this.body.querySelectorAll<HTMLButtonElement>('.quiz-opt').forEach((b, j) => {
      b.disabled = true;
      if (j === c.answer) b.classList.add('right');
      else if (j === k) b.classList.add('wrong');
    });
    const after = this.body.querySelector<HTMLElement>('.quiz-after')!;
    after.hidden = false;
    this.body.querySelector('.quiz-quote')!.textContent = c.quote ? `“${c.quote}”` : '';
    this.body.querySelector<HTMLElement>('[data-q=next]')!.focus({ preventScroll: true });
    this.actions.answered(c, right);
  }

  private next() {
    this.i++;
    this.render();
  }

  private onClick(e: Event) {
    const t = e.target as HTMLElement;
    const opt = t.closest<HTMLElement>('[data-opt]');
    if (opt) { this.pick(+opt.dataset.opt!); return; }
    switch (t.closest<HTMLElement>('[data-q]')?.dataset.q) {
      case 'close': case 'finish': this.close(); break;
      case 'next': this.next(); break;
      case 'show': {
        const c = this.cards[this.i];
        // Leaving for the book is not a normal close: nothing should reopen behind it.
        this.el.classList.remove('open');
        this.actions.showInBook(c);
        break;
      }
    }
  }
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
