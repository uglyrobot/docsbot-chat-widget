export const PAUSE_MS = 30 * 60000
export const SIGNS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];
// Tells whether someone is still using the page. A page left open for half an
// hour stops asking for updates and catches up as soon as the visitor returns.
export function watchActivity({ documentRef, now = Date.now, timers = globalThis, onChange }) {
  let last = now(), paused = false, timer;
  const check = () => {
    const left = last + PAUSE_MS - now();
    if (left > 0) { timer = timers.setTimeout(check, left); return; }
    paused = true;
    onChange(true);
  };
  const moved = () => {
    last = now();
    if (!paused) return;
    paused = false;
    timer = timers.setTimeout(check, PAUSE_MS);
    onChange(false);
  };
  const returned = () => { if (!documentRef.hidden) moved(); };
  for (const name of SIGNS) documentRef?.addEventListener?.(name, moved, { passive: true, capture: true });
  documentRef?.addEventListener?.('visibilitychange', returned);
  timer = timers.setTimeout(check, PAUSE_MS);
  return {
    paused: () => paused,
    stop() {
      timers.clearTimeout(timer);
      for (const name of SIGNS) documentRef?.removeEventListener?.(name, moved, { capture: true });
      documentRef?.removeEventListener?.('visibilitychange', returned);
    },
  };
}
