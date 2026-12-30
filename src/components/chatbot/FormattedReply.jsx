import { Fragment, useMemo } from 'react';
import { parseReply } from '../../utils/replyFormat.mjs';

const inline = nodes => nodes.map((node, at) => {
	if (node.type === 'text') return <Fragment key={at}>{node.text}</Fragment>;
	if (node.type === 'br') return <br key={at} />;
	if (node.type === 'code') return <code key={at}>{node.text}</code>;
	if (node.type === 'link') return <a key={at} href={node.href} title={node.href} target="_blank" rel="noopener noreferrer">{inline(node.children)}</a>;
	const Tag = node.type;
	return <Tag key={at}>{inline(node.children)}</Tag>;
});

const block = (node, at) => {
	if (node.type === 'pre') return <pre key={at}>{node.text}</pre>;
	if (node.type === 'rule') return <hr key={at} />;
	if (node.type === 'quote') return <blockquote key={at} dir="auto">{node.children.map(block)}</blockquote>;
	if (node.type === 'heading') return <p key={at} dir="auto"><strong>{inline(node.children)}</strong></p>;
	if (node.type === 'table') return (
		<div key={at} className="docsbot-helpdesk-table" tabIndex={0}>
			<table>
				<thead><tr>{node.head.map((cell, index) => <th key={index} dir="auto">{inline(cell)}</th>)}</tr></thead>
				<tbody>{node.rows.map((row, index) => <tr key={index}>{row.map((cell, spot) => <td key={spot} dir="auto">{inline(cell)}</td>)}</tr>)}</tbody>
			</table>
		</div>
	);
	if (node.type === 'list') {
		const Tag = node.ordered ? 'ol' : 'ul';
		return <Tag key={at} dir="auto" {...(node.ordered && { start: node.start })}>{node.items.map((item, index) => <li key={index} dir="auto">{item.map(block)}</li>)}</Tag>;
	}
	return <p key={at} dir="auto">{inline(node.children)}</p>;
};

// A person's reply. Simple formatting only, built from parsed text and never from HTML.
export function FormattedReply({ text }) {
	const tree = useMemo(() => parseReply(text), [text]);
	return <div className="docsbot-helpdesk-text">{tree.map(block)}</div>;
}
