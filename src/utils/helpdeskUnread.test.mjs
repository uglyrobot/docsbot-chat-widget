import test from 'node:test';
import assert from 'node:assert/strict';
import { clearSupportSeen, countUnread, markSupportSeen, supportToWatch } from './helpdeskUnread.mjs';

const memory = () => { const map = new Map(); return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) }; };
const key = 'DocsBot_t_b_helpdesk', bot = { teamId: 't', historyKey: 'b' };
const reply = (id, minute, sender = 'agent') => ({ id, type: 'reply', sender, text: id, createdAt: new Date(minute * 60000).toISOString() });
const open = { mode: 'live', status: 'open', aiPaused: true };
function setup() {
  const storage = memory();
  storage.setItem(key, JSON.stringify({ conversationId: 'c', token: 'x' }));
  storage.setItem('DocsBot_b_conversationId', 'c');
  return storage;
}

test('counts only support replies the customer has not seen', () => {
  const storage = setup();
  markSupportSeen(storage, key, 'c', { ticket: open, messages: [reply('one', 1), reply('two', 2)] });
  // A live update carries only the newest message, and must not lose the earlier mark.
  markSupportSeen(storage, key, 'c', { ticket: open, messages: [] });
  const { at } = supportToWatch(storage, bot);
  assert.equal(countUnread([reply('one', 1), reply('two', 2)], at), 0);
  assert.equal(countUnread([reply('two', 2), reply('mine', 3, 'visitor'), { ...reply('note', 4), type: 'note' }, reply('three', 5)], at), 1);
});

test('watches only an open request that belongs to the current conversation', () => {
  const storage = setup();
  assert.equal(supportToWatch(storage, bot), null);
  markSupportSeen(storage, key, 'c', { ticket: null, messages: [] });
  assert.equal(supportToWatch(storage, bot), null);
  markSupportSeen(storage, key, 'c', { ticket: { ...open, status: 'resolved', aiPaused: false }, messages: [] });
  assert.equal(supportToWatch(storage, bot), null);
  markSupportSeen(storage, key, 'c', { ticket: open, messages: [] });
  assert.equal(supportToWatch(storage, bot).session.token, 'x');
  storage.setItem('DocsBot_b_conversationId', 'other');
  assert.equal(supportToWatch(storage, bot), null);
  storage.setItem('DocsBot_b_conversationId', 'c');
  clearSupportSeen(storage, key);
  assert.equal(supportToWatch(storage, bot), null);
});
