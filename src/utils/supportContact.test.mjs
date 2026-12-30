import assert from 'node:assert/strict';
import test from 'node:test';
import { supportContact, supportContactFields } from './supportContact.mjs';

const labels = { helpdeskName: 'Your name', helpdeskEmailAddress: 'Your email address', helpdeskReturn: 'Here' };
const ask = options => supportContactFields({ metadata: {}, labels, ...options }).map(field => [field.key, field.required]);
const known = { name: 'Mira', email: 'mira@example.org' };
const lead = (...fields) => ({ enabled: true, fields });

test('asks for a name and email when lead collection is off or absent', () => {
	for (const leadCollect of [false, undefined, { enabled: false, fields: [{ key: 'company' }] }])
		assert.deepEqual(ask({ leadCollect }), [['name', true], ['email', true]]);
});
test('asks only for what is missing', () => {
	assert.deepEqual(ask({ metadata: { name: 'Mira' } }), [['email', true]]);
	assert.deepEqual(ask({ metadata: known }), []);
	assert.deepEqual(ask({ metadata: { first_name: 'Mira', email: 'mira@example.org' } }), []);
	assert.deepEqual(ask({ metadata: { ...known, email: 'mira' } }), [['email', true]]);
	assert.deepEqual(ask({ metadata: known, rejectedEmail: known.email }), [['email', true]]);
});
test('uses the configured form, and makes its name and email required', () => {
	const leadCollect = lead({ key: 'email', type: 'email', required: false }, { key: 'company', required: true });
	assert.deepEqual(ask({ leadCollect }), [['name', true], ['email', true], ['company', true]]);
	// Already collected at the start, with the optional email left empty.
	assert.deepEqual(ask({ leadCollect, collected: true, metadata: { name: 'Mira', company: 'Acme' } }), [['email', true]]);
	assert.deepEqual(ask({ leadCollect, collected: true, metadata: known }), []);
});
test('finds the email in a custom field and shortens a long name', () => {
	const leadCollect = lead({ key: 'work_email', type: 'email' });
	assert.deepEqual(supportContact({ name: 'a'.repeat(120), work_email: 'mira@example.org' }, leadCollect),
		{ name: 'a'.repeat(100), email: 'mira@example.org' });
});
