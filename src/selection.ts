import type { Rect } from './layout';
import type { Annotation, HighlightColor } from './store';

export const HIGHLIGHT_COLORS: Record<HighlightColor, { rgb: string; label: string }> = {
  yellow: { rgb: '255 204 0', label: 'Yellow' },
  green: { rgb: '76 190 110', label: 'Green' },
  blue: { rgb: '70 150 255', label: 'Blue' },
  pink: { rgb: '255 92 150', label: 'Pink' },
};

/** Fill drawn under highlighted text on the page. */
export function highlightFill(c: HighlightColor, dark: boolean) {
  return `rgb(${HIGHLIGHT_COLORS[c].rgb} / ${dark ? 0.34 : c === 'yellow' ? 0.42 : 0.32})`;
}

export interface SelectionActions {
  color(c: HighlightColor): void;
  note(): void;
  copy(): void;
  remove(): void;
  /** A selection handle is being dragged to this screen point. */
  dragHandle(which: 'start' | 'end', x: number, y: number): void;
  /** A handle drag ended. */
  handleReleased(): void;
}

export interface SelectionView {
  /** Screen-space rectangles, one per line. */
  rects: Rect[];
  existing: Annotation | null;
  /** Show the action popup (hidden while the selection is being dragged out). */
  popup: boolean;
}

const ICON_NOTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';

/** Selection overlay, drag handles and the highlight popup, drawn over the canvas. */
export class SelectionUi {
  private layer: HTMLDivElement;
  private marks: HTMLDivElement;
  private handles: Record<'start' | 'end', HTMLDivElement>;
  private popup: HTMLDivElement;
  active = false;

  constructor(root: HTMLElement, private actions: SelectionActions) {
    this.layer = document.createElement('div');
    this.layer.className = 'sel-layer';
    this.marks = document.createElement('div');
    this.handles = { start: this.makeHandle('start'), end: this.makeHandle('end') };
    this.popup = document.createElement('div');
    this.popup.className = 'sel-popup';
    this.popup.setAttribute('role', 'toolbar');
    this.popup.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.popup.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('button');
      if (!b) return;
      if (b.dataset.color) actions.color(b.dataset.color as HighlightColor);
      else if (b.dataset.act === 'note') actions.note();
      else if (b.dataset.act === 'copy') actions.copy();
      else if (b.dataset.act === 'remove') actions.remove();
    });
    this.layer.append(this.marks, this.handles.start, this.handles.end, this.popup);
    root.appendChild(this.layer);
  }

  private makeHandle(which: 'start' | 'end') {
    const h = document.createElement('div');
    h.className = `sel-handle ${which}`;
    h.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      h.setPointerCapture(e.pointerId);
      this.popup.hidden = true;
      // Drag from the knob, but select at the text line the handle stands on.
      const r = h.getBoundingClientRect();
      const dy = e.clientY - (r.top - 6);
      const move = (ev: PointerEvent) => this.actions.dragHandle(which, ev.clientX, ev.clientY - dy);
      const up = () => {
        h.removeEventListener('pointermove', move);
        h.removeEventListener('pointerup', up);
        h.removeEventListener('pointercancel', up);
        this.actions.handleReleased();
      };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up);
      h.addEventListener('pointercancel', up);
    });
    return h;
  }

  show(v: SelectionView) {
    if (!v.rects.length) return this.hide();
    this.active = true;
    this.layer.classList.add('on');
    this.marks.innerHTML = v.rects.map((r) =>
      `<div class="sel-rect" style="left:${r.x - 1.5}px;top:${r.y}px;width:${r.w + 3}px;height:${r.h}px"></div>`).join('');
    const first = v.rects[0], last = v.rects[v.rects.length - 1];
    this.place(this.handles.start, first.x - 1.5, first.y + first.h);
    this.place(this.handles.end, last.x + last.w + 1.5, last.y + last.h);

    this.popup.hidden = !v.popup;
    if (!v.popup) return;
    const ex = v.existing;
    this.popup.innerHTML =
      (Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((c) =>
        `<button class="sw ${ex?.color === c ? 'on' : ''}" data-color="${c}" style="--sw:rgb(${HIGHLIGHT_COLORS[c].rgb})" aria-label="${ex ? 'Change to' : 'Highlight'} ${HIGHLIGHT_COLORS[c].label.toLowerCase()}"></button>`).join('') +
      '<span class="sep"></span>' +
      `<button data-act="note" aria-label="${ex?.note ? 'Edit note' : 'Add note'}">${ICON_NOTE}</button>` +
      `<button data-act="copy" aria-label="Copy text">${ICON_COPY}</button>` +
      (ex ? `<button data-act="remove" aria-label="Remove highlight">${ICON_TRASH}</button>` : '');
    // Above the selection if there is room, otherwise below it (clear of the handles).
    const pw = this.popup.offsetWidth, ph = this.popup.offsetHeight;
    const top = Math.min(...v.rects.map((r) => r.y));
    const bottom = Math.max(...v.rects.map((r) => r.y + r.h));
    const left = Math.min(...v.rects.map((r) => r.x)), right = Math.max(...v.rects.map((r) => r.x + r.w));
    let y = top - ph - 12;
    if (y < 8) y = bottom + 34;
    const x = Math.max(8, Math.min(window.innerWidth - pw - 8, (left + right) / 2 - pw / 2));
    this.popup.style.transform = `translate(${x}px, ${Math.min(y, window.innerHeight - ph - 8)}px)`;
  }

  private place(h: HTMLDivElement, x: number, y: number) {
    h.style.transform = `translate(${x}px, ${y}px)`;
  }

  hide() {
    this.active = false;
    this.layer.classList.remove('on');
    this.marks.innerHTML = '';
    this.popup.hidden = true;
  }
}
