import { SIGNS } from './pageActivity.mjs';

// Reports the newest reply the customer has actually seen: the chat is open, the
// page is showing and they used it in the last minute. A page left open on a
// desk does not count until they come back to it.
const ACTIVE_MS = 60000;
const RETRY_MS = 10000;
export function createSeenReporter({ documentRef, send, now = Date.now }) {
  let active = now(), latest = null, reported = null, retryAt = 0;
  const flush = () => {
    if (!latest || latest.id === reported || documentRef.hidden || now() - active > ACTIVE_MS || now() < retryAt) return;
    const reply = latest;
    reported = reply.id;
    Promise.resolve(send(reply)).catch(() => {
      if (reported !== reply.id) return;
      reported = null;
      retryAt = now() + RETRY_MS;
    });
  };
  const used = () => { active = now(); flush(); };
  const shown = () => { if (!documentRef.hidden) used(); };
  for (const name of SIGNS) documentRef.addEventListener(name, used, { passive: true, capture: true });
  documentRef.addEventListener('visibilitychange', shown);
  return {
    seen(reply) { latest = reply; flush(); },
    stop() {
      for (const name of SIGNS) documentRef.removeEventListener(name, used, { capture: true });
      documentRef.removeEventListener('visibilitychange', shown);
    },
  };
}
