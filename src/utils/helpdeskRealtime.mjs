import { createTyping } from './helpdeskTyping.mjs'
import { watchActivity } from './pageActivity.mjs'
// HTTP snapshots are authoritative. Typing never invalidates data.
export function startHelpdeskRealtime({ getGrant, onTyping, onDelivery, refresh, onError = () => {}, isCurrent = () => true, socketFactory = (url, protocols) => new WebSocket(url, protocols), documentRef = document, now = Date.now, random = Math.random, timers = globalThis, retryBaseMs = 1000, retryMaxMs = 60000, fallbackBaseMs = 5000, fallbackMaxMs = 30000, disabledRetryMs = 300000, connectTimeoutMs = 10000, heartbeatIntervalMs = 30000, heartbeatTimeoutMs = 10000 }) {
  let stopped = false, socket = null, healthy = false, dirty = false, fetching = false;
  let reconnectTimer, fallbackTimer, expiryTimer, connectTimer, refreshTimer, heartbeatTimer, pongTimer;
  let renewTimer, renewing = null, retiring = null;
  let retryAttempt = 0, fallbackDelay = fallbackBaseMs;
  const abort = new AbortController();
  const active = () => !stopped && isCurrent();
  const clear = timer => { if (timer != null) timers.clearTimeout(timer); };
  const visible = () => !documentRef?.hidden;
  const typing = createTyping(onTyping, () => active() && visible(), now);
  const activity = watchActivity({ documentRef, now, timers, onChange: paused => {
    if (!active()) return;
    if (paused) { clearHeartbeat(); return; }
    if (healthy) { check(); return; }
    clear(reconnectTimer); reconnectTimer = null;
    requestRefresh();
    void connect();
  } });
  const requestRefresh = () => {
    if (!active()) return;
    dirty = true;
    if (fetching) return;
    fetching = true;
    void (async () => {
      while (dirty && active()) {
        dirty = false;
        try {
          await refresh({signal:abort.signal, isCurrent:active});
          if (active()) { if (healthy) fallbackDelay = fallbackBaseMs; clear(refreshTimer); refreshTimer = null; }
        } catch (error) {
          if (!active()) break;
          onError(error);
          // A healthy socket does not guarantee snapshot HTTP availability.
          if (healthy && refreshTimer == null) refreshTimer = timers.setTimeout(() => { refreshTimer = null; requestRefresh(); }, fallbackBaseMs);
        }
      }
      fetching = false;
    })();
  };
  const scheduleFallback = () => {
    if (!active() || healthy || fallbackTimer != null) return;
    fallbackTimer = timers.setTimeout(() => {
      fallbackTimer = null;
      if (!active() || healthy) return;
      if (visible() && !activity.paused()) requestRefresh();
      fallbackDelay = Math.min(fallbackMaxMs, fallbackDelay * 2);
      scheduleFallback();
    }, fallbackDelay);
  };
  const clearHeartbeat = () => { clear(heartbeatTimer); clear(pongTimer); heartbeatTimer = null; pongTimer = null; };
  const scheduleHeartbeat = () => {
    clearHeartbeat();
    if (!active() || !healthy || !socket || activity.paused()) return;
    const current = socket;
    heartbeatTimer = timers.setTimeout(() => {
      heartbeatTimer = null;
      if (!active() || !healthy || socket !== current || activity.paused()) return;
      check();
    }, heartbeatIntervalMs);
  };
  // A sleeping device leaves a socket that only looks open.
  const check = () => {
    clearHeartbeat();
    const current = socket;
    const lost = () => { if (active() && socket === current) { disconnect(); scheduleReconnect(); } };
    try { current.send('ping'); } catch { lost(); return; }
    pongTimer = timers.setTimeout(() => { pongTimer = null; lost(); }, heartbeatTimeoutMs);
  };
  const disconnect = () => {
    typing.reset();
    const previous = socket;
    socket = null; healthy = false;
    clearHeartbeat();
    clear(connectTimer); connectTimer = null;
    clear(expiryTimer); expiryTimer = null;
    clear(renewTimer); renewTimer = null;
    if (previous) { try { previous.close(); } catch {} }
  };
  const scheduleReconnect = (delay) => {
    if (!active() || reconnectTimer != null) return;
    scheduleFallback();
    const jittered = delay == null ? Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(retryAttempt++, 10)) * (0.8 + random() * 0.4) : delay;
    reconnectTimer = timers.setTimeout(() => { reconnectTimer = null; void connect(); }, jittered);
  };
  // Move to a new connection before the lease ends and keep reading the old one
  // briefly, so nothing is missed and the conversation is not loaded again.
  const renew = async () => {
    renewTimer = null;
    const old = socket;
    if (!active() || !healthy || renewing || activity.paused()) return;
    renewing = true;
    try {
      const grant = await getGrant({signal:abort.signal});
      if (active() && socket === old && healthy && grant?.enabled !== false) renewing = open(grant, old);
    } catch { /* The lease ends and the normal reconnect takes over. */ }
    if (renewing === true) renewing = null;
  };
  const open = (grant, old) => {
    const parsed = new URL(grant?.url);
    const expires = typeof grant.expiresAt === 'string' ? Date.parse(grant.expiresAt) : NaN;
    if (grant?.enabled !== true || parsed.protocol !== 'wss:' || parsed.username || parsed.password || parsed.search || parsed.hash || typeof grant.token !== 'string' || !/^[A-Za-z0-9._-]+$/.test(grant.token) || !Number.isFinite(expires) || expires <= now() + 5000) throw new Error('Invalid realtime grant');
    const next = socketFactory(parsed.href, ['docsbot.helpdesk.v1', `grant.${grant.token}`]);
    const lifetime = expires - now();
    let ready = false;
    const lease = () => {
      clear(expiryTimer); clear(renewTimer);
      const left = expires - now();
      expiryTimer = timers.setTimeout(() => { if (socket === next && active()) { disconnect(); scheduleReconnect(0); } }, Math.max(0, left - 5000));
      // Hidden pages run timers once a minute. Start early enough for that.
      renewTimer = timers.setTimeout(renew, Math.max(0, left - 5000 - Math.min(90000, lifetime / 5)));
    };
    const end = () => { try { next.close(); } catch {} };
    const lost = () => {
      if (renewing === next) renewing = null;
      if (retiring === next) retiring = null;
      if (active() && socket === next) { disconnect(); scheduleReconnect(); }
    };
    const opening = timers.setTimeout(() => { if (!ready) { end(); lost(); } }, connectTimeoutMs);
    if (!old) { socket = next; connectTimer = opening; lease(); }
    next.onmessage = event => {
      if (!active() || (socket !== next && retiring !== next && renewing !== next)) return;
      if (event.data === 'pong') { if (socket === next) scheduleHeartbeat(); return; }
      let frame; try { frame = JSON.parse(event.data); } catch { return; }
      if (frame?.v === 1 && frame.type === 'delivery') {
        if (!healthy || fetching || !onDelivery?.(frame)) requestRefresh();
        return;
      }
      if (frame?.v === 1 && frame.type === 'typing') { if (socket === next) typing.receive(frame); return; }
      if (frame?.v !== 1 || (frame.type !== 'ready' && frame.type !== 'invalidate')) return;
      if (frame.type === 'ready') {
        if (ready) return;
        ready = true;
        clear(opening);
        if (old) {
          renewing = null;
          // The old connection ended first, so a normal one has replaced it.
          if (socket !== old) { end(); return; }
          retiring = old; socket = next;
          timers.setTimeout(() => { if (retiring === old) retiring = null; try { old.close(); } catch {} }, 2000);
          lease();
        }
        if (frame.typing === true && onTyping) typing.enable(next);
        healthy = true; retryAttempt = 0;
        connectTimer = null;
        clear(fallbackTimer); fallbackTimer = null;
        scheduleHeartbeat();
        if (old) return;
      }
      requestRefresh();
    };
    next.onclose = lost;
    next.onerror = lost;
    return next;
  };
  const connect = async () => {
    if (!active() || socket || activity.paused()) return;
    try {
      const grant = await getGrant({signal:abort.signal});
      if (!active()) return;
      if (grant?.enabled === false) { scheduleReconnect(disabledRetryMs); return; }
      open(grant);
    } catch {
      if (active()) { disconnect(); scheduleReconnect(); }
    }
  };
  const onVisibilityChange = () => { if (!active()) return; if (!visible()) typing.reset(false); else if (healthy) check(); else requestRefresh(); };
  documentRef?.addEventListener?.('visibilitychange', onVisibilityChange);
  requestRefresh();
  scheduleFallback();
  void connect();
  const stop = () => {
    stopped = true;
    abort.abort();
    activity.stop();
    documentRef?.removeEventListener?.('visibilitychange', onVisibilityChange);
    clear(reconnectTimer); clear(fallbackTimer); clear(refreshTimer);
    disconnect();
    for (const other of [retiring, renewing]) { try { other?.close?.(); } catch {} }
    retiring = null; renewing = null;
  };
  return Object.assign(stop, {typing:typing.input});
}
