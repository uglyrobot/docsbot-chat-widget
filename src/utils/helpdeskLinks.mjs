// Split a person's plain-text reply into text and full http(s) links. Keep the
// visible address equal to its destination and leave sentence punctuation out.
export function linkParts(value) {
  const parts = [];
  let end = 0;
  const add = text => { if (text) parts.push({ text }); };
  const source = String(value || '');
  for (const match of source.matchAll(/https?:\/\/[^\s<>"]+/gi)) {
    let text = match[0].replace(/[.,;:!?'’*\]]+$/, '');
    // Keep a closing bracket only when it belongs to the address.
    while (text.endsWith(')') && text.split(')').length > text.split('(').length) text = text.slice(0, -1).replace(/[.,;:!?]+$/, '');
    try { new URL(text); } catch { continue; }
    add(source.slice(end, match.index));
    parts.push({ text, href: text });
    end = match.index + text.length;
  }
  add(source.slice(end));
  return parts;
}
