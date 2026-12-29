import assert from 'node:assert/strict';
import test from 'node:test';
import { linkParts } from './helpdeskLinks.mjs';

const links = text => linkParts(text).filter(part => part.href).map(part => part.href);
const joined = text => linkParts(text).map(part => part.text).join('');

test('links web addresses without swallowing punctuation or changing the text', () => {
  for (const [text, expected] of [
    ['See https://example.org/a?b=1.', ['https://example.org/a?b=1']],
    ['Roles (https://example.org/roles).', ['https://example.org/roles']],
    ['https://example.org/wiki/Team_(role) and http://example.org', ['https://example.org/wiki/Team_(role)', 'http://example.org']],
    ['No link here', []],
  ]) {
    assert.deepEqual(links(text), expected);
    assert.equal(joined(text), text);
  }
});

test('never links another scheme or markup', () => {
  for (const text of ['javascript:alert(1)', 'data:text/html,x', '<a href="x">y</a>', 'https://', 'mailto:a@example.org']) {
    assert.deepEqual(links(text), []);
    assert.equal(joined(text), text);
  }
});
