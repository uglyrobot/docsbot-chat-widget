import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReply } from './replyFormat.mjs';

const walk = node => Array.isArray(node) ? node.flatMap(walk) : [node, ...walk(node.children || []), ...walk(node.items || []), ...walk(node.head || []), ...walk(node.rows || [])];
const all = text => walk(parseReply(text));
const links = text => all(text).filter(node => node.type === 'link').map(node => node.href);
const words = text => all(text).filter(node => node.text).map(node => node.text).join('');

test('links web addresses without swallowing punctuation or changing the text', () => {
  for (const [text, expected] of [
    ['See https://example.org/a?b=1.', ['https://example.org/a?b=1']],
    ['Roles (https://example.org/roles).', ['https://example.org/roles']],
    ['https://example.org/wiki/Team_(role) and http://example.org', ['https://example.org/wiki/Team_(role)', 'http://example.org']],
    ['No link here', []],
  ]) {
    assert.deepEqual(links(text), expected);
    assert.equal(words(text), text);
  }
});

test('never links another scheme or markup', () => {
  for (const text of ['javascript:alert(1)', 'data:text/html,x', '<a href="x">y</a>', 'https://', '[x](javascript:alert(1))', '[x](data:text/html,x)']) {
    assert.deepEqual(links(text), []);
    assert.equal(words(text), text);
  }
});

test('a link that names another address shows where it really goes', () => {
  assert.equal(words('[https://good.example](https://other.example)'), 'https://other.example');
  assert.equal(words('[Guide](https://good.example)'), 'Guide');
});

test('reads simple formatting and leaves ordinary symbols alone', () => {
  const types = text => all(text).map(node => node.type);
  assert.equal(words('\\- one\n2\\. two \\*x\\* C:\\.config'), '- one2. two *x* C:\\.config');
  assert.deepEqual(types('**a** and *b*'), ['p', 'strong', 'text', 'text', 'em', 'text']);
  const [intro, list, after] = parseReply('Do this:\n3. One\n4. Two\nThanks');
  assert.deepEqual([intro.type, list.type, list.start, list.items.length, after.type], ['p', 'list', 3, 2, 'p']);
  for (const text of ['2*3*4', '5 * price', 'snake_case_name __init__.py', '<b>x</b>']) assert.deepEqual(types(text), ['p', 'text']);
});
