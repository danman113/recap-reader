/**
 * Lets a bottom sheet be dragged down to close: from its grip at any time, or from anywhere in
 * the sheet while its content is scrolled to the top. A tap on the grip also closes it.
 */
export function enableSheetDrag(sheet: HTMLElement, backdrop: HTMLElement, close: () => void) {
  const grip = sheet.querySelector<HTMLElement>('.grip')!;
  let mode: 'idle' | 'maybe' | 'drag' | 'other' = 'idle';
  let x0 = 0, y0 = 0, dy = 0, onGrip = false;
  let samples: { y: number; t: number }[] = [];

  const begin = (x: number, y: number, target: EventTarget | null) => {
    x0 = x; y0 = y; dy = 0;
    onGrip = !!(target as HTMLElement | null)?.closest?.('.grip');
    // Text fields and anything scrolled away from its top keep their own gestures.
    mode = onGrip ? 'drag' : canPull(target as HTMLElement | null) ? 'maybe' : 'other';
    samples = [{ y, t: performance.now() }];
    if (mode === 'drag') sheet.classList.add('dragging');
  };

  /** Returns true when this move belongs to the drag (so the caller should stop scrolling). */
  const move = (x: number, y: number): boolean => {
    if (mode === 'maybe') {
      const dx = x - x0, d = y - y0;
      if (Math.abs(dx) < 6 && Math.abs(d) < 6) return false;
      if (d > 0 && d > Math.abs(dx) && sheet.scrollTop <= 0) {
        mode = 'drag';
        y0 = y;
        sheet.classList.add('dragging');
      } else {
        mode = 'other';
      }
    }
    if (mode !== 'drag') return false;
    // Follow the finger downwards; resist a little upwards.
    const raw = y - y0;
    dy = raw >= 0 ? raw : -Math.min(24, Math.sqrt(-raw) * 2);
    sheet.style.transform = `translateY(${dy}px)`;
    backdrop.style.opacity = String(Math.max(0, 1 - Math.max(0, dy) / sheet.offsetHeight));
    const t = performance.now();
    samples.push({ y, t });
    while (samples.length > 2 && t - samples[0].t > 100) samples.shift();
    return true;
  };

  const end = () => {
    if (mode === 'drag') {
      const a = samples[0], b = samples[samples.length - 1];
      const velocity = b.t > a.t ? (b.y - a.y) / (b.t - a.t) : 0;   // px per ms, positive is down
      const tap = onGrip && Math.abs(dy) < 6 && Math.abs(b.y - y0) < 6;
      sheet.classList.remove('dragging');
      sheet.style.transform = '';
      backdrop.style.opacity = '';
      if (tap || dy > Math.min(140, sheet.offsetHeight * 0.3) || (velocity > 0.35 && dy > 12)) close();
    }
    mode = 'idle';
  };

  // Touch: listen on the whole sheet so a pull from the content works too. touchmove must not be
  // passive, or the drag could not stop the sheet scrolling (or the page refreshing).
  sheet.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { end(); mode = 'other'; return; }
    begin(e.touches[0].clientX, e.touches[0].clientY, e.target);
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (mode === 'idle' || mode === 'other') return;
    if (move(e.touches[0].clientX, e.touches[0].clientY) && e.cancelable) e.preventDefault();
  }, { passive: false });
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);

  // Mouse and pen: the grip only (a click-drag in the content selects text or moves sliders).
  grip.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    grip.setPointerCapture(e.pointerId);
    begin(e.clientX, e.clientY, grip);
  });
  grip.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch' && mode === 'drag') move(e.clientX, e.clientY); });
  grip.addEventListener('pointerup', (e) => { if (e.pointerType !== 'touch') end(); });
  grip.addEventListener('pointercancel', (e) => { if (e.pointerType !== 'touch') end(); });

  function canPull(el: HTMLElement | null): boolean {
    for (; el && el !== sheet; el = el.parentElement) {
      if (el.matches('textarea, input, select, [contenteditable]')) return false;
      if (el.scrollTop > 0) return false;
    }
    return true;
  }
}
