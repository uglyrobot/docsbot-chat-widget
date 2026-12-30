// Simple formatting for staff replies: bold, italic, lists, links, headings,
// quotes, code and tables, written as light Markdown. The inbox, the chat
// widget and emails share this parser so a reply looks the same everywhere.
// This is the parser from docsbot-site/src/utils/replyFormat.mjs. Keep both the same.
//
// Input is untrusted text. HTML is never interpreted, only http(s) and mailto
// links are recognised, and renderers build their output from the tree below.
const MAX_DEPTH = 6
const wordChar = char => Boolean(char) && /[A-Za-z0-9]/.test(char)
const spaced = char => !char || /\s/.test(char)
const LINK = /!?\[([^[\]\n]{0,500})\]\(<?((?:https?:\/\/|mailto:)(?:[^\s()<>"]|\([^\s()<>"]*\))+)>?(?:[ \t]+"[^"\n]*")?\)/iy
const ADDRESS = /https?:\/\/[^\s<>"]+/iy
const LIST = /^([ \t]*)([-*+•]|\d{1,4}[.)])[ \t]+(\S.*)$/

export function safeUrl(value) {
    try {
        const url = new URL(value)
        return ['http:', 'https:', 'mailto:'].includes(url.protocol) && !url.username && !url.password ? value : null
    } catch { return null }
}

// Leave sentence punctuation out of a bare address. Keep a closing bracket
// only when it belongs to the address.
function trimAddress(value) {
    let url = value.replace(/[.,;:!?'’*_~`\]|]+$/, '')
    while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1).replace(/[.,;:!?'’*_~`\]|]+$/, '')
    return url
}

const plain = nodes => nodes.map(node => node.children ? plain(node.children) : node.type === 'br' ? ' ' : node.text || '').join('')

function inline(source, depth = 0, linked = false) {
    const nodes = [], missing = new Set()
    let text = '', i = 0
    const flush = () => { if (text) nodes.push({ type: 'text', text }); text = '' }
    const push = node => { flush(); nodes.push(node) }
    const wrap = (mark, allowed, make) => {
        if (depth >= MAX_DEPTH || missing.has(mark) || !allowed || !source.startsWith(mark, i) || spaced(source[i + mark.length]) ||
            source[i + mark.length] === mark[0]) return false
        let end = source.indexOf(mark, i + mark.length + 1)
        // Bold may end inside a word. Single marks may not, so 2*3*4 and snake_case stay as typed.
        while (end > 0 && (spaced(source[end - 1]) || source[end - 1] === '\\' || (mark.length === 1 &&
            (wordChar(source[end + 1]) || source[end + 1] === mark || source[end - 1] === mark)))) end = source.indexOf(mark, end + 1)
        if (end < 0) { missing.add(mark); return false }
        push(make(inline(source.slice(i + mark.length, end), depth + 1, linked)))
        i = end + mark.length
        return true
    }
    while (i < source.length) {
        const char = source[i], before = source[i - 1]
        // The second kind stops a line from starting a list or quote. Elsewhere, as in C:\.config, it stays.
        if (char === '\\' && (/[*_`[\]|~#]/.test(source[i + 1] || '') || (/[-+>•.)]/.test(source[i + 1] || '') &&
            /(?:^|\n)\d{0,4}$/.test(i > 5 ? source.slice(i - 5, i) : '\n' + source.slice(0, i))))) { text += source[i + 1]; i += 2; continue }
        if (char === '\n') { push({ type: 'br' }); i++; continue }
        if (char === '`' && !missing.has('`')) {
            const end = source.indexOf('`', i + 1)
            if (end < 0) missing.add('`')
            else if (end > i + 1 && !source.slice(i, end).includes('\n')) { push({ type: 'code', text: source.slice(i + 1, end) }); i = end + 1; continue }
        }
        if (!linked && (char === '[' || (char === '!' && source[i + 1] === '['))) {
            LINK.lastIndex = i
            const match = LINK.exec(source), href = match && safeUrl(match[2])
            if (href) {
                const children = inline(match[1], depth + 1, true), label = plain(children).trim()
                // Never show one address and open another.
                const honest = label && !/^(?:https?:\/\/|www\.)/i.test(label)
                push({ type: 'link', href, children: honest ? children : [{ type: 'text', text: href.replace(/^mailto:/i, '') }] })
                i = LINK.lastIndex
                continue
            }
        }
        if (!linked && (char === 'h' || char === 'H') && !wordChar(before)) {
            ADDRESS.lastIndex = i
            const match = ADDRESS.exec(source), href = match && trimAddress(match[0])
            if (href && safeUrl(href)) {
                // <https://…> is a common way to write a link. Drop its brackets.
                const bracketed = before === '<' && source[i + href.length] === '>'
                if (bracketed) text = text.slice(0, -1)
                push({ type: 'link', href, children: [{ type: 'text', text: href }] })
                i += href.length + (bracketed ? 1 : 0)
                continue
            }
        }
        if (char === '*' && (wrap('***', true, children => ({ type: 'strong', children: [{ type: 'em', children }] })) ||
            wrap('**', !/\d/.test(before || ''), children => ({ type: 'strong', children })) ||
            wrap('*', !wordChar(before) && before !== '*', children => ({ type: 'em', children })))) continue
        if (char === '_' && wrap('_', !wordChar(before) && before !== '_', children => ({ type: 'em', children }))) continue
        if (char === '~' && wrap('~~', true, children => ({ type: 'del', children }))) continue
        text += char
        i++
    }
    flush()
    return nodes
}

// No lookbehind here: older Safari cannot load a file that contains one.
const cells = line => {
    const parts = ['']
    for (const piece of line.trim().replace(/^\|/, '').split('|')) {
        if (parts.at(-1).endsWith('\\')) parts[parts.length - 1] += '|' + piece
        else parts.push(piece)
    }
    parts.shift()
    if (parts.length > 1 && !parts.at(-1).trim()) parts.pop()
    return parts.map(cell => cell.trim())
}
const divider = line => Boolean(line?.includes('-') && line.includes('|')) && cells(line).every(cell => /^:?-+:?$/.test(cell))
const rule = line => /^ {0,3}(?:-[ \t]*){3,}$|^ {0,3}(?:\*[ \t]*){3,}$|^ {0,3}(?:_[ \t]*){3,}$/.test(line)
const indent = line => /^[ \t]*/.exec(line)[0].replace(/\t/g, '    ').length

function blocks(lines, depth = 0) {
    const out = []
    let i = 0
    const fence = at => {
        const open = /^[ \t]*(`{3,}|~{3,})[^`]*$/.exec(lines[at] || '')
        if (!open) return -1
        for (let end = at + 1; end < lines.length; end++)
            if (lines[end].trim().startsWith(open[1]) && !lines[end].trim().slice(open[1].length).replace(/[`~]/g, '')) return end
        return -1
    }
    const starts = at => {
        const line = lines[at]
        return /^ {0,3}#{1,6}[ \t]+\S/.test(line) || rule(line) || /^ {0,3}>/.test(line) || fence(at) > 0 ||
            (line.includes('|') && divider(lines[at + 1])) || LIST.test(line)
    }
    while (i < lines.length) {
        const line = lines[i]
        if (!line.trim()) { i++; continue }
        const close = fence(i)
        if (close > 0) {
            out.push({ type: 'pre', text: lines.slice(i + 1, close).join('\n') })
            i = close + 1
            continue
        }
        const heading = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/.exec(line)
        if (heading) {
            out.push({ type: 'heading', level: heading[1].length, children: inline(heading[2].replace(/[ \t]+#+[ \t]*$/, '')) })
            i++
            continue
        }
        if (rule(line)) { out.push({ type: 'rule' }); i++; continue }
        if (line.includes('|') && divider(lines[i + 1])) {
            const head = cells(line), rows = []
            for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]))
            out.push({ type: 'table', head: head.map(cell => inline(cell)), rows: rows.map(row => head.map((_, at) => inline(row[at] || ''))) })
            continue
        }
        if (/^ {0,3}>/.test(line) && depth < MAX_DEPTH) {
            const inner = []
            for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) inner.push(lines[i].replace(/^ {0,3}> ?/, ''))
            out.push({ type: 'quote', children: blocks(inner, depth + 1) })
            continue
        }
        const first = depth < MAX_DEPTH && LIST.exec(line)
        if (first) {
            const base = indent(line), ordered = /\d/.test(first[2]), items = []
            while (i < lines.length) {
                const item = LIST.exec(lines[i])
                if (!item || indent(lines[i]) > base + 1 || indent(lines[i]) < base || /\d/.test(item[2]) !== ordered) break
                const inner = [item[3]]
                let next = ++i
                // Only indented lines belong to an item. People start a new paragraph without a blank line.
                for (; next < lines.length; next++) {
                    if (!lines[next].trim()) continue
                    if (indent(lines[next]) < base + 2) break
                    while (i <= next) inner.push(lines[i++])
                }
                const margin = Math.min(...inner.slice(1).filter(row => row.trim()).map(indent), 8)
                items.push(blocks(inner.map((row, at) => at ? row.replace(/\t/g, '    ').slice(margin) : row), depth + 1))
                // A blank line between two items of the same list keeps it one list.
                const following = LIST.exec(lines[next] || '')
                if (next < lines.length && following && indent(lines[next]) >= base && indent(lines[next]) <= base + 1 && /\d/.test(following[2]) === ordered) i = next
            }
            // "- Maya" at the end of a message is a sign-off, not a list.
            const signed = !depth && !ordered && first[2] === '-' && items.length === 1 && out.length > 0 &&
                lines.slice(i).every(row => !row.trim()) && first[3].split(/\s+/).length <= 3 && items[0].length === 1
            if (signed) out.push({ type: 'p', children: inline(line.trim()) })
            else out.push({ type: 'list', ordered, ...(ordered && { start: parseInt(first[2], 10) }), items })
            continue
        }
        const paragraph = [line.trimStart()]
        for (i++; i < lines.length && lines[i].trim() && !starts(i); i++) paragraph.push(lines[i])
        out.push({ type: 'p', children: inline(paragraph.map(row => row.trimEnd()).join('\n')) })
    }
    return out
}

export const parseReply = value => blocks(String(value ?? '').replace(/\r\n?/g, '\n').split('\n'))
