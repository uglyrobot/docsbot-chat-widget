import { createRef, Fragment, memo, useEffect, useState } from 'react';
import { BotChatMessageContent } from '../botChatMessage/BotChatMessage';
import { LeadCollectMessage } from '../leadCollectMessage/LeadCollectMessage';
import { Options } from '../options/Options';
import { UserChatMessage } from '../userChatMessage/UserChatMessage';
import { useChatbot } from '../chatbotContext/ChatbotContext';
import { getVisibleMessageKeys } from '../../utils/chatbotMessageState.mjs';
import { SupportAvatar, SupportTeam } from './SupportAvatar';
import { linkParts } from '../../utils/helpdeskLinks.mjs';

// Several replies in a row read as one turn: one avatar, and one time at the end.
const sameTurn = (a, b) => a?.type === 'helpdesk_reply' && b?.type === 'helpdesk_reply' &&
	a.authorName === b.authorName && Math.abs(b.timestamp - a.timestamp) < 300000;
const shortTime = value => {
	const date = new Date(value);
	return date.toDateString() === new Date().toDateString()
		? date.toLocaleTimeString(undefined, { timeStyle: 'short' })
		: date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};
const SupportEvent = ({ children }) => (
	<div className="docsbot-helpdesk-event">
		<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 13 4.5 4.5L19 7" /></svg>
		<span>{children}</span>
	</div>
);

// "Maya, Omar and Priya" in the visitor's own language.
const listNames = people => {
	const names = people.map(person => person.name);
	try { return new Intl.ListFormat(document.documentElement.lang || undefined, { type: 'conjunction' }).format(names); } catch { return names.join(', '); }
};

const UserMessage = memo(UserChatMessage);

// Reveal the lead prompt and form together after the loading delay.
function LeadPrompt({
	payload,
	messageBoxRef,
	onLeadCollectSubmit,
	onLeadCollectCancel,
	...props
}) {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		setReady(false);
		const timer = setTimeout(() => setReady(true), 1000);
		return () => clearTimeout(timer);
	}, [payload.id]);

	return (
		<>
			<BotChatMessageContent
				{...props}
				messageBoxRef={messageBoxRef}
				payload={{
					...payload,
					type: 'lead_collect_message',
					leadForm: undefined,
					loading: !ready
				}}
				onLeadCollectSubmit={() => {}}
				onLeadCollectRequest={() => false}
				onLeadCollectEscalated={() => {}}
				onLeadCollectCancel={() => {}}
			/>
			{ready && (
				<LeadCollectMessage
					payload={payload}
					messageBoxRef={messageBoxRef}
					onLeadCollectSubmit={onLeadCollectSubmit}
					onLeadCollectCancel={onLeadCollectCancel}
				/>
			)}
		</>
	);
}

// The reducer preserves unchanged message objects. Create the derived payload
// and message-specific handler only after React has compared the row props.
const BotMessage = memo(function BotMessage({
	message,
	isLast,
	conversationId,
	onLeadCollectSubmit,
	onHelpdeskDownload,
	AttachmentList,
	helpdeskLabels,
	onLeadCollectCancel,
	continues,
	continued,
	...props
}) {
	// Human replies are plain text with web links. Don't run bot markdown, ratings or UI actions.
	if (message.type === 'helpdesk_reply') return (
		<div ref={props.messageBoxRef} className="docsbot-helpdesk-row" data-continues={continues || undefined}>
			<div className="docsbot-helpdesk-author">
				<SupportAvatar name={message.authorName} photo={message.authorPhoto} />
				<small dir="auto">{message.authorName || helpdeskLabels.helpdeskTeam}</small>
			</div>
			<div className="docsbot-helpdesk-body">
			<div className="docsbot-helpdesk-reply">
			{message.message && <div dir="auto">{linkParts(message.message).map(({ text, href }, index) => href
				? <a key={index} href={href} target="_blank" rel="noopener noreferrer">{text}</a>
				: <Fragment key={index}>{text}</Fragment>)}</div>}
			{AttachmentList && message.helpdeskAttachments?.length > 0 && (
				<AttachmentList files={message.helpdeskAttachments} conversationId={conversationId} onDownload={onHelpdeskDownload} labels={helpdeskLabels} />
			)}
			</div>
			{!continued && Number.isFinite(message.timestamp) && <time dateTime={new Date(message.timestamp).toISOString()}>{shortTime(message.timestamp)}</time>}
			</div>
		</div>
	);
	const Content =
		message.type === 'lead_collect' ? LeadPrompt : BotChatMessageContent;
	return (
		<div>
			<Content
				{...props}
				payload={{ ...message, isLast, conversationId }}
				hasNextMessage={!isLast}
				onLeadCollectSubmit={(data, event) =>
					onLeadCollectSubmit(message, data, event)
				}
				onLeadCollectCancel={() => onLeadCollectCancel?.(message)}
			/>
			{AttachmentList && message.helpdeskAttachments?.length > 0 && (
				<AttachmentList files={message.helpdeskAttachments} conversationId={conversationId} onDownload={onHelpdeskDownload} labels={helpdeskLabels} />
			)}
			{message.options && <Options options={message.options} />}
		</div>
	);
});

// Draft edits don't change the transcript. On a stream update only the list
// reads the changing context, so completed rows can skip rendering.
export const ConversationMessages = memo(function ConversationMessages({
	messagesRefs,
	getStoredConversationId,
	uiActionsPending,
	staffTypingName,
	staffPhoto,
	supportSent,
	supportReturnedAfter,
	supportWaiting,
	...botProps
}) {
	const {
		state: { messages, chatHistory },
		dispatch
	} = useChatbot();
	const keys = getVisibleMessageKeys(messages);
	const firstBotKey = keys.find((key) => messages[key].variant === 'chatbot');
	const pending =
		uiActionsPending ||
		keys.some((key) => {
			const message = messages[key];
			return (
				message.loading ||
				message.streaming ||
				message.type === 'lead_collect'
			);
		});

	// Older messages may lack their own ID. Only read storage when needed,
	// and reuse the result (including null) for the rest of this render.
	let storedConversationId;
	const last = messages[keys.at(-1)];
	const rows = keys.map((key, index) => {
		const message = messages[key];
		const previous = index > 0 ? messages[keys[index - 1]] : null;
		if (message.id && !messagesRefs.current[message.id]) {
			messagesRefs.current[message.id] = createRef();
		}
		const messageBoxRef = messagesRefs.current[message.id];
		const returned = key === supportReturnedAfter && <SupportEvent>{botProps.helpdeskLabels.helpdeskReturned}</SupportEvent>;
		if (message.variant !== 'chatbot') {
			return (
				<Fragment key={key}>
				<UserMessage
					loading={message.loading}
					message={message.message || (message.helpdeskAttachments?.length ? botProps.helpdeskLabels.helpdeskAttach : '')}
					imageUrls={message.imageUrls}
					audio={message.audio}
					messageBoxRef={messageBoxRef}
					consecutive={previous?.variant === 'user'}
				/>
				{botProps.AttachmentList && message.helpdeskAttachments?.length > 0 && (
					<div className="docsbot-helpdesk-sent">
						<botProps.AttachmentList files={message.helpdeskAttachments} conversationId={message.conversationId} onDownload={botProps.onHelpdeskDownload} labels={botProps.helpdeskLabels} />
					</div>
				)}
				{returned}
				</Fragment>
			);
		}

		if (!message.conversationId && storedConversationId === undefined) {
			storedConversationId = getStoredConversationId();
		}
		return (
			<Fragment key={key}>
			<BotMessage
				{...botProps}
				message={message}
				continues={sameTurn(previous, message)}
				continued={sameTurn(message, messages[keys[index + 1]])}
				isLast={index === keys.length - 1}
				firstBotMessage={key === firstBotKey}
				repeatedBotMessage={previous?.variant === 'chatbot'}
				conversationId={
					message.conversationId || storedConversationId || null
				}
				dispatch={dispatch}
				chatHistory={chatHistory}
				messageBoxRef={messageBoxRef}
				uiActionsPending={pending}
			/>
			{returned}
			</Fragment>
		);
	});
	return (
		<>
			{rows}
			{supportWaiting && botProps.supportTeam?.length > 0 && <div className="docsbot-helpdesk-intro">
				<SupportTeam people={botProps.supportTeam} />
				<strong dir="auto">{listNames(botProps.supportTeam)}</strong>
			</div>}
			{supportSent && <SupportEvent>{botProps.helpdeskLabels.ticketSubmitted}</SupportEvent>}
			{staffTypingName && (
				<div className="docsbot-helpdesk-row" aria-hidden="true"
					data-continues={(last?.type === 'helpdesk_reply' && last.authorName === staffTypingName) || undefined}>
					<div className="docsbot-helpdesk-author">
						<SupportAvatar name={staffTypingName} photo={staffPhoto} />
						<small dir="auto">{staffTypingName}</small>
					</div>
					<div className="docsbot-helpdesk-reply docsbot-helpdesk-dots"><i /><i /><i /></div>
				</div>
			)}
		</>
	);
});
