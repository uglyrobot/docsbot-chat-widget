// Limit native helpdesk requests without imposing any timeout on model streams.
// Keep the deadline active through response-body reads as well as the headers.
export function helpdeskFetch(url, options = {}) {
  const parent = options.signal;
  const milliseconds = /\/attachments(?:\/|$)/.test(url) ? 60000 : 12000;
  if (typeof AbortSignal.timeout === 'function' && (!parent || typeof AbortSignal.any === 'function')) {
    const deadline = AbortSignal.timeout(milliseconds);
    return fetch(url, {...options, signal: parent ? AbortSignal.any([parent, deadline]) : deadline});
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (parent?.aborted) cancel();
  else parent?.addEventListener('abort', cancel, {once:true});
  setTimeout(() => {
    parent?.removeEventListener('abort', cancel);
    cancel();
  }, milliseconds);
  return fetch(url, {...options, signal:controller.signal});
}

// The visitor capability belongs to one bot and one server-issued conversation.
export const helpdeskStorageKey = (teamId, botId) => `DocsBot_${teamId}_${botId}_helpdesk`;
export function readHelpdeskSession(storage, key, conversationId) {
  try {
    const value = JSON.parse(storage.getItem(key));
    if (!value || typeof value.conversationId !== 'string' || !value.conversationId || typeof value.token !== 'string' || !value.token) return null;
    const id = typeof conversationId === 'function' ? conversationId() : conversationId;
    return value.conversationId === id ? value : null;
  } catch { return null; }
}
export function isLiveHelpdesk(ticket) {
  return (ticket?.mode === 'live' || ticket?.mode === 'ticket') && ticket.aiPaused === true && ticket.status !== 'resolved';
}
export function publicHelpdeskMessages(messages) {
  return (Array.isArray(messages) ? messages : []).filter(m => m && m.type === 'reply' && m.sender === 'agent' && typeof m.id === 'string' && typeof m.text === 'string');
}

// Ignore private/malformed descriptors; never construct a download URL from a
// storage path or a URL supplied in the message body.
export function publicHelpdeskAttachments(message) {
  if (message?.type !== 'reply' || message?.sender !== 'agent') return [];
  return (Array.isArray(message.attachments) ? message.attachments : []).filter(file =>
    file && typeof file.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(file.id) &&
    typeof file.name === 'string' && file.name.trim().length > 0
  ).map(({id, name, size, mime}) => ({id, name, size, mime}));
}
// Replies carry a photo id, never an address. Only DocsBot can serve the image.
export function staffPhotoUrl(id, localDev = false) {
  return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
    ? `${localDev ? 'http://localhost:3000' : 'https://docsbot.ai'}/api/avatars/${id}` : undefined;
}
// Faces for "Support team": first names and photo ids only, at most three.
export function publicSupportTeam(team, localDev = false) {
  return (Array.isArray(team) ? team : []).filter(person => typeof person?.name === 'string' && person.name.trim() && person.name.length <= 32)
    .slice(0, 3).map(({ name, avatar }) => ({ name, photo: staffPhotoUrl(avatar, localDev) }));
}
export function safeHelpdeskFilename(name) {
  const cleaned = String(name || '').replace(/[\\/\u0000-\u001f\u007f]/g, '_').trim().replace(/^\.+/, '');
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'download';
}

// Match the server-issued UUID formats. Customer-chosen IDs can also start with hd_.
export const isNativeConversationId = value => typeof value === 'string' &&
    /^hd_(?:email_)?[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

// A delta can only extend a known, active public transcript. Never copy an
// operator ticket, attachment descriptor or author identifier from a frame.
export function liveReplyDelta(ticket, frame) {
  if (!isLiveHelpdesk(ticket) || ticket.mode !== 'live' || ticket.conversationId !== frame.conversationId ||
      frame.type !== 'delivery' || frame.v !== 1 || frame.audience !== 'public') return null;
  const { before, after, status, message } = frame;
  const utc = value => typeof value === 'string' ? value.replace(/\+00:00$/, 'Z').replace(/(\.\d*?)0+Z$/, '$1Z').replace(/\.Z$/, 'Z') : '';
  if (!Number.isFinite(Date.parse(after)) || !['open','pending'].includes(status)) return null;
  if (utc(ticket.updatedAt) === utc(after)) return { unchanged:true };
  if (!before || utc(ticket.updatedAt) !== utc(before)) return null;
  if (message && (message.type !== 'reply' || !['agent','visitor'].includes(message.sender) ||
      !/^(agent|visitor)_[a-f0-9]{64}$/.test(message.id) || typeof message.text !== 'string')) return null;
  return {
    ticket:{ ...ticket, updatedAt:after, status },
    incremental:true,
    messages:message ? [{ id:message.id, text:message.text, sender:message.sender, type:'reply', createdAt:after,
      ...(typeof message.authorName === 'string' && { authorName:message.authorName }),
      ...(typeof message.authorAvatar === 'string' && { authorAvatar:message.authorAvatar }) }] : [],
  };
}
