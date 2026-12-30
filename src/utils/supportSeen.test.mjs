import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeenReporter } from './supportSeen.mjs';

function setup(send) {
  const listeners = {}, sent = [];
  const page = { hidden: false, addEventListener: (name, run) => { listeners[name] = run; }, removeEventListener: name => { delete listeners[name]; } };
  const clock = { now: 0 };
  const reporter = createSeenReporter({ documentRef: page, now: () => clock.now, send: reply => { sent.push(reply.id); return send?.(reply); } });
  return { page, clock, sent, reporter, listeners };
}

test('a reply counts as seen once, only while the customer is there', () => {
  const { page, clock, sent, reporter, listeners } = setup();
  reporter.seen({ id: 'one' });
  reporter.seen({ id: 'one' });
  assert.deepEqual(sent, ['one']);
  page.hidden = true;
  reporter.seen({ id: 'two' });
  assert.deepEqual(sent, ['one']);
  page.hidden = false;
  listeners.visibilitychange();
  assert.deepEqual(sent, ['one', 'two']);
  // The page stays open, but nobody has used it for a while.
  clock.now = 61000;
  reporter.seen({ id: 'three' });
  assert.deepEqual(sent, ['one', 'two']);
  listeners.pointermove();
  assert.deepEqual(sent, ['one', 'two', 'three']);
  reporter.stop();
  assert.deepEqual(Object.keys(listeners), []);
});

test('a failed report is retried later, not on every movement', async () => {
  let fail = true;
  const { clock, sent, reporter, listeners } = setup(async () => { if (fail) throw new Error('offline'); });
  reporter.seen({ id: 'one' });
  await new Promise(resolve => setImmediate(resolve));
  listeners.pointermove();
  assert.deepEqual(sent, ['one']);
  fail = false;
  clock.now = 10000;
  listeners.pointermove();
  assert.deepEqual(sent, ['one', 'one']);
});
