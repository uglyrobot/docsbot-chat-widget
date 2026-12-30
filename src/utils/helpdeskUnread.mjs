import { helpdeskStorageKey, isLiveHelpdesk, publicHelpdeskMessages, readHelpdeskSession } from './helpdeskSession.mjs';

// What the customer had seen when the chat was last open. The closed launcher
// only checks a conversation that support was still handling at that point.
const seenKey = key => `${key}_seen`;
const time = message => Date.parse(message.createdAt) || 0;

export function markSupportSeen(storage, key, conversationId, { ticket, messages }) {
  try {
    const previous = readSeen(storage, key);
    const at = Math.max(previous?.conversationId === conversationId ? previous.at : 0, ...publicHelpdeskMessages(messages).map(time));
    storage.setItem(seenKey(key), JSON.stringify({ conversationId, open: isLiveHelpdesk(ticket), at }));
  } catch { /* The embed can disallow storage. */ }
}
export function clearSupportSeen(storage, key) {
  try { storage.removeItem(seenKey(key)); } catch { /* The embed can disallow storage. */ }
}
function readSeen(storage, key) {
  const value = JSON.parse(storage.getItem(seenKey(key)));
  return value && typeof value.conversationId === 'string' && Number.isFinite(value.at) ? value : null;
}
export function supportToWatch(storage, { teamId, historyKey }) {
  try {
    const key = helpdeskStorageKey(teamId, historyKey);
    const seen = readSeen(storage, key);
    if (!seen?.open) return null;
    const session = readHelpdeskSession(storage, key, () => storage.getItem(`DocsBot_${historyKey}_conversationId`));
    return session?.conversationId === seen.conversationId ? { session, at: seen.at } : null;
  } catch { return null; }
}
export const countUnread = (messages, at) => publicHelpdeskMessages(messages).filter(message => time(message) > at).length;
