// A help desk request always needs someone to answer: a name and an email.
// Lead collection may already have them, ask for more, or be turned off.
const NAME_KEYS = ['name', 'fullName', 'full_name', 'alias'];
const text = value => (typeof value === 'string' ? value.trim() : '');
const isEmail = value => value.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value);
const leadFields = leadCollect => (leadCollect && leadCollect.enabled !== false && Array.isArray(leadCollect.fields)
	? leadCollect.fields.filter(field => field?.key) : []);
const asksName = field => NAME_KEYS.includes(field.key);
const asksEmail = field => field.key === 'email' || field.type === 'email';

export function supportContact(metadata = {}, leadCollect, rejectedEmail) {
	const name = NAME_KEYS.map(key => text(metadata[key])).find(Boolean) ||
		[metadata.firstName || metadata.first_name, metadata.lastName || metadata.last_name].map(text).filter(Boolean).join(' ');
	const email = ['email', ...leadFields(leadCollect).filter(asksEmail).map(field => field.key)]
		.map(key => text(metadata[key])).find(value => isEmail(value) && value !== rejectedEmail);
	return { ...(name && { name: name.slice(0, 100) }), ...(email && { email }) };
}

// What is still missing before a person can take over. Empty means nothing.
export function supportContactFields({ metadata, leadCollect, collected, labels, rejectedEmail, emailReplies }) {
	const contact = supportContact(metadata, leadCollect, rejectedEmail);
	const configured = collected ? [] : leadFields(leadCollect);
	const hasName = Boolean(contact.name) || configured.some(asksName);
	const hasEmail = Boolean(contact.email) || configured.some(asksEmail);
	return [
		...(hasName ? [] : [{ key: 'name', label: labels.helpdeskName, type: 'text', required: true, maxLength: 100, autocomplete: 'name' }]),
		...(hasEmail ? [] : [{ key: 'email', label: labels.helpdeskEmailAddress, type: 'email', required: true, maxLength: 254, autocomplete: 'email' }]),
		...configured
	].map(field => ({
		...field,
		...((asksName(field) && !contact.name) || (asksEmail(field) && !contact.email) ? { required: true } : {}),
		...(asksEmail(field) && !field.help ? { help: emailReplies ? labels.helpdeskReturnEmail : labels.helpdeskReturn } : {})
	}));
}
