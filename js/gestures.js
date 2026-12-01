// Gestures: swipe left/right between places, pull down to refresh, and arrow keys on a keyboard.
// Turned off while a sheet is open or the radar is full screen.

const ptr = () => document.getElementById('ptr');
const blocked = () => document.body.classList.contains('sheet-open') || document.body.classList.contains('radar-full')
  || document.body.classList.contains('graph-full');

/**
 * onSwipe(dir): dir is 1 for the next place, -1 for the previous one.
 * onRefresh(): pull-to-refresh released. canRefresh(): whether pulling should show the indicator.
 */
export function setupGestures({ onSwipe, onRefresh, canRefresh }) {
  let touch = null;
  document.addEventListener('touchstart', (e) => {
    if (blocked() || e.touches.length !== 1) { touch = null; return; }
    const t = e.touches[0];
    touch = {
      x: t.clientX, y: t.clientY, dx: 0, dy: 0,
      inHScroll: !!e.target.closest('.hscroll'),
      atTop: window.scrollY <= 0,
    };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!touch) return;
    const t = e.touches[0];
    touch.dx = t.clientX - touch.x;
    touch.dy = t.clientY - touch.y;
    if (touch.atTop && touch.dy > 0 && Math.abs(touch.dy) > Math.abs(touch.dx) && canRefresh()) {
      const pull = Math.min(90, touch.dy * 0.5);
      ptr().style.transform = `translateY(${pull}px)`;
      ptr().classList.toggle('is-ready', pull >= 45);
      ptr().style.opacity = String(Math.min(1, pull / 45));
    }
  }, { passive: true });
  document.addEventListener('touchend', () => {
    if (!touch) return;
    const { dx, dy, inHScroll, atTop } = touch;
    touch = null;
    const el = ptr();
    const ready = el.classList.contains('is-ready');
    el.style.transform = '';
    el.style.opacity = '';
    el.classList.remove('is-ready');
    if (atTop && ready) { onRefresh(); return; }
    if (!inHScroll && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) onSwipe(dx < 0 ? 1 : -1);
  });

  // Keyboard: left/right arrows switch places when not inside a scroller.
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, .hscroll, dialog, .radar') || blocked()) return;
    if (e.key === 'ArrowRight') onSwipe(1);
    if (e.key === 'ArrowLeft') onSwipe(-1);
  });
}
