import { loadHtml, type Book } from './book';

const FIGURE = 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">
<rect width="600" height="300" fill="#e9e2cf"/>
<g fill="none" stroke="#2f5d50" stroke-width="4">
<path d="M40 250 C 140 250, 160 60, 300 60 S 470 200, 560 200"/>
</g>
<g fill="#2f5d50" font-family="Georgia, serif" font-size="22">
<circle cx="120" cy="214" r="7"/><text x="62" y="196">first read</text>
<circle cx="300" cy="60" r="7"/><text x="248" y="42">recall</text>
<circle cx="470" cy="176" r="7"/><text x="430" y="156">review</text>
</g>
<text x="300" y="290" text-anchor="middle" fill="#6f6650" font-family="Georgia, serif" font-size="18">Figure 1. Memory strengthens each time it is retrieved.</text>
</svg>`);

const HTML = `
<h1>On Reading Slowly</h1>
<p class="lede">A short sample book bundled with Recap so there is always something to turn. Open your own EPUB, HTML or text file from the toolbar whenever you like.</p>

<h2>Chapter One: The Weight of a Page</h2>
<p>There is a particular pleasure in the moment just before a page turns. The eye has reached the last line, the mind is already leaning forward, and the hand moves almost on its own. Good reading software should honour that moment rather than interrupt it. A page that follows the finger, bends where the finger bends, and settles with the momentum the finger gave it feels less like an interface and more like paper.</p>
<p>Paper has weight, and weight has consequences. A page lifted slowly curls gently and casts a soft shadow across the next one. A page flicked quickly snaps over and lands. Neither motion is decoration. Each tells the reader, without words, how far they have come and how much is left, and that quiet sense of place is one of the oldest comforts of the book.</p>
<p>Screens took some of that away. Infinite scroll erased the edges of the page, and with them the small rhythm of arrival that pages create. Every turn is a tiny completion. Readers who return to paged layouts often describe the same thing: they remember more, because the text had a shape.</p>
<blockquote><p>A page is a unit of attention. It asks for a little focus, rewards it, and then politely makes room for the next.</p></blockquote>
<p>None of this means a reader must be old fashioned. Type can be set larger in the evening and smaller in the morning. Margins can widen on a tablet and narrow on a phone. Hyphenation can tighten a justified column so that the rivers of white space that plague narrow screens quietly disappear. The page can be as flexible as the reader needs while still feeling like a page.</p>

<h2>Chapter Two: Remembering What We Read</h2>
<p>Most of what we read slips away within days. This is not a failure of character; it is simply how memory works. Information that is never retrieved fades along a fairly predictable curve. Information that is retrieved, especially just as it is beginning to fade, is stored more durably each time.</p>
<p><img src="${FIGURE}" alt="A curve showing memory strengthening with each review"></p>
<p>That observation is the foundation of spaced repetition. Rather than rereading a whole book, a reader answers a few well chosen questions at growing intervals: a day later, a few days after that, then a week, then a month. Each successful answer pushes the next review further out. Each miss brings the idea back sooner.</p>
<p>Three habits make the technique work in practice:</p>
<ul>
<li>Ask questions that require recalling an idea, not just recognising a phrase.</li>
<li>Review a little every day instead of a lot once in a while.</li>
<li>Retire what you know well so attention goes to what is still fragile.</li>
</ul>
<p>For fiction the goal is gentler. Nobody needs to memorise a novel. Still, a brief recap of the last few chapters at the start of a session, a handful of questions about who did what and why, makes it far easier to slip back into a story after a few days away.</p>

<h2>Chapter Three: A Reader That Asks Questions</h2>
<p>Imagine opening a book you set aside last week. Before the text appears, a small card asks you three questions about what happened most recently. You answer two easily and hesitate on the third. The reader shows you the passage it came from, and suddenly the thread of the story is back in your hands.</p>
<p>Now imagine a work of non-fiction. The same card mixes something from yesterday's chapter with an idea from the very beginning of the book, one you first met a month ago and have answered correctly twice since. Because you answered it well, it will not return for several weeks. Because you struggled with yesterday's idea, it will be back tomorrow.</p>
<p>The questions themselves can be written by a language model running on your own computer. It only ever sees the chapters you have already read, so it can never spoil what comes next, and nothing about your reading has to leave your devices.</p>
<p>That is the reader this sample is meant to introduce: a calm, well set page first, and a patient tutor second. Turn back with a swipe from the left edge, or forward with a swipe from the right. Try a slow drag, then a quick flick, and watch how the paper responds to each.</p>
<hr>
<p class="end">End of sample.</p>
`;

export function sampleBook(): Book {
  const book = loadHtml(HTML, 'On Reading Slowly');
  book.title = 'On Reading Slowly';
  book.author = 'Recap';
  return book;
}
