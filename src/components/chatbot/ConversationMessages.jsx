import { createRef, Fragment, memo, useEffect, useState } from 'react';
import { BotChatMessageContent } from '../botChatMessage/BotChatMessage';
import { LeadCollectMessage } from '../leadCollectMessage/LeadCollectMessage';
import { Options } from '../options/Options';
import { UserChatMessage } from '../userChatMessage/UserChatMessage';
import { useChatbot } from '../chatbotContext/ChatbotContext';
import { getVisibleMessageKeys } from '../../utils/chatbotMessageState.mjs';
import { SupportAvatar } from './SupportAvatar';
import { linkParts } from '../../utils/helpdeskLinks.mjs';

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
	...props
}) {
	// Human replies are plain text with web links. Don't run bot markdown, ratings or UI actions.
	if (message.type === 'helpdesk_reply') return (
		<div ref={props.messageBoxRef} className="docsbot-helpdesk-row">
			<div className="docsbot-helpdesk-author">
				<SupportAvatar name={message.authorName} photo={message.authorPhoto} />
				<small dir="auto">{message.authorName || helpdeskLabels.helpdeskTeam}</small>
			</div>
			<div className="docsbot-helpdesk-reply">
			{message.message && <div dir="auto">{linkParts(message.message).map(({ text, href }, index) => href
				? <a key={index} href={href} target="_blank" rel="noopener noreferrer">{text}</a>
				: <Fragment key={index}>{text}</Fragment>)}</div>}
			{AttachmentList && message.helpdeskAttachments?.length > 0 && (
				<AttachmentList files={message.helpdeskAttachments} conversationId={conversationId} onDownload={onHelpdeskDownload} labels={helpdeskLabels} />
			)}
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
	return keys.map((key, index) => {
		const message = messages[key];
		const previous = index > 0 ? messages[keys[index - 1]] : null;
		if (message.id && !messagesRefs.current[message.id]) {
			messagesRefs.current[message.id] = createRef();
		}
		const messageBoxRef = messagesRefs.current[message.id];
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
				</Fragment>
			);
		}

		if (!message.conversationId && storedConversationId === undefined) {
			storedConversationId = getStoredConversationId();
		}
		return (
			<BotMessage
				{...botProps}
				key={key}
				message={message}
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
		);
	});
});
