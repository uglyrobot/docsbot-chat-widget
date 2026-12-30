import { HelpdeskControls, HelpdeskFiles, HelpdeskUploadButton, useHelpdeskFiles } from './HelpdeskControls';
import { getApiBaseUrl } from '../../utils/apiBaseUrl.mjs';
import { clearSupportSeen, markSupportSeen } from '../../utils/helpdeskUnread.mjs';
import { startHelpdeskRealtime } from '../../utils/helpdeskRealtime.mjs';
import { liveReplyDelta, isNativeConversationId, helpdeskFetch, helpdeskStorageKey, readHelpdeskSession, isLiveHelpdesk, staffPhotoUrl, publicSupportTeam, publicHelpdeskMessages, publicHelpdeskAttachments, safeHelpdeskFilename } from '../../utils/helpdeskSession.mjs';
import { decodeAnswerDelta } from '../../utils/answerDelta.mjs';
import { preloadOpenUIRenderer } from '../generativeUi/OpenUIResponse';
import { observeMessageViewport } from '../../utils/observeMessageViewport.mjs';
/** @format */

import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	Suspense
} from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useChatbot } from '../chatbotContext/ChatbotContext';
import { useConfig } from '../configContext/ConfigContext';
import { ConversationMessages } from './ConversationMessages';
import { Loader } from '../loader/Loader';
import clsx from 'clsx';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
	faXmark,
	faRefresh,
	faPaperPlane,
	faChevronDown,
	faTimes,
	faMicrophone,
	faCheck
} from '@fortawesome/free-solid-svg-icons';
import { faImage } from '@fortawesome/free-regular-svg-icons';
import {
	Emitter,
	decideAccessibleTextColor,
	decideBrandForeground,
	decideTextColor,
	deriveDarkBrandSurface,
	getContrastSafeAccentForSurfaces,
	scrollToBottom,
	mergeIdentifyMetadata
} from '../../utils/utils';
import {
	agentActivityFromSseEvent,
	parseToolCallPayload,
	isCalendlyToolCallName,
	isCalComToolCallName,
	isTidyCalToolCallName
} from '../../utils/agentActivityFromSse';
import { sanitizeRestoredConversation } from '../../utils/chatbotMessageState.mjs';
import {
	cleanupExpiredDocsBotLocalStorage,
	isStorageQuotaError,
	safeSetLocalStorageJson,
	trimPersistedChatHistory,
	trimPersistedConversationMessages
} from '../../utils/localStoragePersistence.mjs';
import { supportContact, supportContactFields } from '../../utils/supportContact.mjs';
import { createSeenReporter } from '../../utils/supportSeen.mjs';
import { dispatchLeadCaptureEvent } from '../../utils/widgetDomEvents.mjs';
import {
	mapChatHistoryStrings,
	mapChatHistoryStringsSync
} from '../../utils/chatHistoryTransforms.mjs';
import {
	createPiiRedactionGuard,
	createPiiRedactionSessionStorageEnvelope,
	exportPiiRedactionGuardSession,
	getPiiRedactionSessionStorageKey,
	isPiiRedactionEnabled,
	readPiiRedactionSessionStorageEnvelope
} from '../../utils/piiRedaction.mjs';
import { loadCalendlyWidgetScript } from '../../utils/calendly';
import { loadTidyCalWidgetScript } from '../../utils/tidycal';
import { LazyStreamdown } from '../streamdown/LazyStreamdown';
import DocsBotLogo from '../../assets/images/docsbot-logo.svg';
import { fetchEventSource } from '@microsoft/fetch-event-source';
import { VoiceCallView } from '../voiceCall/VoiceCallView';
import { VoiceOrb } from '../voiceCall/VoiceOrb';
import {
	buildVoiceCallHistoryItems,
	mergeVoiceLookupSourcesIntoMessages,
	orderVoiceHangupMessages,
	queuePendingVoiceLookupSources,
	takePendingVoiceLookupSourcesForAgent,
	upsertVoiceTranscriptHistory,
	upsertVoiceTranscriptMessageMap
} from '../../utils/voiceCallHistory.mjs';
import { VOICE_CALL_STATUS } from '../../utils/voiceRealtimeState.mjs';
import { primeSharedVoiceToolWorkingChime } from '../../utils/voiceToolWorkingChime.mjs';
import voiceToolWorkingSrc from '../../assets/audio/voiceToolWorkingSrc.mjs';
import voiceToolSearchingSrc from '../../assets/audio/voiceToolSearchingSrc.mjs';
import {
	clearPendingStartVoiceCall,
	takePendingStartVoiceCall
} from '../../utils/voiceCallJsApi.mjs';
import {
	isMicrophoneBlockedByPermissionsPolicy,
	isMicrophoneDisallowedByEmbeddedPagePolicy
} from '../../utils/microphonePermissions.mjs';

// Define error classes for fetchEventSource
class RetriableError extends Error {}
class FatalError extends Error {}

function resolveSchedulerEmbedForToolCall(toolCall, enabledProviders) {
	const toolName = toolCall?.name;
	const params = parseSchedulerPayload(toolCall?.params);
	if (!params?.eventPath) {
		return null;
	}

	if (enabledProviders?.calendly && isCalendlyToolCallName(toolName)) {
		return buildSchedulerEmbed('calendly', params);
	}

	if (enabledProviders?.calcom && isCalComToolCallName(toolName)) {
		return buildSchedulerEmbed('calcom', params);
	}

	if (enabledProviders?.tidycal && isTidyCalToolCallName(toolName)) {
		return buildSchedulerEmbed('tidycal', params);
	}

	return null;
}

function resolveSchedulerEmbedForEventType(
	eventType,
	eventData,
	enabledProviders
) {
	const normalized = String(eventType || '')
		.trim()
		.toLowerCase();
	if (!normalized) return null;
	const payload = parseSchedulerPayload(eventData);
	if (!payload?.eventPath) return null;

	if (enabledProviders?.calendly && normalized === 'calendly') {
		return buildSchedulerEmbed('calendly', payload);
	}

	if (enabledProviders?.calcom && normalized === 'calcom') {
		return buildSchedulerEmbed('calcom', payload);
	}

	if (enabledProviders?.tidycal && normalized === 'tidycal') {
		return buildSchedulerEmbed('tidycal', payload);
	}

	return null;
}

function buildSchedulerEmbed(provider, payload) {
	const eventPath =
		typeof payload?.eventPath === 'string' ? payload.eventPath.trim() : '';
	if (!eventPath) {
		return null;
	}

	return {
		provider,
		path: eventPath,
		hideEventDetails: Boolean(payload?.hideEventDetails),
		hideCookieBanner: Boolean(payload?.hideCookieBanner),
		hideEventDetail: Boolean(payload?.hideEventDetail)
	};
}

function parseSchedulerPayload(payload) {
	if (!payload) return null;
	if (typeof payload === 'string') {
		try {
			return JSON.parse(payload);
		} catch {
			return null;
		}
	}
	return typeof payload === 'object' ? payload : null;
}

function parseToolCallDataPayload(params) {
	if (params == null) return null;
	if (typeof params === 'string') {
		try {
			return JSON.parse(params);
		} catch {
			return params;
		}
	}
	return typeof params === 'object' ? params : null;
}

function isEmptyReasoningEvent(rawData) {
	let parsed = rawData;
	if (typeof parsed === 'string') {
		try {
			parsed = JSON.parse(parsed);
		} catch {
			parsed = { text: parsed };
		}
	}
	const text =
		parsed && typeof parsed === 'object' && parsed.text != null
			? String(parsed.text)
			: '';
	return text.replace(/\*\*/g, '').trim().length === 0;
}

function isSchedulerEnabled(toggleOrPath) {
	if (toggleOrPath === true) return true;
	if (toggleOrPath === false || toggleOrPath == null) return false;
	return typeof toggleOrPath === 'string' && Boolean(toggleOrPath.trim());
}

function isSameSchedulerEmbed(a, provider, path) {
	return a && a.provider === provider && a.path === path;
}

// Keep row props stable without closing over an old draft, identity or history.
function useMessageAction(action) {
	const latest = useRef(action);
	useLayoutEffect(() => {
		latest.current = action;
	});
	return useCallback((...args) => latest.current(...args), []);
}

const HelpdeskIcon = ({ kind }) => (
	<svg className="docsbot-helpdesk-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
		{kind === 'file' ? <><path d="M6.5 3.5h7l4 4v13h-11z"/><path d="M13.5 3.5v4h4M9 12h6M9 15.5h6"/></> : kind === 'waiting' ? <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></> : kind === 'error' ? <><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16.5h.01"/></> : <><circle cx="12" cy="12" r="9"/><path d="M8 12.2l2.6 2.6 5.4-5.5"/></>}
	</svg>
);

const HelpdeskAttachments = ({ files, conversationId, onDownload, labels }) => {
	const [busyId, setBusyId] = useState(null);
	const [failed, setFailed] = useState(false);
	if (!Array.isArray(files) || files.length === 0) return null;
	return <div className="docsbot-helpdesk-files">
		{files.map((file) => <button type="button" className="docsbot-helpdesk-file" key={file.id} disabled={busyId !== null}
			aria-busy={busyId === file.id} onClick={async () => {
				setBusyId(file.id);
				try { await onDownload(file, conversationId); setFailed(false); }
				catch { setFailed(true); }
				finally { setBusyId(null); }
			}}><span className="docsbot-helpdesk-file-icon"><HelpdeskIcon kind="file" /></span><span className="docsbot-helpdesk-file-name" dir="auto">{safeHelpdeskFilename(file.name)}</span><svg className="docsbot-helpdesk-download-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="M12 4v10m-4-4 4 4 4-4M5 17v3h14v-3" /></svg></button>)}
		{failed && <div className="docsbot-helpdesk-inline-error" role="alert"><HelpdeskIcon kind="error" /><span>{labels.helpdeskError}</span></div>}
	</div>;
};

export const Chatbot = ({ isOpen, setIsOpen, isEmbeddedBox, chatPanelId }) => {
	// Embedded pages can disallow storage. Keep the visitor capability scoped
	// to this widget instance if the browser denies access.
	const [localStorage] = useState(() => {
		try {
			const storage = window.localStorage;
			storage.getItem('DocsBot_storage_check');
			return storage;
		} catch {
			const memory = new Map();
			return {
				get length() { return memory.size; },
				key: index => Array.from(memory.keys())[index] ?? null,
				getItem: key => memory.get(key) ?? null,
				setItem: (key, value) => memory.set(key, String(value)),
				removeItem: key => memory.delete(key)
			};
		}
	});
	const [chatInput, setChatInput] = useState('');
	const [selectedImages, setSelectedImages] = useState([]);
	const [imageUrls, setImageUrls] = useState([]);
	const [isDragging, setIsDragging] = useState(false);
	const { dispatch, state } = useChatbot();
	const {
		color,
		teamId,
		botId,
		storageScope,
		signature,
		botName,
		botIcon,
		description,
		branding,
		labels,
		alignment,
		questions,
		identify,
		horizontalMargin,
		verticalMargin,
		logo,
		headerAlignment,
		hideHeader,
		inputLimit,
		contextItems,
		isAgent, // If new agent api is enabled
		showAgentActivity, // false hides reasoning/tool_call status line (default true)
		reasoningEffort, // Optional reasoning_effort override
		useFeedback, // If feedback collection is enabled
		useEscalation, // If escalation collection is enabled
		helpdesk,
		useImageUpload: configuredImageUpload, // If image upload is enabled
		useAudioUpload, // If audio message recording is enabled
		useVoiceAgent, // Server-gated browser Realtime voice calling
		useWebSearch, // If agent web search tool is enabled (API)
		useCustomButtons, // Agent API: request custom_button terminal events
		useGenerativeUI, // Opt-in OpenUI Lang output from the Agent API
		inlineMediaSourcePlayer,
		useCalendly,
		useCalCom,
		useTidyCal,
		keepFooterVisible,
		localDev,
		localApiBase,
		testing,
		allowedDomains,
		linkSafetyEnabled,
		leadCollect,
		updateIdentity,
		getCurrentLabels,
		supportCallback,
		supportLink,
		browserLocaleTag,
		browserRequestLanguageTag,
		piiRedaction,
		effectiveTheme
	} = useConfig();
	const historyKey = storageScope ? botId + "-" + storageScope : botId;
	const ref = useRef();
	const inputRef = useRef();
	const focusInputAfterResetRef = useRef(false);
	const fileInputRef = useRef(null);
	const mediaRecorderRef = useRef(null);
	const audioChunksRef = useRef([]);
	const discardAudioOnStopRef = useRef(false);
	const recordingTimerRef = useRef(null);
	const recordingStartedAtRef = useRef(0);
	const audioContextRef = useRef(null);
	const audioSourceRef = useRef(null);
	const audioAnalyserRef = useRef(null);
	const audioAnalysisFrameRef = useRef(null);
	const lastAudioWaveformUpdateRef = useRef(0);
	const chatInputId = useId();
	const chatInputLabelId = useId();
	const mediaMatch = window.matchMedia('(min-width: 480px)');
	const messagesRefs = useRef({});
	const followSupportReplyRef = useRef(null);
	const [isFetching, setIsFetching] = useState(false);
	const [helpdeskTicket, setHelpdeskTicket] = useState(null);
	const [supportMode, setSupportMode] = useState(null);
	const [supportTeam, setSupportTeam] = useState(null);
	const [supportEmails, setSupportEmails] = useState(false);
	const supportSeenRef = useRef(null);
	const supportContactRef = useRef({});
	const rejectedEmailRef = useRef(null);
	const [helpdeskSession, setHelpdeskSession] = useState(null);
	const [helpdeskError, setHelpdeskError] = useState(false);
	const [helpdeskAgentReplied, setHelpdeskAgentReplied] = useState(false);
	// Where the conversation went back to AI, so the note stays at that point.
	const [helpdeskReturnedAfter, setHelpdeskReturnedAfter] = useState(null);
	const helpdeskSessionRef = useRef(null);
	const helpdeskInitRef = useRef(null);
	const helpdeskGenerationRef = useRef(0);
	const helpdeskRetryRef = useRef(null);
	const helpdeskTurnRef = useRef(null);
	const helpdeskRealtimeStopRef = useRef(null);
	const helpdeskSnapshotSequenceRef = useRef(0);
	const helpdeskLatestSnapshotRef = useRef(null);
	const [helpdeskSessionInvalid, setHelpdeskSessionInvalid] = useState(false);
	const helpdeskEnabled = isAgent && helpdesk?.enabled === true;
	const helpdeskKey = helpdeskStorageKey(teamId, historyKey);
	const liveSupport = isLiveHelpdesk(helpdeskTicket);
	const [typingStaff, setTypingStaff] = useState([]);
	const liveChat = liveSupport && helpdeskTicket?.mode === 'live';
	useEffect(() => {
		if (!liveChat || (!isOpen && !isEmbeddedBox)) helpdeskRealtimeStopRef.current?.typing(false);
	}, [liveChat, isOpen, isEmbeddedBox]);
	const movedToEmail = helpdeskTicket?.movedToEmail === true;
	const uploads = useHelpdeskFiles(liveSupport);
	const useImageUpload = configuredImageUpload && !liveSupport && !movedToEmail;
	const conversationIdStorageKey = `DocsBot_${historyKey}_conversationId`;
	// Ordinary saved messages may already have an ID even in an embed that
	// blocks fallback storage. Only consult the fallback after finding a
	// capability for this bot, or when the visitor starts a new request.
	const getHelpdeskSession = () => {
		// Without Agent Mode there is no help desk, not even for a saved request.
		if (!isAgent) return null;
		try {
			return readHelpdeskSession(localStorage, helpdeskKey, () => localStorage.getItem(conversationIdStorageKey));
		} catch { return null; }
	};
	const restoredHelpdesk = Boolean(getHelpdeskSession());
	const helpdeskActive = helpdeskEnabled || restoredHelpdesk;
	const [isAtBottom, setIsAtBottom] = useState(true);
	const [pendingTopScrollMessageId, setPendingTopScrollMessageId] =
		useState(null);
	const [anchoredTopScrollMessageId, setAnchoredTopScrollMessageId] =
		useState(null);
	const [bottomScrollSpacerHeight, setBottomScrollSpacerHeight] = useState(0);
	const anchoredTopScrollClientHeightRef = useRef(null);
	const [isCalendlyScriptReady, setIsCalendlyScriptReady] = useState(false);
	const [isTidyCalScriptReady, setIsTidyCalScriptReady] = useState(false);
	const [isRecordingAudio, setIsRecordingAudio] = useState(false);
	const [isVoiceCallView, setIsVoiceCallView] = useState(false);
	const [isVoiceOrbHovered, setIsVoiceOrbHovered] = useState(false);
	const [voiceConversationId, setVoiceConversationId] = useState(null);
	const [voiceCallHistoryItems, setVoiceCallHistoryItems] = useState([]);
	const [audioRecordingElapsedMs, setAudioRecordingElapsedMs] = useState(0);
	const [audioWaveformLevels, setAudioWaveformLevels] = useState(() =>
		Array(40).fill(0.04)
	);
	const [streamController, setStreamController] = useState(null);
	const streamControllerRef = useRef(null);
	const requestIdCounterRef = useRef(0);
	const activeRequestIdRef = useRef(null);
	const conversationIdRef = useRef(null);
	const piiRedactionGuardRef = useRef(null);
	const piiRedactionGuardPromiseRef = useRef(null);
	const piiRedactionModeRef = useRef(null);
	const piiRedactionBypassedRef = useRef(false);
	const piiRedactionSessionKeyRef = useRef('');
	const stateMessagesRef = useRef(state.messages);
	useEffect(() => {
		if (useGenerativeUI === true) preloadOpenUIRenderer().catch(() => {});
	}, [useGenerativeUI]);

	const chatHistoryRef = useRef(state.chatHistory);
	const voiceHistoryItemIndicesRef = useRef(
		state.voiceHistoryItemIndices || {}
	);
	/** lookup_answer sources wait for the agent turn they were shown on. */
	const pendingVoiceLookupSourcesRef = useRef([]);
	const hasRestoredConversationRef = useRef(false);
	const refreshChatHistoryRef = useRef(null);
	const shouldRedactPii = isPiiRedactionEnabled(piiRedaction);
	const apiBaseUrl = getApiBaseUrl(localDev, localApiBase);
	const staffTyping = (liveChat && typingStaff.find(actor => actor.role === 'operator')) || null;
	const supportPerson = liveSupport ? Object.values(state.messages).filter(message => message.type === 'helpdesk_reply').pop() : null;
	const hasConversationStarted = Object.keys(state.messages).length > 1;
	const isLeadFormVisible = Object.values(state.messages || {}).some(
		(message) =>
			message?.variant === 'chatbot' && message?.type === 'lead_collect'
	);
	const [pendingLeadCapture, setPendingLeadCapture] = useState(null);
	const [isLeadCaptureLocked, setIsLeadCaptureLocked] = useState(false);
    const leadCollectionPendingRef = useRef(false);
    const generatedUiSendBusyRef = useRef(false);
    const pendingGeneratedUiResultRef = useRef(null);
    const cancelPendingGeneratedUiAction = () => {
        leadCollectionPendingRef.current = false;
        const resolve = pendingGeneratedUiResultRef.current;
        pendingGeneratedUiResultRef.current = null;
        resolve?.(false);
    };
    useEffect(() => () => {
        const resolve = pendingGeneratedUiResultRef.current;
        pendingGeneratedUiResultRef.current = null;
        resolve?.(false);
    }, []);
	const [leadCollected, setLeadCollected] = useState(false);
	const [isPiiRedactionLoading, setIsPiiRedactionLoading] = useState(false);
	const [
		isPiiRedactionOverrideAvailable,
		setIsPiiRedactionOverrideAvailable
	] = useState(false);
	const [isPiiRedactionBypassed, setIsPiiRedactionBypassed] = useState(false);
	const isPiiRedactionBlockingSend =
		isPiiRedactionLoading && !isPiiRedactionBypassed;
	const showPiiRedactionStatus =
		shouldRedactPii &&
		isPiiRedactionLoading &&
		!piiRedactionGuardRef.current;

	useEffect(() => {
		streamControllerRef.current = streamController;
	}, [streamController]);

	useEffect(() => {
		stateMessagesRef.current = state.messages;
	}, [state.messages]);

	useEffect(() => {
		chatHistoryRef.current = state.chatHistory;
		voiceHistoryItemIndicesRef.current =
			state.voiceHistoryItemIndices || {};
	}, [state.chatHistory, state.voiceHistoryItemIndices]);

	useEffect(() => {
		piiRedactionGuardRef.current = null;
		piiRedactionGuardPromiseRef.current = null;
		piiRedactionModeRef.current = null;
		piiRedactionBypassedRef.current = false;
		setIsPiiRedactionLoading(false);
		setIsPiiRedactionOverrideAvailable(false);
		setIsPiiRedactionBypassed(false);
	}, [piiRedaction]);

	useEffect(() => {
		return () => {
			if (recordingTimerRef.current) {
				window.clearInterval(recordingTimerRef.current);
				recordingTimerRef.current = null;
			}
			stopAudioAnalysis();
			const c = streamControllerRef.current;
			if (c && typeof c.abort === 'function') {
				c.abort();
			} else if (c && typeof c.close === 'function') {
				c.close();
			}
			const recorder = mediaRecorderRef.current;
			if (recorder && recorder.state !== 'inactive') {
				discardAudioOnStopRef.current = true;
				recorder.stop();
			}
		};
	}, []);

	const allowedSingleCharLanguages = ['ja', 'zh', 'ko'];
	const navLangList =
		typeof navigator !== 'undefined' && Array.isArray(navigator.languages)
			? navigator.languages
			: typeof navigator !== 'undefined' && navigator.language
				? [navigator.language]
				: [];
	const allowSingleCharMessage = navLangList.some((tag) =>
		allowedSingleCharLanguages.some(
			(lang) =>
				typeof tag === 'string' && tag.toLowerCase().startsWith(lang)
		)
	);
	const minInputLength = liveSupport ? (uploads.files.length ? 0 : 1) : allowSingleCharMessage ? 1 : 2;
	const isCalendlyEnabled = isSchedulerEnabled(useCalendly);
	const isCalComEnabled = isSchedulerEnabled(useCalCom);
	const isTidyCalEnabled = isSchedulerEnabled(useTidyCal);
	const isAudioUploadEnabled =
		!liveSupport && !movedToEmail && Boolean(useAudioUpload) &&
		isAgent &&
		typeof navigator !== 'undefined' &&
		Boolean(navigator.mediaDevices?.getUserMedia) &&
		typeof window.MediaRecorder !== 'undefined';
	// People reply by text, so calls wait until AI is answering again.
	const isVoiceAgentCallAvailable = useVoiceAgent === true && !liveSupport && !movedToEmail && !helpdeskSessionInvalid;
	const showAudioRecordButton =
		isAudioUploadEnabled && !isRecordingAudio && chatInput === '';
	// Voice start control lives in the send slot (orb). Swap to send as soon
	// as the field has any text — same threshold as the mic record control.
	const showVoiceCallOrbButton =
		isVoiceAgentCallAvailable && !isRecordingAudio && chatInput === '';
	const hasVoiceOrAudioAction = showAudioRecordButton;
	const isComposerSubmitDisabled =
		uploads.busy || movedToEmail ||
		chatInput.trim().length < minInputLength ||
		isFetching ||
		isRecordingAudio ||
		isLeadFormVisible;
	const hasDisabledSubmit =
		!showVoiceCallOrbButton && isComposerSubmitDisabled;
	const maxAudioBytes = 25 * 1024 * 1024;
	const maxAudioRecordingMs = 30 * 1000;
	const audioMimeType =
		typeof window.MediaRecorder !== 'undefined' &&
		window.MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus')
			? 'audio/webm;codecs=opus'
			: 'audio/webm';

	const removeExistingSchedulerEmbeds = (
		schedulerEmbed,
		excludeMessageId = null
	) => {
		if (!schedulerEmbed?.provider || !schedulerEmbed?.path) return;

		Object.values(state.messages || {}).forEach((message) => {
			if (
				message?.id === excludeMessageId ||
				message?.variant !== 'chatbot' ||
				!isSameSchedulerEmbed(
					message?.schedulerEmbed,
					schedulerEmbed.provider,
					schedulerEmbed.path
				)
			) {
				return;
			}

			dispatch({
				type: 'update_message',
				payload: {
					id: message.id,
					schedulerEmbed: null
				}
			});
		});
	};

	const handleImageSelect = (e) => {
		if (!useImageUpload) return;
		const files = Array.from(e.target.files);
		processImageFiles(files);
		// Allow selecting the same file again after removing it.
		e.target.value = '';
	};

	const processImageFiles = (files) => {
		if (!useImageUpload || files.length === 0) return;

		// Limit to max 2 images total
		if (selectedImages.length + files.length > 2) {
			const maxImages = 2;
			const remainingSlots = maxImages - selectedImages.length;
			const filesToProcess = files.slice(0, remainingSlots);

			if (filesToProcess.length < files.length) {
				console.warn(
					`DOCSBOT: Only processing ${filesToProcess.length} of ${files.length} images. Maximum ${maxImages} images allowed.`
				);
			}

			// Replace files with the trimmed array
			files = filesToProcess;
		}

		files.forEach((file) => {
			if (!file.type.startsWith('image/')) {
				// Could add an error message here
				return;
			}

			const reader = new FileReader();
			reader.onload = (e) => {
				const img = new Image();
				img.onload = () => {
					// Calculate new dimensions while maintaining aspect ratio
					let width = img.width;
					let height = img.height;
					const maxSize = 1200;

					if (width > height && width > maxSize) {
						height = (height * maxSize) / width;
						width = maxSize;
					} else if (height > maxSize) {
						width = (width * maxSize) / height;
						height = maxSize;
					}

					// Create canvas and resize image for full-size version
					const canvas = document.createElement('canvas');
					canvas.width = width;
					canvas.height = height;
					const ctx = canvas.getContext('2d');
					ctx.drawImage(img, 0, 0, width, height);

					// Convert to base64 with compression for full-size image
					const fullSizeBase64 = canvas.toDataURL('image/jpeg', 0.8);

					// Create thumbnail for history (max 200px)
					const thumbnailBase64 = createThumbnail(img, 200);

					setSelectedImages((prev) => [
						...prev,
						{
							url: fullSizeBase64,
							file,
							thumbnailUrl: thumbnailBase64
						}
					]);
					setImageUrls((prev) => [...prev, fullSizeBase64]);
				};
				img.src = e.target.result;
			};
			reader.readAsDataURL(file);
		});
	};

	// Create a smaller thumbnail version of the image for chat history
	const createThumbnail = (imgElement, maxSize) => {
		// Calculate new dimensions while maintaining aspect ratio
		let width = imgElement.width;
		let height = imgElement.height;

		if (width > height && width > maxSize) {
			height = (height * maxSize) / width;
			width = maxSize;
		} else if (height > maxSize) {
			width = (width * maxSize) / height;
			height = maxSize;
		}

		// Create canvas and resize image for thumbnail
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d');
		ctx.drawImage(imgElement, 0, 0, width, height);

		// Convert to base64 with higher compression for thumbnail
		return canvas.toDataURL('image/jpeg', 0.6);
	};

	const removeImage = (index) => {
		setSelectedImages((prev) => prev.filter((_, i) => i !== index));
		setImageUrls((prev) => prev.filter((_, i) => i !== index));
	};

	const triggerFileInput = () => {
		if (!useImageUpload) return;
		// Ensure browser dispatches `change` even if the same file is selected.
		fileInputRef.current.value = '';
		fileInputRef.current.click();
	};

	const blobToDataUrl = (blob) =>
		new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(reader.result);
			reader.onerror = reject;
			reader.readAsDataURL(blob);
		});

	const addAudioErrorMessage = (message, options = {}) => {
		const existing = Object.values(stateMessagesRef.current || {});
		const lastByTime =
			existing.length === 0
				? null
				: existing.reduce((latest, m) =>
						(m.timestamp ?? 0) >= (latest.timestamp ?? 0)
							? m
							: latest
					);
		if (
			lastByTime &&
			lastByTime.variant === 'chatbot' &&
			lastByTime.error === true &&
			lastByTime.message === message
		) {
			scrollToBottom(ref);
			return;
		}
		dispatch({
			type: 'add_message',
			payload: {
				id: uuidv4(),
				variant: 'chatbot',
				message,
				loading: false,
				error: true,
				suppressSupportButton: Boolean(options.suppressSupportButton),
				streaming: false,
				timestamp: Date.now()
			}
		});
		scrollToBottom(ref);
	};

	const sendAudioBlob = async (blob) => {
		if (!blob || blob.size === 0) return;
		if (blob.size > maxAudioBytes) {
			addAudioErrorMessage(labels.audioTooLarge);
			return;
		}

		try {
			const webmBlob = new Blob([blob], { type: 'audio/webm' });
			const dataUrl = await blobToDataUrl(webmBlob);
			const userMessageId = uuidv4();
			const historyImageUrls =
				useImageUpload && selectedImages.length > 0
					? selectedImages.map((img) => img.thumbnailUrl)
					: undefined;
			dispatch({
				type: 'add_message',
				payload: {
					id: userMessageId,
					variant: 'user',
					message: labels.audioTranscribing,
					loading: true,
					timestamp: Date.now(),
					audio: true,
					imageUrls: historyImageUrls
				}
			});
			fetchAnswer('', useImageUpload ? imageUrls : [], {
				audio: dataUrl,
				audioUserMessageId: userMessageId
			});
			if (useImageUpload) {
				setSelectedImages([]);
				setImageUrls([]);
			}
			scrollMessageToTopAfterRender(userMessageId);
		} catch (error) {
			console.warn('DOCSBOT: Failed to process voice message', error);
			addAudioErrorMessage(labels.audioRecordingError);
		}
	};

	const clearAudioRecordingTimer = () => {
		if (recordingTimerRef.current) {
			window.clearInterval(recordingTimerRef.current);
			recordingTimerRef.current = null;
		}
	};

	const stopAudioAnalysis = () => {
		if (audioAnalysisFrameRef.current) {
			window.cancelAnimationFrame(audioAnalysisFrameRef.current);
			audioAnalysisFrameRef.current = null;
		}
		if (audioSourceRef.current) {
			audioSourceRef.current.disconnect();
			audioSourceRef.current = null;
		}
		audioAnalyserRef.current = null;
		if (audioContextRef.current) {
			void audioContextRef.current.close();
			audioContextRef.current = null;
		}
		lastAudioWaveformUpdateRef.current = 0;
	};

	const updateAudioWaveform = () => {
		const analyser = audioAnalyserRef.current;
		if (!analyser) return;

		const now = performance.now();
		if (now - lastAudioWaveformUpdateRef.current >= 80) {
			const samples = new Uint8Array(analyser.fftSize);
			analyser.getByteTimeDomainData(samples);
			let sumSquares = 0;
			for (let i = 0; i < samples.length; i++) {
				const centeredSample = (samples[i] - 128) / 128;
				sumSquares += centeredSample * centeredSample;
			}
			const rms = Math.sqrt(sumSquares / samples.length);
			const level = Math.min(1, Math.max(0.04, rms * 3.6));
			setAudioWaveformLevels((prev) => [...prev.slice(1), level]);
			lastAudioWaveformUpdateRef.current = now;
		}

		audioAnalysisFrameRef.current =
			window.requestAnimationFrame(updateAudioWaveform);
	};

	const startAudioAnalysis = (stream) => {
		stopAudioAnalysis();
		const AudioContextConstructor =
			window.AudioContext || window.webkitAudioContext;
		if (!AudioContextConstructor) return;

		try {
			const audioContext = new AudioContextConstructor();
			const source = audioContext.createMediaStreamSource(stream);
			const analyser = audioContext.createAnalyser();
			analyser.fftSize = 1024;
			analyser.smoothingTimeConstant = 0.72;
			source.connect(analyser);

			audioContextRef.current = audioContext;
			audioSourceRef.current = source;
			audioAnalyserRef.current = analyser;
			lastAudioWaveformUpdateRef.current = 0;
			audioAnalysisFrameRef.current =
				window.requestAnimationFrame(updateAudioWaveform);
		} catch (error) {
			console.warn('DOCSBOT: Failed to start audio analysis', error);
		}
	};

	const updateAudioRecordingElapsed = () => {
		const elapsed = Math.min(
			Date.now() - recordingStartedAtRef.current,
			maxAudioRecordingMs
		);
		setAudioRecordingElapsedMs(elapsed);
		if (elapsed >= maxAudioRecordingMs) {
			stopAudioRecording({ send: true });
		}
	};

	const formatAudioRecordingTime = (milliseconds) => {
		const seconds = Math.min(
			Math.ceil(milliseconds / 1000),
			Math.ceil(maxAudioRecordingMs / 1000)
		);
		return `0:${String(seconds).padStart(2, '0')}`;
	};

	const stopAudioRecording = ({ send = true } = {}) => {
		const recorder = mediaRecorderRef.current;
		if (!recorder || recorder.state === 'inactive') return;
		discardAudioOnStopRef.current = !send;
		recorder.stop();
	};

	const startAudioRecording = async () => {
		if (
			!isAudioUploadEnabled ||
			isFetching ||
			isPiiRedactionLoading ||
			isLeadFormVisible
		)
			return;

		if (isMicrophoneDisallowedByEmbeddedPagePolicy()) {
			console.warn(
				'DOCSBOT: Microphone blocked by embedding page Permissions-Policy — microphone is not allowed in this widget document (no prompt was shown)'
			);
			addAudioErrorMessage(labels.audioMicrophonePolicyError, {
				suppressSupportButton: true
			});
			return;
		}

		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: true
				}
			});
			discardAudioOnStopRef.current = false;
			audioChunksRef.current = [];
			setAudioRecordingElapsedMs(0);
			setAudioWaveformLevels(Array(40).fill(0.04));
			startAudioAnalysis(stream);
			const recorder = new MediaRecorder(stream, {
				mimeType: audioMimeType
			});
			mediaRecorderRef.current = recorder;

			recorder.ondataavailable = (event) => {
				if (event.data?.size > 0) {
					audioChunksRef.current.push(event.data);
				}
			};

			recorder.onstop = () => {
				stream.getTracks().forEach((track) => track.stop());
				clearAudioRecordingTimer();
				stopAudioAnalysis();
				setIsRecordingAudio(false);
				if (discardAudioOnStopRef.current) {
					discardAudioOnStopRef.current = false;
					audioChunksRef.current = [];
					setAudioRecordingElapsedMs(0);
					setAudioWaveformLevels(Array(40).fill(0.04));
					return;
				}
				const blob = new Blob(audioChunksRef.current, {
					type: 'audio/webm'
				});
				audioChunksRef.current = [];
				setAudioRecordingElapsedMs(0);
				setAudioWaveformLevels(Array(40).fill(0.04));
				void sendAudioBlob(blob);
			};

			recorder.onerror = (event) => {
				console.warn(
					'DOCSBOT: Voice recording error',
					event.error || event
				);
				discardAudioOnStopRef.current = true;
				stream.getTracks().forEach((track) => track.stop());
				clearAudioRecordingTimer();
				stopAudioAnalysis();
				setIsRecordingAudio(false);
				setAudioRecordingElapsedMs(0);
				setAudioWaveformLevels(Array(40).fill(0.04));
				addAudioErrorMessage(labels.audioRecordingError);
			};

			recorder.start();
			recordingStartedAtRef.current = Date.now();
			recordingTimerRef.current = window.setInterval(
				updateAudioRecordingElapsed,
				100
			);
			setIsRecordingAudio(true);
		} catch (error) {
			const policyBlocked =
				isMicrophoneBlockedByPermissionsPolicy(error);
			if (policyBlocked) {
				console.warn(
					'DOCSBOT: Microphone blocked by embedding page Permissions-Policy — not user denial; microphone is disallowed for this widget document',
					error
				);
				addAudioErrorMessage(labels.audioMicrophonePolicyError, {
					suppressSupportButton: true
				});
			} else {
				console.warn(
					'DOCSBOT: Microphone access failed (permission denied / unavailable — user or browser)',
					error
				);
				addAudioErrorMessage(labels.audioMicrophoneError, {
					suppressSupportButton: true
				});
			}
		}
	};

	const handleAudioButtonClick = () => {
		void startAudioRecording();
	};

	const isEmbeddedAutoHeightHost = () => {
		if (!isEmbeddedBox || !ref.current) return false;
		const rootNode = ref.current.getRootNode?.();
		const host = rootNode?.host;
		if (!(host instanceof window.HTMLElement)) return false;
		const embedHost =
			host.id === 'docsbot-widget-embed'
				? host
				: (host.closest('#docsbot-widget-embed') ?? host);
		return embedHost.style.height.trim().toLowerCase() === 'auto';
	};

	const scrollMessageToTopAfterRender = (messageId) => {
		anchoredTopScrollClientHeightRef.current = null;
		setAnchoredTopScrollMessageId(messageId);
		setPendingTopScrollMessageId(messageId);
	};

	useEffect(() => {
		Emitter.on('docsbot_add_user_message', ({ message, send }) => {
			const messageId = uuidv4();
			dispatch({
				type: 'add_message',
				payload: {
					id: messageId,
					variant: 'user',
					message: message,
					loading: false,
					timestamp: Date.now()
				}
			});

			scrollMessageToTopAfterRender(messageId);

			if (send) {
				fetchAnswer(message);
			}

			Emitter.emit('docsbot_add_user_message_complete');
		});

		Emitter.on('docsbot_add_bot_message', async ({ message, uiReadOnly }) => {
			await dispatch({
				type: 'add_message',
				payload: {
					id: uuidv4(),
					variant: 'chatbot',
					message: message,
					uiReadOnly,
					loading: false,
					streaming: false,
					timestamp: Date.now()
				}
			});

			Emitter.emit('docsbot_add_bot_message_complete');
		});

		Emitter.on('docsbot_clear_history', async () => {
			await refreshChatHistoryRef.current?.();
			Emitter.emit('docsbot_clear_history_complete');
		});

		Emitter.emit('docsbot_message_ready');

		// Clean up event listeners
		return () => {
			Emitter.off('docsbot_add_user_message');
			Emitter.off('docsbot_add_bot_message');
			Emitter.off('docsbot_clear_history');
		};
	}, []);

	const getLeadFieldPrefill = (field) => {
		if (!field?.key) return '';
		const metadata = mergeIdentifyMetadata(identify);
		const value = metadata?.[field.key];
		if (value === null || value === undefined) return undefined;
		if (typeof value === 'string' && value.trim().length === 0) {
			return undefined;
		}
		return String(value);
	};

	const isLeadCollectEnabled = () => {
		return leadCollect !== false && leadCollect?.enabled !== false;
	};

	const isLeadCollectionSatisfied = () => {
		if (!isLeadCollectEnabled()) return false;
		if (!leadCollect || !Array.isArray(leadCollect.fields)) return false;
		const metadata = mergeIdentifyMetadata(identify);
		const requiredFields = leadCollect.fields.filter(
			(field) => field?.required
		);
		const fieldsToCheck =
			requiredFields.length > 0 ? requiredFields : leadCollect.fields;

		return fieldsToCheck.every((field) => {
			if (!field?.key) return false;
			const value = metadata?.[field.key];
			return (
				value !== undefined &&
				value !== null &&
				String(value).trim().length > 0
			);
		});
	};

	const currentSupportContact = () => supportContact(
		{ ...mergeIdentifyMetadata(identify), ...supportContactRef.current }, leadCollect, rejectedEmailRef.current);

	const buildLeadFormMessage = (modeOverride = null, supportFields = null) => {
		if (!supportFields && !isLeadCollectEnabled()) return null;
		const formFields = supportFields || leadCollect?.fields;
		if (!Array.isArray(formFields)) return null;
		if (formFields.length === 0) return null;

		const fields = formFields.map((field) => {
			const { value: _ignoredConfigValue, ...safeField } = field || {};
			const prefillValue = getLeadFieldPrefill(safeField);
			const isPrefilled =
				prefillValue !== undefined &&
				prefillValue !== null &&
				!(
					typeof prefillValue === 'string' &&
					prefillValue.trim().length === 0
				);

			return {
				...safeField,
				value: prefillValue,
				// Never lock in an email that support could not use.
				isPrefilled: isPrefilled && !(supportFields && field.type === 'email' && !currentSupportContact().email)
			};
		});

        leadCollectionPendingRef.current = true;
		return {
			id: uuidv4(),
			variant: 'chatbot',
			type: 'lead_collect',
			message: labels.leadCollectMessage,
			loading: false,
			streaming: false,
			timestamp: Date.now(),
			leadForm: {
				mode: modeOverride || leadCollect.mode,
				cancellable: Boolean(supportFields),
				fields
			}
		};
	};

	const shouldRequireLeadBeforeSend = () => {
		return (
			isLeadCollectEnabled() &&
			leadCollect?.mode === 'before_response' &&
			!isLeadCaptureLocked &&
			!leadCollected &&
			Array.isArray(leadCollect.fields) &&
			leadCollect.fields.length > 0
		);
	};

	const requestLeadCollectForEscalation = (data) => {
		// Help desk requests always need a name and email, whatever the lead settings.
		const supportFields = data?.nativePromptId ? supportContactFields({
			metadata: { ...mergeIdentifyMetadata(identify), ...supportContactRef.current },
			leadCollect, collected: leadCollected, labels, rejectedEmail: rejectedEmailRef.current, emailReplies: supportEmails
		}) : null;
		const history =
			data?.history ||
			chatHistoryRef.current ||
			state.chatHistory ||
			[];
		const leadMessage = !supportFields && (leadCollect?.mode !== 'before_escalation' || leadCollected)
			? null : buildLeadFormMessage('before_escalation', supportFields);
		if (!leadMessage) {
			if (!data?.voiceCall || !data.nativePromptId) return false;
			// The call view is closing. The same message in the chat sends the
			// request, so its progress and any error stay on screen.
			setPendingLeadCapture({ type: 'support', history, nativePromptId: data.nativePromptId, trigger: true });
			return true;
		}
		setPendingLeadCapture({
			type: 'support',
			history,
			nativePromptId: data?.nativePromptId,
			trigger: false
		});
		dispatch({
			type: 'add_message',
			payload: {
				...leadMessage,
				leadContext: {
					type: 'support',
					nativePromptId: data?.nativePromptId,
					history
				}
			}
		});
		scrollToBottom(ref);
		return true;
	};

	const captureLead = async (metadata, fields, nativeHandoff = false) => {
		let session;
		try { session = helpdeskActive ? await ensureHelpdeskSession() : null; } catch { return; }
		const conversationId = session?.conversationId || getConversationId();
		const apiBase = apiBaseUrl;
		const apiUrl = `${apiBase}/teams/${teamId}/bots/${botId}/conversations/${conversationId}/lead`;

		try {
			const request = nativeHandoff ? helpdeskFetch : fetch;
			const response = await request(apiUrl, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					accept: 'application/json',
					...(session?.token && { 'X-Helpdesk-Token': session.token }),
					...(signature && {
						Authorization: `Bearer ${signature}`
					})
				},
				body: JSON.stringify({ metadata })
			});

			if (!response.ok) {
				console.warn(
					'DOCSBOT: Failed to capture lead',
					response.status,
					response.statusText
				);
				return;
			}

			if (nativeHandoff && (!session || getHelpdeskSession()?.token !== session.token)) return;
			dispatchLeadCaptureEvent({
				conversationId,
				fields,
				metadata
			});
			return true;
		} catch (err) {
			console.warn('DOCSBOT: Failed to capture lead', err);
		}
	};

	const updateConversationMetadata = async (metadata) => {
		const conversationId = getConversationId();
		const session = readHelpdeskSession(localStorage, helpdeskKey, conversationId);
		const apiBase = apiBaseUrl;
		const apiUrl = `${apiBase}/teams/${teamId}/bots/${botId}/conversations/${conversationId}`;
		console.log('Updating Conversation Metadata:', {
			conversationId,
			metadata,
			fullChange: false
		});

		try {
			const response = await fetch(apiUrl, {
				method: 'PUT',
				headers: {
					'Content-Type': 'application/json',
					accept: 'application/json',
					...(session?.token && { 'X-Helpdesk-Token': session.token }),
					...(signature && {
						Authorization: `Bearer ${signature}`
					})
				},
				body: JSON.stringify({
					metadata,
					fullChange: false
				})
			});
			let responseBody = null;
			try {
				responseBody = await response.clone().json();
			} catch {
				try {
					responseBody = await response.text();
				} catch {
					responseBody = null;
				}
			}
			console.log('Conversation Metadata Update Response:', {
				ok: response.ok,
				status: response.status,
				body: responseBody
			});
		} catch (err) {
			console.warn(
				'DOCSBOT: Failed to update conversation metadata',
				err
			);
		}
	};

	const handleLeadCollectSubmit = async (message, data, event) => {
		const isSupportContact = Boolean((pendingLeadCapture || message?.leadContext)?.nativePromptId);
		if (!isSupportContact && !isLeadCollectEnabled()) return;

		const metadata = mergeIdentifyMetadata(identify);
		const leadMetadata = {
			...metadata,
			...(data.metadata || {})
		};
		const activeLeadContext =
			pendingLeadCapture || message?.leadContext || null;

		if (isSupportContact) supportContactRef.current = data.metadata || {};
		if (isSupportContact && !(leadCollect && isLeadCollectEnabled())) {
			// Not a lead. The contact details go with the request itself.
			updateIdentity(leadMetadata);
		} else if (isSupportContact) {
			// Ticket creation reads the conversation metadata. Wait for it to commit.
			const generation = helpdeskGenerationRef.current;
			const saved = await captureLead(leadMetadata, data.metadata || {}, true);
			if (!saved || generation !== helpdeskGenerationRef.current) return false;
			updateIdentity(leadMetadata);
		} else {
			updateIdentity(leadMetadata);
			void captureLead(leadMetadata, data.metadata || {});
		}

		if (isSupportContact || leadCollect?.mode === 'before_escalation') {
			setLeadCollected(true);
			finalizeLeadSubmission(
				{
					nextAction: 'support_escalation'
				},
				leadMetadata,
				{
					messageId: message?.id,
					nativePromptId: activeLeadContext?.nativePromptId,
					event
				}
			);
			return;
		}

		const isBeforeVoiceCall =
			activeLeadContext?.type === 'before_voice_call';
		const isBeforeResponse = activeLeadContext?.type === 'before_response';
		finalizeLeadSubmission(
			{
				...data,
				question: activeLeadContext?.question,
				imageUrls: activeLeadContext?.imageUrls,
				audio: activeLeadContext?.audio,
				audioUserMessageId: activeLeadContext?.audioUserMessageId,
                generatedUiAction: activeLeadContext?.generatedUiAction === true,
				nextAction: isBeforeVoiceCall
					? 'start_voice_call'
					: isBeforeResponse
						? 'send_message'
						: data.nextAction
			},
			leadMetadata,
			{
				messageId: message?.id,
				event
			}
		);
	};

	const triggerSupportEscalationFromLead = async (event, metadata) => {
		const history = pendingLeadCapture?.history || state.chatHistory || [];
		const session = readHelpdeskSession(localStorage, helpdeskKey, getConversationId());
		let shouldOpenLink = true;
		const hasSupportLink = Boolean(supportLink && supportLink !== '#');
		const supportWindow =
			event && hasSupportLink ? window.open('', '_blank') : null;
		const syntheticEvent = event
			? {
					...event,
					nativeEvent: event.nativeEvent || event
				}
			: {};
		syntheticEvent.preventDefault = () => {
			shouldOpenLink = false;
			if (supportWindow && !supportWindow.closed) {
				supportWindow.close();
			}
		};

		const maybeOpenSupportLink = () => {
			if (!hasSupportLink || !shouldOpenLink) {
				if (supportWindow && !supportWindow.closed) {
					supportWindow.close();
				}
				return;
			}

			if (supportWindow && !supportWindow.closed) {
				supportWindow.location.href = supportLink;
				return;
			}

			window.open(supportLink, '_blank');
		};

		try {
			if (supportCallback && typeof supportCallback === 'function') {
				const paramCount = supportCallback.length;
				if (paramCount <= 2) {
					await supportCallback(syntheticEvent, history);
				} else if (paramCount === 3) {
					await supportCallback(syntheticEvent, history, metadata);
				} else {
					const apiBase = apiBaseUrl;
					if (getConversationId() && isAgent) {
						let ticket = null;
						try {
							const ticketResponse = await fetch(
								`${apiBase}/teams/${teamId}/bots/${botId}/conversations/${getConversationId()}/ticket`,
								{
									headers: {
										'Content-Type': 'application/json',
										accept: 'application/json',
										...(session?.token && { 'X-Helpdesk-Token': session.token }),
										...(signature && {
											Authorization: `Bearer ${signature}`
										})
									}
								}
							);
							ticket = await ticketResponse.json();
						} catch (_error) {
							ticket = null;
						}
						await supportCallback(
							syntheticEvent,
							history,
							metadata,
							ticket
						);
					} else {
						await supportCallback(
							syntheticEvent,
							history,
							metadata,
							null
						);
					}
				}
			}

			maybeOpenSupportLink();
		} catch (err) {
			maybeOpenSupportLink();
			console.warn(`DOCSBOT: Error in support callback: ${err}`);
		}

		const apiBase = apiBaseUrl;
		const apiUrl = `${apiBase}/teams/${teamId}/bots/${botId}/conversations/${getConversationId()}/escalate`;
		fetch(apiUrl, {
			method: 'PUT',
			headers: {
				'Content-Type': 'application/json',
				accept: 'application/json',
				...(session?.token && { 'X-Helpdesk-Token': session.token }),
				...(signature && {
					Authorization: `Bearer ${signature}`
				})
			}
		}).catch((err) => {
			console.warn(`DOCSBOT: Error recording support click: ${err}`);
		});
	};

	const finalizeLeadSubmission = (data, metadata, options = {}) => {
		const { messageId, event } = options;
        leadCollectionPendingRef.current = false;
		setIsLeadCaptureLocked(false);
		setLeadCollected(true);

		if (messageId) {
			dispatch({
				type: 'remove_message',
				payload: { id: messageId }
			});
		}

		if (data?.nextAction === 'send_message') {
			setPendingLeadCapture(null);
            const resolve = pendingGeneratedUiResultRef.current;
            pendingGeneratedUiResultRef.current = null;
			fetchAnswer(data.question, data.imageUrls || [], {
				bypassLeadCollect: true,
				metadataOverride: metadata,
				audio: data.audio,
				audioUserMessageId: data.audioUserMessageId,
                generatedUiAction: data.generatedUiAction === true
			}).then(result => resolve?.(result === true), () => resolve?.(false));
			return;
		}

		if (data?.nextAction === 'start_voice_call') {
			setPendingLeadCapture(null);
			// Start after the lead_collect row is gone from state (same render
			// still sees isLeadFormVisible=true).
			pendingVoiceAfterLeadRef.current = true;
			return;
		}

		if (data?.nextAction === 'support_escalation') {
			// Set trigger: true so the useEffect in BotChatMessage picks it up
			// and calls runSupportCallback (which shows the loader on the Yes button)
			setPendingLeadCapture((prev) => ({
				...(prev || { nativePromptId: options.nativePromptId }),
				type: 'support',
				trigger: true,
				metadata: metadata
			}));
			return;
		}

		setPendingLeadCapture(null);
	};

	const persistConversationId = (conversationId) => {
		cleanupExpiredDocsBotLocalStorage({ currentBotId: botId });

		try {
			localStorage.setItem(conversationIdStorageKey, conversationId);
			return true;
		} catch (error) {
			if (!isStorageQuotaError(error)) {
				console.warn(
					'DOCSBOT: Failed to persist conversation id.',
					error
				);
				return false;
			}
		}

		cleanupExpiredDocsBotLocalStorage({ currentBotId: botId });
		try {
			localStorage.setItem(conversationIdStorageKey, conversationId);
			return true;
		} catch (error) {
			console.warn(
				'DOCSBOT: Failed to persist conversation id after storage cleanup.',
				error
			);
			return false;
		}
	};

	const helpdeskHeaders = (session) => ({
		'Content-Type': 'application/json',
		accept: 'application/json',
		...(signature && { Authorization: `Bearer ${signature}` }),
		...(session?.token && { 'X-Helpdesk-Token': session.token })
	});
	const helpdeskUrl = (session) => `${apiBaseUrl}/teams/${teamId}/bots/${botId}/conversations/${encodeURIComponent(session.conversationId)}/helpdesk`;
	const ensureHelpdeskSession = async () => {
		const existing = getHelpdeskSession();
		if (existing) { helpdeskSessionRef.current = existing; return existing; }
		if (!isAgent) return null;
		if (!helpdeskEnabled && !isNativeConversationId(localStorage.getItem(conversationIdStorageKey))) return null;
		// Existing histories have no capability and cannot be claimed. They remain
		// on the legacy path until the visitor resets the conversation.
		let oldHistory = [];
		try { oldHistory = JSON.parse(localStorage.getItem(`DocsBot_${historyKey}_localChatHistory`) || '[]'); } catch {}
		const storedConversationId = localStorage.getItem(conversationIdStorageKey);
		if (isNativeConversationId(storedConversationId)) { setHelpdeskSessionInvalid(true); throw new Error('Helpdesk capability unavailable'); }
		if (oldHistory?.length || chatHistoryRef.current?.length) return null;
		if (helpdeskInitRef.current) return helpdeskInitRef.current;
		const generation = helpdeskGenerationRef.current;
		const promise = (async () => {
			const response = await helpdeskFetch(`${apiBaseUrl}/teams/${teamId}/bots/${botId}/helpdesk/sessions`, { method: 'POST', headers: helpdeskHeaders() });
			if (!response.ok) throw new Error('Helpdesk session failed');
			const session = await response.json();
			if (!session?.conversationId || !session?.token || generation !== helpdeskGenerationRef.current) throw new Error('Invalid helpdesk session');
			localStorage.setItem(helpdeskKey, JSON.stringify(session));
			if (!persistConversationId(session.conversationId)) {
				localStorage.removeItem(helpdeskKey);
				throw new Error('Helpdesk session storage unavailable');
			}
			conversationIdRef.current = session.conversationId;
			helpdeskSessionRef.current = session;
			setHelpdeskSession(session);
			return session;
		})();
		helpdeskInitRef.current = promise;
		try { return await promise; } finally { if (helpdeskInitRef.current === promise) helpdeskInitRef.current = null; }
	};
	const interruptHelpdeskTurn = () => {
		const turn = helpdeskTurnRef.current;
		if (!turn || activeRequestIdRef.current !== turn.requestId) return;
		helpdeskTurnRef.current = null;
		activeRequestIdRef.current = null;
		streamControllerRef.current?.abort?.();
		streamControllerRef.current = null;
		setStreamController(null);
		dispatch({ type: 'remove_message', payload: { id: turn.answerId } });
		if (turn.userMessageId) {
			dispatch({ type: 'remove_message', payload: { id: turn.userMessageId } });
			helpdeskRetryRef.current = { text: turn.question, id: turn.userMessageId };
			setChatInput(turn.question);
		}
		setIsFetching(false);
	};
	const checkHelpdeskResponse = (response) => {
		if ([401, 403, 404].includes(response.status)) setHelpdeskSessionInvalid(true);
		if (!response.ok) throw new Error('Helpdesk request failed');
	};
	const applyHelpdeskState = (data, session) => {
		const active = getHelpdeskSession();
		if (active?.conversationId !== session.conversationId || active.token !== session.token) return;
		setHelpdeskTicket(data.ticket || null);
		markSupportSeen(localStorage, helpdeskKey, session.conversationId, data);
		if (isLiveHelpdesk(data.ticket) || data.ticket?.movedToEmail) interruptHelpdeskTurn();
		const replies = publicHelpdeskMessages(data.messages);
		setHelpdeskAgentReplied(previous => replies.length > 0 || (data.incremental === true && previous));
		// Replies the customer has seen are not emailed to them.
		if (data.ticket?.emailReplies && replies.length) supportSeenRef.current?.seen({ id: replies.at(-1).id, session });
		const viewport = ref.current;
		const following = Boolean(viewport) && viewport.scrollTop + viewport.offsetHeight >=
			viewport.scrollHeight - bottomScrollSpacerHeight - 24;
		for (const message of replies) {
			const id = `helpdesk_${message.id}`;
			if (stateMessagesRef.current?.[id]) continue;
			if (following) followSupportReplyRef.current = id;
			dispatch({ type: 'add_message', payload: { id, variant: 'chatbot', type: 'helpdesk_reply', conversationId: session.conversationId, authorName: message.authorName, authorPhoto: staffPhotoUrl(message.authorAvatar, localDev), message: message.text, helpdeskAttachments: publicHelpdeskAttachments(message), timestamp: Date.parse(message.createdAt) || Date.now(), loading: false } });
		}
		const returned = data.ticket?.aiPaused === false && !data.ticket.movedToEmail;
		setHelpdeskReturnedAfter(previous => !returned ? null : previous || (replies.length
			? `helpdesk_${replies.at(-1).id}` : Object.keys(stateMessagesRef.current || {}).at(-1) || null));
	};
	useEffect(() => {
		const reporter = createSeenReporter({ documentRef: document, send: async ({ id, session }) => {
			const response = await helpdeskFetch(`${helpdeskUrl(session)}/seen`, {
				method: 'POST', headers: helpdeskHeaders(session), body: JSON.stringify({ messageId: id })
			});
			if (!response.ok) throw new Error('Seen state not saved');
		} });
		supportSeenRef.current = reporter;
		return () => { supportSeenRef.current = null; reporter.stop(); };
	}, [signature]);
	const uploadHelpdeskAttachment = async (file, signal) => {
		const session = getHelpdeskSession();
		if (!session || !liveSupport) throw new Error('Helpdesk session unavailable');
		const response = await helpdeskFetch(`${helpdeskUrl(session)}/attachments`, {
			method: 'POST', signal, body: file, cache: 'no-store',
			headers: { ...helpdeskHeaders(session), 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) }
		});
		if (!response.ok) throw Object.assign(new Error('Upload failed'), { status: response.status });
		const data = await response.json();
		const active = getHelpdeskSession();
		if (active?.token !== session.token || active.conversationId !== session.conversationId) throw new Error('Helpdesk session changed');
		return data.attachment;
	};
	const downloadHelpdeskAttachment = async (file, conversationId) => {
		const session = getHelpdeskSession();
		if (!session || session.conversationId !== conversationId) throw new Error('Helpdesk session unavailable');
		const response = await helpdeskFetch(`${helpdeskUrl(session)}/attachments/${encodeURIComponent(file.id)}`, {
			headers: { ...helpdeskHeaders(session), 'Cache-Control': 'no-store' }, cache: 'no-store'
		});
		if (!response.ok) throw new Error('File unavailable');
		const blob = await response.blob();
		const current = getHelpdeskSession();
		if (!current || current.conversationId !== conversationId || current.token !== session.token) throw new Error('Helpdesk session changed');
		// Force an inert download even if the server supplied an active MIME type.
		const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = safeHelpdeskFilename(file.name);
		document.body.appendChild(anchor);
		try { anchor.click(); } finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
	};
	const refreshHelpdesk = async (session, options = {}) => {
		const sequence = ++helpdeskSnapshotSequenceRef.current;
		const previous = helpdeskLatestSnapshotRef.current;
		const revision = previous?.conversationId === session.conversationId ? previous.data.ticket?.updatedAt : null;
		const url = helpdeskUrl(session) + (revision ? `?revision=${encodeURIComponent(revision)}&changes=true` : '');
		const response = await helpdeskFetch(url, { headers: { ...helpdeskHeaders(session), 'Cache-Control': 'no-store' }, cache: 'no-store', signal: options.signal });
		if (options.isCurrent && !options.isCurrent()) return null;
		const owner = getHelpdeskSession();
		if (owner?.conversationId !== session.conversationId || owner?.token !== session.token) return null;
		if (response.status === 403 && isNativeConversationId(session.conversationId)) {
			// An authoritative denial fences the current session. Do not retain
			// the revoked capability or saved transcript on this browser. Keep
			// the protected ID until Reset so it can never fall back to AI.
			interruptHelpdeskTurn();
			helpdeskGenerationRef.current += 1;
			helpdeskRealtimeStopRef.current?.();
			helpdeskSessionRef.current = null;
			helpdeskLatestSnapshotRef.current = null;
			helpdeskRetryRef.current = null;
			uploads.clear();
			setIsFetching(false);
			setHelpdeskTicket(null);
			setHelpdeskSession(null);
			setHelpdeskAgentReplied(false);
			setHelpdeskSessionInvalid(true);
			setHelpdeskError(true);
			dispatch({ type: 'clear_messages' });
			try {
				localStorage.removeItem(helpdeskKey);
				clearSupportSeen(localStorage, helpdeskKey);
				localStorage.removeItem(`DocsBot_${historyKey}_chatHistory`);
				localStorage.removeItem(`DocsBot_${historyKey}_localChatHistory`);
			} catch { /* the embed can disallow storage */ }
		}
		checkHelpdeskResponse(response);
		const data = await response.json();
		if (options.isCurrent && !options.isCurrent()) return null;
		const current = getHelpdeskSession();
		if (current?.conversationId !== session.conversationId || current?.token !== session.token) return null;
		const latest = helpdeskLatestSnapshotRef.current;
		if (latest?.conversationId === session.conversationId && latest.sequence > sequence) return latest.data;
		if (revision && data.unchanged && latest?.conversationId === session.conversationId) {
			helpdeskLatestSnapshotRef.current = { ...latest, sequence };
			setHelpdeskError(false);
			return latest.data;
		}
		helpdeskLatestSnapshotRef.current = { conversationId: session.conversationId, sequence, data };
		applyHelpdeskState(data, session);
		setHelpdeskError(false);
		return data;
	};
	// A live bot takes tickets while no one is available. Ask when the visitor is
	// offered a person. If this fails, the server still decides on submission.
	const checkSupportAvailability = async () => {
		if (!helpdeskActive) return;
		let mode = null, team = [], emailReplies = false;
		try {
			const response = await helpdeskFetch(`${apiBaseUrl}/teams/${teamId}/bots/${botId}/helpdesk/availability`, { headers: helpdeskHeaders(), cache: 'no-store' });
			if (response.ok) ({ mode, team, emailReplies } = await response.json());
		} catch { /* unknown */ }
		setSupportTeam(publicSupportTeam(team, localDev));
		setSupportEmails(emailReplies === true);
		if (helpdesk?.mode === 'live') setSupportMode(['live', 'ticket'].includes(mode) ? mode : null);
	};
	useEffect(() => {
		// After a reload, show who the visitor is waiting for.
		if (liveSupport && !helpdeskAgentReplied && !supportTeam) void checkSupportAvailability();
	}, [liveSupport, helpdeskAgentReplied, supportTeam]);
	const startNativeHelpdesk = async ({ details, clientMessageId, fromError = false } = {}) => {
		const session = getHelpdeskSession();
		if (!session) throw new Error('Helpdesk session unavailable');
		const openingText = fromError ? details?.trim() : details?.trim()
			? await protectTextForRequest(details.trim()) : '';
		const contact = currentSupportContact();
		const response = await helpdeskFetch(helpdeskUrl(session), {
			method: 'POST',
			headers: helpdeskHeaders(session),
			body: JSON.stringify({ mode: supportMode === 'ticket' ? 'ticket' : helpdesk.mode, ...(openingText && { details: openingText, clientMessageId }),
				...(contact.name && { contactName: contact.name }), ...(contact.email && { contactEmail: contact.email }) })
		});
		// The server checks addresses more strictly. Ask again instead of failing every time.
		if (response.status === 422 && contact.email) rejectedEmailRef.current = contact.email;
		checkHelpdeskResponse(response);
		const data = await response.json();
		const current = getHelpdeskSession();
		if (current?.conversationId !== session.conversationId || current?.token !== session.token) return;
		helpdeskLatestSnapshotRef.current = { conversationId: session.conversationId, sequence: ++helpdeskSnapshotSequenceRef.current, data };
		applyHelpdeskState(data, session);
		setHelpdeskError(false);
		if (!fromError && details?.trim() && clientMessageId) {
			dispatch({ type: 'add_message', payload: {
				id: clientMessageId, variant: 'user', message: details.trim(), timestamp: Date.now(), loading: false
			} });
		}
		inputRef.current?.focus();
	};
	const changeHelpdeskChannel = async (step, body) => {
		const session = getHelpdeskSession();
		if (!session || !liveSupport || step !== 'resume') throw new Error('Invalid handoff');
		const generation = helpdeskGenerationRef.current;
		const response = await helpdeskFetch(`${helpdeskUrl(session)}/${step}`, {
			method: 'POST', headers: helpdeskHeaders(session), body: JSON.stringify(body), cache: 'no-store'
		});
		if (!response.ok) throw new Error('Handoff unavailable');
		const data = await response.json();
		const current = getHelpdeskSession();
		if (generation !== helpdeskGenerationRef.current || current?.token !== session.token || current.conversationId !== session.conversationId) throw new Error('Helpdesk session changed');
		if (step === 'resume') {
			helpdeskLatestSnapshotRef.current = { conversationId: session.conversationId, sequence: ++helpdeskSnapshotSequenceRef.current, data };
			applyHelpdeskState(data, session);
			setHelpdeskError(false);
			inputRef.current?.focus();
		}
		return data;
	};
	useEffect(() => {
		if (!helpdeskActive) return;
		const session = getHelpdeskSession();
		if (!session) return;
		const generation = helpdeskGenerationRef.current;
		const isCurrent = () => {
			const current = getHelpdeskSession();
			return generation === helpdeskGenerationRef.current && current?.conversationId === session.conversationId && current?.token === session.token;
		};
		const stop = startHelpdeskRealtime({
			isCurrent,
			refresh: options => refreshHelpdesk(session, options),
			onError: () => { if (isCurrent()) setHelpdeskError(true); },
			onTyping: liveChat ? setTypingStaff : undefined,
			onDelivery: liveChat ? frame => {
				const last = helpdeskLatestSnapshotRef.current;
				if (last?.conversationId !== session.conversationId) return false;
				const data = liveReplyDelta(last.data.ticket, frame);
				if (!data) return false;
				if (!data.unchanged) {
					helpdeskLatestSnapshotRef.current = { conversationId: session.conversationId, sequence: ++helpdeskSnapshotSequenceRef.current, data };
					applyHelpdeskState(data, session);
				}
				return true;
			} : undefined,
			getGrant: async ({ signal }) => {
				const response = await helpdeskFetch(`${helpdeskUrl(session)}/realtime`, {
					method: 'POST', headers: helpdeskHeaders(session), cache: 'no-store', signal
				});
				if (!response.ok) throw new Error('Realtime unavailable');
				return response.json();
			}
		});
		helpdeskRealtimeStopRef.current = stop;
		return () => {
			stop();
			if (helpdeskRealtimeStopRef.current === stop) helpdeskRealtimeStopRef.current = null;
		};
	}, [helpdeskActive, teamId, botId, helpdeskSession?.conversationId, liveChat]);

	const createConversationId = () => {
		const conversationId = uuidv4();
		conversationIdRef.current = conversationId;
		persistConversationId(conversationId);
		return conversationId;
	};

	const getConversationId = () => {
		let conversationId = localStorage.getItem(conversationIdStorageKey);
		// A support conversation needs its saved session, which only Agent Mode uses.
		if (!conversationId || (!isAgent && isNativeConversationId(conversationId))) {
			conversationId = createConversationId();
		} else {
			conversationIdRef.current = conversationId;
		}
		return conversationId;
	};

	const getStoredConversationId = useCallback(() => {
		try {
			return localStorage.getItem(conversationIdStorageKey);
		} catch {
			// The browser may block storage access in an embedded widget.
			return null;
		}
	}, [conversationIdStorageKey]);

	const handleVoiceConversationId = (conversationId) => {
		if (!conversationId) return;
		conversationIdRef.current = conversationId;
		persistConversationId(conversationId);
		setVoiceConversationId(conversationId);
	};

	const upsertVoiceTranscriptMessage = ({
		itemId,
		role,
		text,
		transcriptOrder,
		sources: explicitSources,
		consumePendingLookupSources = true
	}) => {
		if (!itemId || !text || (role !== 'caller' && role !== 'agent')) return;
		const messageId = `voice-${itemId}`;
		const existing = stateMessagesRef.current?.[messageId];
		let pendingSources = null;
		if (role === 'agent') {
			if (Array.isArray(explicitSources) && explicitSources.length) {
				pendingSources = explicitSources;
			} else if (consumePendingLookupSources) {
				const taken = takePendingVoiceLookupSourcesForAgent(
					pendingVoiceLookupSourcesRef.current,
					{ itemId, transcriptOrder }
				);
				pendingVoiceLookupSourcesRef.current = taken.pending;
				pendingSources = taken.sources;
			}
		}
		const payload = {
			id: messageId,
			variant: role === 'caller' ? 'user' : 'chatbot',
			message: text,
			loading: false,
			streaming: false,
			voiceCall: true,
			realtimeItemId: itemId,
			conversationId:
				voiceConversationId || getStoredConversationId() || null,
			timestamp: existing?.timestamp || Date.now(),
			...(pendingSources
				? { sources: pendingSources }
				: existing?.sources
					? { sources: existing.sources }
					: {})
		};
		dispatch({
			type: existing ? 'update_message' : 'upsert_voice_message',
			payload: {
				...payload,
				transcriptOrder
			}
		});
		// Keep the ref current across rapid final transcript events.
		// Prefer ordered insert so late caller finals stay before the agent turn.
		stateMessagesRef.current = upsertVoiceTranscriptMessageMap(
			stateMessagesRef.current || {},
			{
				messageId,
				payload: {
					...(existing || {}),
					...payload
				},
				itemId,
				transcriptOrder
			}
		);
		const nextVoiceHistory = upsertVoiceTranscriptHistory(
			chatHistoryRef.current,
			voiceHistoryItemIndicesRef.current,
			{ itemId, role, text, transcriptOrder },
			transcriptOrder
		);
		chatHistoryRef.current = nextVoiceHistory.history;
		voiceHistoryItemIndicesRef.current = nextVoiceHistory.itemIndices;
		dispatch({
			type: 'upsert_voice_history',
			payload: { itemId, role, text, transcriptOrder }
		});
	};

	const reorderVoiceHangupMessages = (transcripts, actions) => {
		const next = orderVoiceHangupMessages(
			stateMessagesRef.current,
			transcripts,
			actions
		);
		if (next === stateMessagesRef.current) return;
		stateMessagesRef.current = next;
		dispatch({ type: 'replace_messages', payload: next });
	};

	const upsertVoiceClientActionMessage = (action, anchor = {}) => {
		if (!action?.callId || !action?.type) return null;
		const messageId = `voice-action-${action.callId}`;
		const existing = stateMessagesRef.current?.[messageId];
		const conversationId =
			voiceConversationId || getStoredConversationId() || null;
		const enabledProviders = {
			calendly: isCalendlyEnabled,
			calcom: isCalComEnabled,
			tidycal: isTidyCalEnabled
		};

		if (action.kind === 'booking') {
			const schedulerEmbed = resolveSchedulerEmbedForEventType(
				action.type,
				{
					eventPath: action.eventPath,
					hideEventDetails: action.hideEventDetails,
					hideCookieBanner: action.hideCookieBanner,
					hideEventDetail: action.hideEventDetail
				},
				enabledProviders
			);
			if (!schedulerEmbed) return null;
			removeExistingSchedulerEmbeds(schedulerEmbed, messageId);
			// Voice already speaks the handoff; show only the booking UI.
			const payload = {
				id: messageId,
				variant: 'chatbot',
				type: action.type,
				message: '',
				schedulerEmbed,
				loading: false,
				streaming: false,
				voiceCall: true,
				realtimeItemId: action.callId,
				conversationId,
				timestamp: existing?.timestamp || Date.now()
			};
			dispatch({
				type: existing ? 'update_message' : 'add_message',
				payload
			});
			return payload;
		}

		if (action.kind === 'custom_button') {
			if (!useCustomButtons) return null;
			// Voice already speaks the handoff; show only the CTA button.
			const payload = {
				id: messageId,
				variant: 'chatbot',
				type: 'custom_button',
				message: '',
				customButton: {
					url: action.url,
					functionKey: action.functionKey,
					buttonText: action.buttonText
				},
				loading: false,
				streaming: false,
				voiceCall: true,
				realtimeItemId: action.callId,
				conversationId,
				timestamp: existing?.timestamp || Date.now()
			};
			dispatch({
				type: existing ? 'update_message' : 'add_message',
				payload
			});
			return payload;
		}

		if (action.kind === 'support_escalation') {
			// Voice already speaks the confirmation; show only Yes/No.
			const payload = {
				id: messageId,
				variant: 'chatbot',
				type: 'support_escalation',
				message: '',
				responses: action.responses || {},
				isLast: true,
				loading: false,
				streaming: false,
				voiceCall: true,
				realtimeItemId: action.callId,
				conversationId,
				timestamp: existing?.timestamp || Date.now()
			};
			dispatch({
				type: existing ? 'update_message' : 'add_message',
				payload
			});
			return payload;
		}

		if (action.kind === 'stripe_billing') {
			// Voice already speaks the handoff; show only the billing UI.
			const payload = {
				id: messageId,
				variant: 'chatbot',
				type: 'stripe_billing',
				message: '',
				stripeBilling: action.stripeBilling,
				loading: false,
				streaming: false,
				voiceCall: true,
				realtimeItemId: action.callId,
				conversationId,
				timestamp: existing?.timestamp || Date.now()
			};
			dispatch({
				type: existing ? 'update_message' : 'add_message',
				payload
			});
			return payload;
		}

		if (action.kind === 'lookup_answer') {
			// Voice UI queues this until the post-tool agent transcript. Chat
			// history attaches sources onto that answer (text-chat shape) instead
			// of keeping a separate sources-only message.
			const sources = Array.isArray(action.sources) ? action.sources : [];
			const payload = {
				id: messageId,
				variant: 'chatbot',
				type: 'lookup_answer',
				message: action.message || '',
				sources,
				loading: false,
				streaming: false,
				voiceCall: true,
				realtimeItemId: action.callId,
				conversationId,
				timestamp: existing?.timestamp || Date.now()
			};
			if (sources.length) {
				pendingVoiceLookupSourcesRef.current =
					queuePendingVoiceLookupSources(
						pendingVoiceLookupSourcesRef.current,
						{
							callId: action.callId,
							sources,
							afterItemId: anchor.afterItemId,
							afterRole: anchor.afterRole
						}
					);
			}
			// Do not persist a standalone lookup row in chat message state.
			if (existing) {
				dispatch({
					type: 'remove_message',
					payload: { id: messageId }
				});
			}
			return payload;
		}

		// Future sanitized client_actions persist the same way: live view
		// queues them, hangup reorders by afterItemId, no per-type branch.
		const payload = {
			id: messageId,
			variant: 'chatbot',
			type: action.type,
			message: typeof action.message === 'string' ? action.message : '',
			loading: false,
			streaming: false,
			voiceCall: true,
			realtimeItemId: action.callId,
			conversationId,
			timestamp: existing?.timestamp || Date.now()
		};
		for (const [key, value] of Object.entries(action)) {
			if (
				key === 'kind' ||
				key === 'callId' ||
				key === 'type' ||
				key === 'message'
			) {
				continue;
			}
			payload[key] = value;
		}
		dispatch({
			type: existing ? 'update_message' : 'add_message',
			payload
		});
		stateMessagesRef.current = {
			...(stateMessagesRef.current || {}),
			[messageId]: {
				...(existing || {}),
				...payload
			}
		};
		return payload;
	};

	const voiceStartRequestedRef = useRef(false);
	/** Guards public start/end DOM events against duplicate exits. */
	const voiceCallActiveRef = useRef(false);
	/** After before_response lead submit, start voice once the form is gone. */
	const pendingVoiceAfterLeadRef = useRef(false);

	const startVoiceCall = () => {
		if (!isVoiceAgentCallAvailable || isFetching || isLeadFormVisible) {
			return false;
		}
		if (isVoiceCallView || voiceStartRequestedRef.current) {
			return true;
		}

		// Same gate as the first chat send: collect lead before a fresh call.
		if (shouldRequireLeadBeforeSend()) {
			setIsLeadCaptureLocked(true);
			setPendingLeadCapture({
				type: 'before_voice_call',
				trigger: false
			});
			const leadMessage = buildLeadFormMessage('before_response');
			if (leadMessage) {
				dispatch({
					type: 'add_message',
					payload: {
						...leadMessage,
						leadContext: {
							type: 'before_voice_call'
						}
					}
				});
				scrollToBottom(ref);
				return false;
			}
			setIsLeadCaptureLocked(false);
			setPendingLeadCapture(null);
		}

		voiceStartRequestedRef.current = true;
		voiceCallActiveRef.current = true;
		pendingVoiceLookupSourcesRef.current = [];
		// Unlock the tool-working chime under this click; VoiceCallView mounts
		// later in an effect, which is too late for autoplay policies.
		void primeSharedVoiceToolWorkingChime([
			voiceToolWorkingSrc,
			voiceToolSearchingSrc
		]);
		const conversationId = helpdeskActive ? getStoredConversationId() : getConversationId();
		setVoiceConversationId(conversationId);
		dispatch({ type: 'start_voice_history' });
		voiceHistoryItemIndicesRef.current = {};
		// Fold any leftover sources-only rows before snapshotting history.
		const historyMessages = mergeVoiceLookupSourcesIntoMessages(
			stateMessagesRef.current
		);
		if (historyMessages !== stateMessagesRef.current) {
			stateMessagesRef.current = historyMessages;
			dispatch({ type: 'merge_voice_lookup_sources' });
		}
		// API resumes via conversationId; keep the same prior turns on screen
		// so live voice transcripts append instead of looking like a fresh chat.
		setVoiceCallHistoryItems(buildVoiceCallHistoryItems(historyMessages));
		// docsbot_voice_call_start fires from VoiceCallView when the data
		// channel opens — same moment the connecting UI settles.
		setIsVoiceCallView(true);
		return true;
	};

	const prepareVoiceCall = async () => {
		const session = await ensureHelpdeskSession();
		const conversationId = session?.conversationId || getConversationId();
		setVoiceConversationId(conversationId);
		return { conversationId, token: session?.token };
	};
	const leaveUnavailableVoiceCall = () => {
		setIsVoiceCallView(false);
		const session = getHelpdeskSession();
		if (session) void refreshHelpdesk(session).catch(() => setHelpdeskError(true));
	};
	useEffect(() => {
		// Someone took over during the call. Their replies are in the chat.
		if (liveSupport || movedToEmail) setIsVoiceCallView(false);
	}, [liveSupport, movedToEmail]);

	const endVoiceCallView = () => {
		if (voiceCallActiveRef.current) {
			voiceCallActiveRef.current = false;
			voiceStartRequestedRef.current = false;
			// Hangup already copied live grouping onto the matching agent turns.
			pendingVoiceLookupSourcesRef.current = [];
			// Fold any legacy standalone lookup rows into their agent answers.
			dispatch({ type: 'merge_voice_lookup_sources' });
			const conversationId =
				conversationIdRef.current || getStoredConversationId() || null;
			document.dispatchEvent(
				new CustomEvent('docsbot_voice_call_end', {
					detail: { conversationId }
				})
			);
			setIsVoiceCallView(false);
			setVoiceCallHistoryItems([]);
		}
		return Array.isArray(chatHistoryRef.current)
			? chatHistoryRef.current
			: [];
	};

	const startVoiceCallRef = useRef(startVoiceCall);
	startVoiceCallRef.current = startVoiceCall;

	useEffect(() => {
		const handleStartVoiceCall = () => {
			clearPendingStartVoiceCall();
			const started = startVoiceCallRef.current() === true;
			Emitter.emit('docsbot_start_voice_call_complete', started);
		};

		Emitter.on('docsbot_start_voice_call', handleStartVoiceCall);
		// DocsBotAI.startVoiceCall() may open the widget before Chatbot commits;
		// consume the pending request once we are mounted.
		if (takePendingStartVoiceCall()) {
			handleStartVoiceCall();
		}

		return () => {
			Emitter.off('docsbot_start_voice_call', handleStartVoiceCall);
		};
	}, []);

	useEffect(() => {
		if (!pendingVoiceAfterLeadRef.current) return;
		if (isLeadFormVisible || isFetching) return;
		pendingVoiceAfterLeadRef.current = false;
		startVoiceCallRef.current();
	}, [isLeadFormVisible, isFetching]);

	useEffect(() => {
		if (!showVoiceCallOrbButton) {
			setIsVoiceOrbHovered(false);
		}
	}, [showVoiceCallOrbButton]);

	const getPiiRedactionSessionKey = (
		conversationId = getConversationId()
	) => {
		return getPiiRedactionSessionStorageKey(historyKey, conversationId);
	};

	const loadPiiRedactionSession = () => {
		const key = getPiiRedactionSessionKey();
		piiRedactionSessionKeyRef.current = key;
		if (!key) return null;

		try {
			const raw = localStorage.getItem(key);
			if (!raw) return null;

			const session = readPiiRedactionSessionStorageEnvelope(
				JSON.parse(raw)
			);
			if (!session) {
				localStorage.removeItem(key);
				return null;
			}

			return session;
		} catch (error) {
			console.warn(
				'DOCSBOT: Failed to load the local PII redaction session.',
				error
			);
			localStorage.removeItem(key);
			return null;
		}
	};

	const savePiiRedactionSession = () => {
		if (!shouldRedactPii || !piiRedactionGuardRef.current) return;

		const session = exportPiiRedactionGuardSession(
			piiRedactionGuardRef.current
		);
		const envelope = createPiiRedactionSessionStorageEnvelope(session);
		if (!envelope) return;

		const key =
			piiRedactionSessionKeyRef.current || getPiiRedactionSessionKey();
		if (!key) return;

		try {
			localStorage.setItem(key, JSON.stringify(envelope));
			piiRedactionSessionKeyRef.current = key;
		} catch (error) {
			console.warn(
				'DOCSBOT: Failed to save the local PII redaction session.',
				error
			);
		}
	};

	const clearPiiRedactionSession = () => {
		const key =
			piiRedactionSessionKeyRef.current ||
			getPiiRedactionSessionStorageKey(historyKey, getStoredConversationId());
		if (key) {
			localStorage.removeItem(key);
		}
		const prefix = `DocsBot_${historyKey}_piiRedactionSession_`;
		const sessionKeys = [];
		for (let index = 0; index < localStorage.length; index += 1) {
			const storageKey = localStorage.key(index);
			if (storageKey?.startsWith(prefix)) {
				sessionKeys.push(storageKey);
			}
		}
		sessionKeys.forEach((storageKey) => {
			localStorage.removeItem(storageKey);
		});
		piiRedactionSessionKeyRef.current = '';
	};

	const resetPiiRedactionGuard = () => {
		piiRedactionGuardRef.current = null;
		piiRedactionGuardPromiseRef.current = null;
		piiRedactionModeRef.current = null;
		piiRedactionBypassedRef.current = false;
		piiRedactionSessionKeyRef.current = '';
		setIsPiiRedactionLoading(false);
		setIsPiiRedactionOverrideAvailable(false);
		setIsPiiRedactionBypassed(false);
	};

	const getPiiRedactionGuard = async ({ allowBypass = false } = {}) => {
		if (!shouldRedactPii) return null;
		if (piiRedactionGuardRef.current) {
			return piiRedactionGuardRef.current;
		}

		if (!piiRedactionGuardPromiseRef.current) {
			setIsPiiRedactionLoading(true);
			const session = loadPiiRedactionSession();
			const guardOption =
				piiRedaction && typeof piiRedaction === 'object'
					? { ...piiRedaction, session }
					: { enabled: true, session };
			piiRedactionGuardPromiseRef.current = createPiiRedactionGuard(
				guardOption
			)
				.then((result) => {
					piiRedactionGuardRef.current = result?.guard || null;
					piiRedactionModeRef.current = result?.mode || null;
					if (!result?.guard) {
						console.warn(
							'DOCSBOT: PII redaction was requested, but this browser does not support the client-side redaction runtime.'
						);
					}
					return piiRedactionGuardRef.current;
				})
				.catch((error) => {
					console.warn(
						'DOCSBOT: Failed to initialize PII redaction. Sending the message without client-side redaction.',
						error
					);
					piiRedactionGuardRef.current = null;
					piiRedactionModeRef.current = null;
					return null;
				})
				.finally(() => {
					piiRedactionBypassedRef.current = false;
					setIsPiiRedactionLoading(false);
					setIsPiiRedactionOverrideAvailable(false);
					setIsPiiRedactionBypassed(false);
				});
		}

		if (allowBypass && piiRedactionBypassedRef.current) {
			return null;
		}

		return piiRedactionGuardPromiseRef.current;
	};

	const protectTextForRequest = async (text) => {
		if (!shouldRedactPii || typeof text !== 'string' || !text) {
			return text;
		}

		const guard = await getPiiRedactionGuard({ allowBypass: true });
		if (!guard) return text;

		try {
			const safe = await guard.protect(text);
			savePiiRedactionSession();
			return safe?.text || text;
		} catch (error) {
			console.warn(
				'DOCSBOT: Failed to redact message PII. Sending the original message.',
				error
			);
			return text;
		}
	};

	useEffect(() => {
		if (!isOpen || !shouldRedactPii || piiRedactionGuardRef.current) {
			return;
		}

		setIsPiiRedactionOverrideAvailable(false);
		piiRedactionBypassedRef.current = false;
		setIsPiiRedactionBypassed(false);
		void getPiiRedactionGuard();
	}, [isOpen, piiRedaction, shouldRedactPii]);

	const handlePiiRedactionBypass = () => {
		if (!showPiiRedactionStatus || !isPiiRedactionOverrideAvailable) {
			return;
		}

		piiRedactionBypassedRef.current = true;
		setIsPiiRedactionBypassed(true);
		void sendCurrentChatMessage();
	};

	const revealTextFromResponse = (text) => {
		if (
			!shouldRedactPii ||
			typeof text !== 'string' ||
			!piiRedactionGuardRef.current
		) {
			return text;
		}

		try {
			return piiRedactionGuardRef.current.reveal(text);
		} catch (error) {
			console.warn(
				'DOCSBOT: Failed to restore PII placeholders in the assistant response.',
				error
			);
			return text;
		}
	};

	const revealResponsePayload = (payload) => {
		if (!payload || typeof payload !== 'object') return payload;

		return {
			...payload,
			...(typeof payload.answer === 'string' && {
				answer: revealTextFromResponse(payload.answer)
			}),
			...(typeof payload.message === 'string' && {
				message: revealTextFromResponse(payload.message)
			}),
			...(Array.isArray(payload.history) && {
				history: revealHistoryFromResponse(payload.history)
			})
		};
	};

	const protectHistoryForRequest = async (history) => {
		if (!shouldRedactPii || !Array.isArray(history)) {
			return history;
		}

		return mapChatHistoryStrings(history, protectTextForRequest);
	};

	const revealHistoryFromResponse = (history) => {
		if (!Array.isArray(history)) {
			return history;
		}

		return mapChatHistoryStringsSync(history, revealTextFromResponse);
	};

	const stopResponse = () => {
		if (!isFetching) return;
		activeRequestIdRef.current = null;
		const controller = streamControllerRef.current;
		streamControllerRef.current = null;
		setStreamController(null);
		controller?.abort?.();
		controller?.close?.();
		dispatch({ type: 'stop_response', labels });
		setIsFetching(false);
	};

	const refreshChatHistory = async () => {
        cancelPendingGeneratedUiAction();
		activeRequestIdRef.current = null;
		setIsFetching(false);

		const activeStreamController = streamControllerRef.current;
		if (activeStreamController) {
			if (activeStreamController.abort) {
				activeStreamController.abort(); // If it's a fetch AbortController
			} else if (activeStreamController.close) {
				activeStreamController.close(); // If it's a WebSocket
			}

			setStreamController(null); // Clear the controller after aborting/closing
			streamControllerRef.current = null;
		}

		dispatch({ type: 'clear_messages' });
		localStorage.removeItem(`DocsBot_${historyKey}_chatHistory`);
		localStorage.removeItem(`DocsBot_${historyKey}_localChatHistory`);
		clearPiiRedactionSession();
		helpdeskGenerationRef.current += 1;
		helpdeskRealtimeStopRef.current?.();
		helpdeskRealtimeStopRef.current = null;
		helpdeskLatestSnapshotRef.current = null;
		helpdeskInitRef.current = null;
		helpdeskSessionRef.current = null;
		helpdeskRetryRef.current = null;
		helpdeskTurnRef.current = null;
		uploads.clear();
		setHelpdeskSessionInvalid(false);
		setHelpdeskTicket(null);
		setHelpdeskSession(null);
		setHelpdeskAgentReplied(false);
		setHelpdeskError(false);
		localStorage.removeItem(helpdeskKey);
		clearSupportSeen(localStorage, helpdeskKey);
		setHelpdeskReturnedAfter(null);
		conversationIdRef.current = null;
		localStorage.removeItem(conversationIdStorageKey);
		createConversationId();

		// Reset lead collection state so it can trigger again
		supportContactRef.current = {};
		setLeadCollected(isLeadCollectionSatisfied());
		setIsLeadCaptureLocked(false);
		setPendingLeadCapture(null);
		resetPiiRedactionGuard();

		// Read accepted overrides even if updateOptions has not rendered yet.
		const firstMessage = getCurrentLabels().firstMessage;
		if (firstMessage) {
			dispatch({
				type: 'add_message',
				payload: {
					id: uuidv4(),
					variant: 'chatbot',
					message: firstMessage,
					streaming: false,
					timestamp: Date.now()
				}
			});
		}
	};

	useLayoutEffect(() => {
		if (focusInputAfterResetRef.current) {
			focusInputAfterResetRef.current = false;
			inputRef.current?.focus();
		}
	}, [state.messages]);

	useEffect(() => {
		refreshChatHistoryRef.current = refreshChatHistory;
	});

	useEffect(() => {
		if (!isLeadCollectEnabled()) {
			setLeadCollected(false);
			return;
		}
		setLeadCollected(isLeadCollectionSatisfied());
	}, [identify, leadCollect]);

	useEffect(() => {
		// Runtime greeting changes apply to the next reset, not stored/live history.
		if (hasRestoredConversationRef.current) return;
		const addFirstMessage = async () => {
			if (Object.keys(stateMessagesRef.current || {}).length > 0) {
				return;
			}
			dispatch({
				type: 'add_message',
				payload: {
					id: uuidv4(),
					variant: 'chatbot',
					message: labels.firstMessage,
					streaming: false,
					timestamp: Date.now()
				}
			});
		};

		const fetchData = async () => {
			try {
				const savedConversationRaw = localStorage.getItem(
					`DocsBot_${historyKey}_chatHistory`
				);
				const savedConversation = savedConversationRaw
					? JSON.parse(savedConversationRaw)
					: null;

				const chatHistoryRaw = localStorage.getItem(
					`DocsBot_${historyKey}_localChatHistory`
				);
				const chatHistory = chatHistoryRaw
					? JSON.parse(chatHistoryRaw)
					: null;

				const currentTime = Date.now();
				let lastMsgTimeStamp = 0;
				if (savedConversation) {
					const convo = Object.values(savedConversation);
					// dont bother recreating the conversation if there is only one message (it's the first message)
					if (convo?.length > 1) {
						convo?.map((message, index) => {
							if (message?.timestamp > lastMsgTimeStamp) {
								lastMsgTimeStamp = message?.timestamp;
							}
						});
						if (
							currentTime - lastMsgTimeStamp >
							12 * 60 * 60 * 1000
						) {
							refreshChatHistory();
						} else {
							dispatch({
								type: 'load_conversation',
								payload: {
									savedConversation:
										mergeVoiceLookupSourcesIntoMessages(
											sanitizeRestoredConversation(
												savedConversation,
												{
													labels,
                                                allowLeadCollect:
														isLeadCollectEnabled()
												}
											)
										)
								}
							});
						}
					} else {
						await addFirstMessage();
					}
				} else if (labels.firstMessage) {
					//console.log(labels.firstMessage);
					await addFirstMessage();
				}

				if (chatHistory) {
					dispatch({
						type: 'save_history',
						payload: {
							chatHistory: chatHistory
						}
					});
				}

				//only focus on input if not mobile
				if (mediaMatch.matches && !isEmbeddedBox) {
					inputRef.current.focus();
				}
			} finally {
				hasRestoredConversationRef.current = true;
			}
		};

		fetchData();
	}, [labels.firstMessage]);

	useEffect(() => {
		if (!hasRestoredConversationRef.current) {
			return;
		}
		safeSetLocalStorageJson(
			`DocsBot_${historyKey}_chatHistory`,
			state.messages,
			{ trim: trimPersistedConversationMessages }
		);
	}, [state.messages]);

	useEffect(() => {
		if (hasRestoredConversationRef.current && state.chatHistory) {
			safeSetLocalStorageJson(
				`DocsBot_${historyKey}_localChatHistory`,
				state.chatHistory,
				{ trim: trimPersistedChatHistory }
			);
		}
	}, [state.chatHistory]);

	useEffect(() => {
		if (!isCalendlyEnabled) return;

		let cancelled = false;
		loadCalendlyWidgetScript()
			.then(() => {
				if (!cancelled) {
					setIsCalendlyScriptReady(true);
				}
			})
			.catch((error) => {
				console.warn('DOCSBOT: Failed to load Calendly widget', error);
			});

		return () => {
			cancelled = true;
		};
	}, [isCalendlyEnabled]);

	useEffect(() => {
		if (!isTidyCalEnabled) return;

		let cancelled = false;
		loadTidyCalWidgetScript()
			.then(() => {
				if (!cancelled) {
					setIsTidyCalScriptReady(true);
				}
			})
			.catch((error) => {
				console.warn('DOCSBOT: Failed to load TidyCal widget', error);
			});

		return () => {
			cancelled = true;
		};
	}, [isTidyCalEnabled]);

    async function sendGeneratedUiMessage(message) {
        if (generatedUiSendBusyRef.current || leadCollectionPendingRef.current || isLeadCaptureLocked || isLeadFormVisible || isFetching) return false;
        generatedUiSendBusyRef.current = true;
        try { return await fetchAnswer(message, [], {generatedUiAction:true}); }
        finally { generatedUiSendBusyRef.current = false; }
    }

	async function fetchAnswer(question, image_urls = [], options = {}) {
        let uiMessageAccepted = false;
        if (!options.bypassLeadCollect && (leadCollectionPendingRef.current || isLeadCaptureLocked || isLeadFormVisible)) return false;
		if (!liveSupport && !options.bypassLeadCollect && shouldRequireLeadBeforeSend()) {
            leadCollectionPendingRef.current = true;
			setIsLeadCaptureLocked(true);
			setPendingLeadCapture({
				type: 'before_response',
				question,
				imageUrls: image_urls,
				audio: options.audio,
				audioUserMessageId: options.audioUserMessageId,
                generatedUiAction: options.generatedUiAction === true,
				trigger: false
			});
			const leadMessage = buildLeadFormMessage('before_response');
			if (leadMessage) {
				dispatch({
					type: 'add_message',
					payload: {
						...leadMessage,
						leadContext: {
							type: 'before_response',
							question,
							imageUrls: image_urls,
							audio: options.audio,
							audioUserMessageId: options.audioUserMessageId,
                            generatedUiAction: options.generatedUiAction === true
						}
					}
				});
				scrollToBottom(ref);
                if (options.generatedUiAction) return new Promise(resolve => {pendingGeneratedUiResultRef.current = resolve;});
				return;
			}
            leadCollectionPendingRef.current = false;
			setIsLeadCaptureLocked(false);
		}

        if (options.generatedUiAction) dispatch({type:'add_message',payload:{id:uuidv4(),variant:'user',message:question,timestamp:Date.now(),loading:false}});
		let helpdeskSession = null;
		const helpdeskGeneration = helpdeskGenerationRef.current;
		if (helpdeskActive || isNativeConversationId(getStoredConversationId())) {
			setIsFetching(true);
			try {
				helpdeskSession = await ensureHelpdeskSession();
				if (helpdeskGeneration !== helpdeskGenerationRef.current) return false;
				if (!helpdeskSession && (options.supportFiles?.length || options.supportOnly)) throw new Error('Support session changed');
				if (helpdeskSession) {
					const current = await refreshHelpdesk(helpdeskSession);
					if (helpdeskGeneration !== helpdeskGenerationRef.current) return false;
					if (!current || current.ticket?.movedToEmail || ((options.supportFiles?.length || options.supportOnly) && !isLiveHelpdesk(current.ticket))) {
						throw Object.assign(new Error('Support channel changed'), { channelChanged: true });
					}
					if (isLiveHelpdesk(current.ticket)) {
						if (image_urls.length || options.audio) throw new Error('Use the support file picker');
						const clientMessageId = options.userMessageId || uuidv4();
						const attachmentIds = options.supportFiles?.map(file => file.id) || [];
						const response = await helpdeskFetch(`${helpdeskUrl(helpdeskSession)}/messages`, {
							method: 'POST', headers: helpdeskHeaders(helpdeskSession),
							body: JSON.stringify({
								text: question.trim() ? await protectTextForRequest(question) : '',
								clientMessageId, ...(attachmentIds.length && { attachmentIds })
							})
						});
						if (helpdeskGeneration !== helpdeskGenerationRef.current || getHelpdeskSession()?.token !== helpdeskSession.token) return false;
						checkHelpdeskResponse(response);
						helpdeskRetryRef.current = null;
						if (attachmentIds.length) uploads.clear();
						setIsFetching(false);
						return true;
					}
				}
			} catch (error) {
				if (helpdeskGeneration !== helpdeskGenerationRef.current) return false;
				setHelpdeskError(!error.channelChanged);
				if (options.userMessageId) {
					helpdeskRetryRef.current = { text: question, id: options.userMessageId, files: options.supportFiles?.map(file => file.id).join(',') };
					dispatch({ type: 'remove_message', payload: { id: options.userMessageId } });
					setChatInput(question);
				}
				setIsFetching(false);
				return false;
			}
		}
		const id = uuidv4();
		const audio = typeof options.audio === 'string' ? options.audio : null;
		const audioUserMessageId = options.audioUserMessageId || null;
		setIsFetching(true);
		let answerId = null;

		requestIdCounterRef.current += 1;
		const requestId = requestIdCounterRef.current;
		activeRequestIdRef.current = requestId;

		const abortController = new AbortController();
		setStreamController(abortController);
		streamControllerRef.current = abortController;
		const requestConversationId = isAgent ? getConversationId() : null;
		if (helpdeskSession) helpdeskTurnRef.current = { requestId, answerId: id, userMessageId: options.userMessageId, question };
		const isCurrentRequest = () =>
			activeRequestIdRef.current === requestId &&
			!abortController.signal.aborted;

		dispatch({
			type: 'add_message',
			payload: {
				id,
				variant: 'chatbot',
				message: null,
				loading: true,
				streaming: false,
				timestamp: Date.now()
			}
		});

		// Change this to use native JS event
		document.dispatchEvent(
			new CustomEvent('docsbot_fetching_answer', {
				detail: {
					question: audio ? null : question,
					audio: Boolean(audio)
				}
			})
		);

		let answer = '';
		let pendingSchedulerEmbed = null;
		let currentAgentActivity = null;
		let hasStartedStreaming = false;
		const safeQuestion = audio
			? question
			: await protectTextForRequest(question);
		if (!isCurrentRequest()) return;
		// Use metadataOverride if provided (e.g. from lead form submission) to avoid
		// stale closure over identify that hasn't re-rendered yet.
		const metadata =
			options.metadataOverride || mergeIdentifyMetadata(identify);
		if (!Object.prototype.hasOwnProperty.call(metadata, 'referrer')) {
			metadata.referrer = window.location.href;
		}

		if (isAgent) {
			const sse_req = {
				stream: true,
				...(audio ? { audio } : { question: safeQuestion }),
				format: 'markdown',
				human_escalation: useEscalation || helpdeskEnabled ? true : false,
				followup_rating: useFeedback ? true : false,
				document_retriever: true,
				calendly: isCalendlyEnabled,
				calcom: isCalComEnabled,
				tidycal: isTidyCalEnabled,
				full_source: false,
				inline_media_source_player: inlineMediaSourcePlayer === true,
				metadata,
				testing: Boolean(testing),
				conversationId: requestConversationId,
				context_items: contextItems || 6,
				autocut: 2,
				default_language: browserRequestLanguageTag,
				image_urls:
					image_urls.length > 0 && useImageUpload
						? image_urls
						: undefined,
				...(signature &&
					reasoningEffort && {
						reasoning_effort: reasoningEffort
					}),
				...(useWebSearch && { web_search: true }),
				...(useCustomButtons && { custom_buttons: true }),
				...(useGenerativeUI === true && { generative_ui: true })
			};

			// Track retry attempts - start at 0 so we get a total of 3 attempts (initial + 2 retries)
			let retryCount = 0;
			const MAX_RETRIES = 2;

			try {
				//console.log(sse_req);
				const apiUrl = `${apiBaseUrl}/teams/${teamId}/bots/${botId}/chat-agent`;
				let helpdeskPausedConflict = false;
				await fetchEventSource(apiUrl, {
					signal: abortController.signal,
					// Default false aborts SSE on tab blur and POSTs again on focus — skip that.
					openWhenHidden: true,
					headers: {
						'Content-Type': 'application/json',
						accept: 'application/json',
						...(helpdeskSession && { 'X-Helpdesk-Token': helpdeskSession.token }),
						// Set Authorization header if signature is provided
						...(signature && {
							Authorization: `Bearer ${signature}`
						})
					},
					method: 'POST',
					body: JSON.stringify(sse_req),
					async onopen(response) {
						// Check if the response is valid
						if (response.ok) {
							return; // Connection established successfully
						} else if (
							response.status >= 400 &&
							response.status < 500
						) {
							if (response.status === 409 && helpdeskSession) helpdeskPausedConflict = true;
							// All client-side errors (including 429) are not retriable
							let errorMessage = `HTTP error ${response.status}`;

							// Try to extract error message from response body
							try {
								const responseBody = await response.text();
								if (responseBody && responseBody.trim()) {
									try {
										const parsedBody =
											JSON.parse(responseBody);
										if (parsedBody && parsedBody.error) {
											errorMessage = parsedBody.error;
										}
									} catch (parseError) {
										// If we can't parse as JSON, use the raw response text
										errorMessage = responseBody.trim();
									}
								}
							} catch (e) {
								// If we can't read the response body, use the default error message
								console.error(
									'DOCSBOT: Failed to parse error response:',
									e
								);
							}

							// Create error with status code
							const error = new FatalError(errorMessage);
							error.status = response.status;
							error.helpdeskPausedConflict = helpdeskPausedConflict;
							throw error;
						} else {
							// Server errors or network issues should be retried
							throw new RetriableError(
								`HTTP error ${response.status}`
							);
						}
					},
					async onmessage(event) {
						if (!isCurrentRequest()) {
							return;
						}

						const data = event;
						//console.log(data.event);

						// If server sends an error event, handle accordingly
						if (data.event === 'error') {
							let errorCode;
							try { errorCode = JSON.parse(data.data)?.code; } catch {}
							if (helpdeskSession && errorCode === 'HELPDESK_AI_PAUSED') {
								interruptHelpdeskTurn();
								try { await refreshHelpdesk(helpdeskSession); } catch { setHelpdeskError(true); }
								return;
							}
							helpdeskTurnRef.current = null;
							const errorMessage =
								data.data ||
								'Sorry, something went wrong. Please try again.';
							if (audioUserMessageId) {
								dispatch({
									type: 'update_message',
									payload: {
										id: audioUserMessageId,
										loading: false
									}
								});
							}
							dispatch({
								type: 'update_message',
								payload: {
									id,
									variant: 'chatbot',
									type: data.event,
									message: errorMessage,
									loading: false,
									error: true,
									...(helpdeskEnabled && !audio && typeof safeQuestion === 'string' && { helpdeskQuestion: safeQuestion.slice(0, 10000) }),
									streaming: false,
									agentActivity: null
								}
							});
							currentAgentActivity = null;
							setIsFetching(false);
							scrollToBottom(ref);
							abortController.abort();
							return;
						}

						if (data.event === 'user_message') {
							if (!audioUserMessageId || !data.data) {
								return;
							}

							try {
								const userMessageData = JSON.parse(data.data);
								if (
									userMessageData?.source === 'audio' &&
									typeof userMessageData.message === 'string'
								) {
									dispatch({
										type: 'update_message',
										payload: {
											id: audioUserMessageId,
											message: userMessageData.message,
											loading: false
										}
									});
								}
							} catch (error) {
								console.warn(
									'DOCSBOT: Failed to parse user_message event',
									error
								);
							}
							return;
						}

						// Agent SSE: reasoning + tool_call use JSON `data`; stream uses plain text (see agentActivityFromSse.js)
						if (data.event === 'tool_call') {
							const toolCall = parseToolCallPayload(data.data);
							document.dispatchEvent(
								new CustomEvent('docsbot_tool_call', {
									detail: {
										name:
											typeof toolCall?.name === 'string'
												? toolCall.name
												: '',
										data: parseToolCallDataPayload(
											toolCall?.params
										)
									}
								})
							);
							const schedulerEmbedFromTool =
								resolveSchedulerEmbedForToolCall(toolCall, {
									calendly: isCalendlyEnabled,
									calcom: isCalComEnabled,
									tidycal: isTidyCalEnabled
								});
							if (schedulerEmbedFromTool) {
								removeExistingSchedulerEmbeds(
									schedulerEmbedFromTool,
									id
								);
								pendingSchedulerEmbed = schedulerEmbedFromTool;
								dispatch({
									type: 'update_message',
									payload: {
										id,
										schedulerEmbed: pendingSchedulerEmbed
									}
								});
							}
							if (hasStartedStreaming) {
								return;
							}
							const activity = agentActivityFromSseEvent(
								'tool_call',
								data.data
							);
							if (activity && showAgentActivity !== false) {
								currentAgentActivity = activity;
								dispatch({
									type: 'update_message',
									payload: { id, agentActivity: activity }
								});
							}
							return;
						}
						if (data.event === 'reasoning') {
							if (hasStartedStreaming) {
								return;
							}
							const isEmptyReasoning = isEmptyReasoningEvent(
								data.data
							);
							if (
								isEmptyReasoning &&
								currentAgentActivity?.kind === 'web_search'
							) {
								return;
							}
							const activity = agentActivityFromSseEvent(
								'reasoning',
								data.data
							);
							if (activity && showAgentActivity !== false) {
								currentAgentActivity = activity;
								dispatch({
									type: 'update_message',
									payload: { id, agentActivity: activity }
								});
							}
							return;
						}

                        if (data.event === 'answer_delta') {
                            hasStartedStreaming = true;
                            currentAgentActivity = null;
                            answer += decodeAnswerDelta(data.data);
                            dispatch({type:'update_message',payload:{id,message:revealTextFromResponse(answer),loading:false,streaming:true,agentActivity:null}});
                            return;
                        }

						if (data.event === 'stream') {
							hasStartedStreaming = true;
							// Handle empty data fields as line breaks to preserve formatting
							if (data.data === '') {
								answer += '\n';
							} else {
								answer += data.data;
							}
							const revealedAnswer =
								revealTextFromResponse(answer);
							dispatch({
								type: 'update_message',
								payload: {
									id,
									variant: 'chatbot',
									message: revealedAnswer,
									sources: null,
									loading: false,
									streaming: true,
									agentActivity: null
								}
							});
							currentAgentActivity = null;
						} else {
							if (data.data) {
								const rawFinalData = JSON.parse(data.data);
								const finalData =
									revealResponsePayload(rawFinalData);
								const isCustomButton =
									data.event === 'custom_button';
								const eventSchedulerEmbed = isCustomButton
									? null
									: resolveSchedulerEmbedForEventType(
											data.event,
											finalData,
											{
												calendly: isCalendlyEnabled,
												calcom: isCalComEnabled,
												tidycal: isTidyCalEnabled
											}
										);
								if (eventSchedulerEmbed) {
									removeExistingSchedulerEmbeds(
										eventSchedulerEmbed,
										id
									);
								}
								//console.log(finalData);

								const terminalMessage = isCustomButton
									? finalData.message || finalData.answer
									: finalData.answer;

								const finalMessageId =
									data.event === 'is_resolved_question'
										? uuidv4()
										: id;

								dispatch({
									type:
										data.event === 'is_resolved_question'
											? 'add_message'
											: 'update_message',
									payload: {
										id: finalMessageId,
										variant: 'chatbot',
										type: data.event,
										message: terminalMessage,
										...(isCustomButton && {
											customButton: {
												url: finalData.url,
												functionKey:
													finalData.functionKey,
												buttonText:
													finalData.buttonText,
												message: finalData.message,
												answer: finalData.answer
											}
										}),
										sources: finalData.sources || null,
									uiInterrupted: false,
										answerId:
											answerId || finalData.id || null, // use saved prev id for feedback button
										conversationId: requestConversationId,
										loading: false,
										streaming: false,
										responses: finalData.options || null,
										agentActivity: null,
										stripeBilling:
											finalData.stripeBilling || null,
										schedulerEmbed:
											pendingSchedulerEmbed ||
											eventSchedulerEmbed
									}
								});
								currentAgentActivity = null;

								answerId = finalData.id || null; // save the answer id for the feedback button
								uiMessageAccepted = true;
                                let newChatHistory = finalData.history;

								dispatch({
									type: 'save_history',
									payload: {
										chatHistory: newChatHistory
									}
								});

								// Change this to use native JS event
								document.dispatchEvent(
									new CustomEvent(
										'docsbot_fetching_answer_complete',
										{ detail: finalData }
									)
								);
								helpdeskTurnRef.current = null;
								setIsFetching(false);
							} else {
								console.warn(
									'DOCSBOT: Received empty data on message event',
									event
								);
							}
						}
					},
					onerror(err) {
						if (err instanceof FatalError) {
							throw err;
						}
						if (err instanceof RetriableError) {
							retryCount += 1;
							if (retryCount > MAX_RETRIES) {
								throw new FatalError(
									'Failed to connect after several attempts. Please try again later.'
								);
							}
							return Math.min(1000 * 2 ** retryCount, 10000);
						}
						// Only RetriableError opts into library retry; never use default ~1s retry.
						const message =
							err &&
							typeof err.message === 'string' &&
							err.message
								? err.message
								: 'The connection was interrupted.';
						const wrapped = new FatalError(message);
						if (err && typeof err.status === 'number') {
							wrapped.status = err.status;
						}
						throw wrapped;
					}
				});
                if (isCurrentRequest() && !uiMessageAccepted) throw new FatalError(labels.uiInterrupted);
			} catch (error) {
				if (!isCurrentRequest()) {
					return;
				}

				if (helpdeskSession && error?.status === 409 && options.userMessageId) {
					dispatch({ type: 'remove_message', payload: { id } });
					dispatch({ type: 'remove_message', payload: { id: options.userMessageId } });
					helpdeskRetryRef.current = { text: question, id: options.userMessageId };
					setChatInput(question);
					helpdeskTurnRef.current = null;
					setIsFetching(false);
					try { await refreshHelpdesk(helpdeskSession); } catch { setHelpdeskError(true); }
					return false;
				}
				helpdeskTurnRef.current = null;
				console.error('DOCSBOT: Failed to fetch answer:', error);

				let errorMessage = 'Unknown error. Please try again later.';
				let isRateLimitError = false;
				if (error instanceof FatalError && error.message) {
					errorMessage = error.message;
					isRateLimitError = error.status === 429;
				} else if (error instanceof Error && error.message) {
					errorMessage = error.message;
				}

				if (audioUserMessageId) {
					dispatch({
						type: 'update_message',
						payload: {
							id: audioUserMessageId,
							loading: false
						}
					});
				}

				dispatch({
					type: 'update_message',
					payload: {
						id,
						variant: 'chatbot',
						message: errorMessage,
						loading: false,
						error: true,
						...(helpdeskEnabled && !audio && typeof safeQuestion === 'string' && { helpdeskQuestion: safeQuestion.slice(0, 10000) }),
						isRateLimitError,
						streaming: false,
						agentActivity: null
					}
				});
				currentAgentActivity = null;
				setIsFetching(false);
				scrollToBottom(ref);
			}
		} else {
			const history = await protectHistoryForRequest(
				state.chatHistory || []
			);
			if (!isCurrentRequest()) return;
			const req = {
				question: safeQuestion,
				markdown: true,
				history,
				metadata,
				testing: Boolean(testing),
				context_items: contextItems || 6,
				autocut: 2
			};
			if (signature) {
				req.auth = signature;
			}

			const apiUrl = `${apiBaseUrl.replace(/^http/, 'ws')}/teams/${teamId}/bots/${botId}/chat`;
			const ws = new WebSocket(apiUrl);
			setStreamController(ws);
			streamControllerRef.current = ws;

			let finishWebSocket;
			const webSocketResult = new Promise(resolve => { finishWebSocket = resolve; });

			// Send message to server when connection is established
			ws.onopen = function (event) {
				if (!isCurrentRequest()) return;
				ws.send(JSON.stringify(req));
			};

			ws.onerror = function (event) {
                finishWebSocket(false);
				if (!isCurrentRequest()) return;
				console.error('DOCSBOT: WebSocket error', event);
				dispatch({
					type: 'update_message',
					payload: {
						id,
						variant: 'chatbot',
						message:
							'There was a connection error. Please try again.',
						loading: false,
						error: true,
						streaming: false
					}
				});
				if (activeRequestIdRef.current === requestId) {
					setIsFetching(false);
				}
			};

			ws.onclose = function (event) {
                finishWebSocket(false);
				if (!isCurrentRequest()) return;
				if (!event.wasClean) {
					dispatch({
						type: 'update_message',
						payload: {
							id,
							message:
								'There was a network error. Please try again.',
							loading: false,
							error: true,
							streaming: false
						}
					});
				}
				if (activeRequestIdRef.current === requestId) {
					setIsFetching(false);
				}
				setStreamController((current) =>
					current === ws ? null : current
				);
			};

			// Receive message from server word by word. Display the words as they are received.
			ws.onmessage = async function (event) {
				if (!isCurrentRequest()) return;
				const data = JSON.parse(event.data);
				if (data.sender === 'bot') {
					if (data.type === 'stream') {
						//append to answer
						answer += data.message;
						const revealedAnswer = revealTextFromResponse(answer);
						dispatch({
							type: 'update_message',
							payload: {
								id,
								variant: 'chatbot',
								message: revealedAnswer,
								sources: null,
								loading: false,
								streaming: true
							}
						});
					} else if (data.type === 'info') {
					} else if (data.type === 'end') {
						const rawFinalData = JSON.parse(data.message);
						const finalData = revealResponsePayload(rawFinalData);
                        finishWebSocket(!finalData.error);
						dispatch({
							type: 'update_message',
							payload: {
								id,
								variant: 'chatbot',
								message: finalData.answer,
								sources: finalData.sources,
								answerId: finalData.id,
								rating: finalData.rating,
								loading: false,
								streaming: false,
								stripeBilling: finalData.stripeBilling || null
							}
						});
						dispatch({
							type: 'save_history',
							payload: {
								chatHistory: finalData.history
							}
						});
						ws.close();
						// Change this to use native JS event
						document.dispatchEvent(
							new CustomEvent(
								'docsbot_fetching_answer_complete',
								{ detail: finalData }
							)
						);
						if (activeRequestIdRef.current === requestId) {
							setIsFetching(false);
						}
					} else if (data.type === 'error') {
                        finishWebSocket(false);
						dispatch({
							type: 'update_message',
							payload: {
								id,
								variant: 'chatbot',
								message: data.message,
								loading: false,
								error: true,
								streaming: false
							}
						});
						ws.close();
						if (activeRequestIdRef.current === requestId) {
							setIsFetching(false);
						}
					}
				}
			};
            uiMessageAccepted = await webSocketResult;
		}
        return uiMessageAccepted;
	}

	async function handleSubmit(event) {
		event.preventDefault();
		if (
			isPiiRedactionBlockingSend &&
			!isFetching &&
			!isRecordingAudio &&
			!isLeadFormVisible &&
			chatInput.trim().length >= minInputLength
		) {
			setIsPiiRedactionOverrideAvailable(true);
			return;
		}

		if (
			isFetching ||
			isPiiRedactionBlockingSend ||
			isRecordingAudio ||
			isLeadFormVisible ||
			chatInput.trim().length < minInputLength
		) {
			return;
		}

		sendCurrentChatMessage();
	}

	function sendCurrentChatMessage() {
		if (
			uploads.busy || movedToEmail ||
			isFetching ||
			isRecordingAudio ||
			isLeadFormVisible ||
			chatInput.trim().length < minInputLength
		) {
			return;
		}

		// Extract thumbnails for history storage if images exist
		const historyImageUrls =
			useImageUpload && selectedImages.length > 0
				? selectedImages.map((img) => img.thumbnailUrl)
				: undefined;
		const retry = helpdeskRetryRef.current;
		const userMessageId = retry?.text === chatInput && (retry.files || '') === uploads.files.map(file => file.id).join(',') ? retry.id : uuidv4();

		dispatch({
			type: 'add_message',
			payload: {
				id: userMessageId,
				variant: 'user',
				message: chatInput,
				...(uploads.files.length && { helpdeskAttachments: uploads.files, conversationId: getHelpdeskSession()?.conversationId }),
				loading: false,
				timestamp: Date.now(),
				imageUrls: historyImageUrls
			}
		});

		// Add full-size image_urls to the API request if image upload is enabled
		fetchAnswer(chatInput, useImageUpload ? imageUrls : [], { userMessageId, supportFiles: uploads.files, supportOnly: liveSupport });

		// Clear the input and images after sending
		helpdeskRealtimeStopRef.current?.typing(false);
		setChatInput('');
		setSelectedImages([]);
		setImageUrls([]);

		scrollMessageToTopAfterRender(userMessageId);

		if (mediaMatch.matches) {
			inputRef.current?.focus();
		} else {
			inputRef.current?.blur();
		}
	}

	const primaryColor = color || '#1292EE';
	const isDarkTheme = effectiveTheme === 'dark';
	const isWhiteBrand = [
		'#ffffff',
		'#FFFFFF',
		'rgb(255, 255, 255)'
	].includes(color);
	const lightThemeAccentColor = isWhiteBrand ? '#314351' : primaryColor;
	// Preserve the site's configured brand color. The shared inbox and handoff
	// use small text, so require the WCAG AA foreground on either theme.
	const primaryTextColor = helpdeskEnabled
		? decideAccessibleTextColor(primaryColor)
		: isDarkTheme
			? decideBrandForeground(primaryColor)
			: decideTextColor(primaryColor);
	const userBubbleColor =
		isDarkTheme
			? deriveDarkBrandSurface(primaryColor, '#111827')
			: lightThemeAccentColor;
	const userBubbleTextColor = isDarkTheme || helpdeskEnabled
		? decideAccessibleTextColor(userBubbleColor)
		: decideTextColor(userBubbleColor);
	const darkThemeSurfaces = ['#111827', '#1f2937', '#182231', '#263244'];
	const accentColor = isDarkTheme
		? getContrastSafeAccentForSurfaces(primaryColor, darkThemeSurfaces, 3)
		: lightThemeAccentColor;
	const accentTextColor = isDarkTheme
		? getContrastSafeAccentForSurfaces(primaryColor, darkThemeSurfaces, 4.5)
		: lightThemeAccentColor;
	const accentFillTextColor = decideAccessibleTextColor(accentColor);
	const shouldInvertDocsBotHeaderLogo =
		isDarkTheme &&
		primaryTextColor === '#000000' &&
		typeof logo === 'string' &&
		logo.toLowerCase().includes('docsbot-logo-white');
	const chatThemeStyles = {
		'--docsbot-color-main': accentColor,
		'--docsbot-color-main-contrast': accentFillTextColor,
		'--docsbot-header--bg': primaryColor,
		'--docsbot-header--color': primaryTextColor,
		'--docsbot-reset-button--bg': primaryColor,
		'--docsbot-reset-button--color': primaryTextColor,
		'--docsbot-user--bg': userBubbleColor,
		'--docsbot-user--color': userBubbleTextColor,
		'--docsbot-input--hover': accentColor,
		'--docsbot-submit-button--bg': primaryColor,
		'--docsbot-submit-button--color': primaryTextColor,
		'--docsbot-logo--color': accentColor,
		'--docsbot-image-upload-btn--color': accentColor,
		'--docsbot-drag-border-color': accentColor,
		'--docsbot-focus-ring': accentColor,
		...(isDarkTheme
			? {
					'--docsbot-color-contrast': primaryTextColor,
					'--docsbot-link-color': accentTextColor
				}
			: {})
	};

	const [parsedFooterText, setParsedFooterText] = useState(null);

	const syncAtBottom = () => {
		const chatContainer = ref.current;
		if (!chatContainer) return;
		const effectiveScrollHeight =
			chatContainer.scrollHeight - bottomScrollSpacerHeight;
		const atBottom =
			chatContainer.scrollTop + chatContainer.offsetHeight >=
			effectiveScrollHeight - 1;
		setIsAtBottom(atBottom);
	};

	const scrollToLatestContent = () => {
		const chatContainer = ref.current;
		if (!chatContainer) return;
		chatContainer.scrollTop =
			chatContainer.scrollHeight -
			bottomScrollSpacerHeight -
			chatContainer.clientHeight;
	};

	useEffect(() => {
		// Composer growth and container resizing change the visible bottom even
		// without a scroll event. Keep the latest-message control reachable.
		return observeMessageViewport(ref.current, syncAtBottom);
	}, [bottomScrollSpacerHeight]);

	useLayoutEffect(() => {
		syncAtBottom();
	}, [bottomScrollSpacerHeight, state.messages]);

	useLayoutEffect(() => {
		// Bring a support reply into view for a customer already reading the
		// latest message. Never move someone who has scrolled up.
		const id = followSupportReplyRef.current;
		if (!id || !state.messages?.[id]) return;
		followSupportReplyRef.current = null;
		let frames = 0;
		let frameId = null;
		let placed = 0;
		const follow = () => {
			const container = ref.current;
			const message = messagesRefs.current[id]?.current;
			// The customer scrolled up while this was settling. Leave them there.
			if (!container || container.scrollTop < placed - 2) return;
			const latest = container.scrollHeight - bottomScrollSpacerHeight - container.clientHeight;
			const top = message ? container.scrollTop + message.getBoundingClientRect().top -
				container.getBoundingClientRect().top - 16 : latest;
			container.scrollTop = Math.max(0, Math.min(latest, top));
			placed = container.scrollTop;
			// The status card can resize the viewport just after a reply appears.
			if (++frames < 4) frameId = window.requestAnimationFrame(follow);
		};
		follow();
		return () => frameId !== null && window.cancelAnimationFrame(frameId);
	}, [state.messages]);

	useLayoutEffect(() => {
		if (!anchoredTopScrollMessageId) return;

		const topScrollGap = 16;

		let frameId = null;
		let attempts = 0;
		const maxAttempts = 3;

		const scrollWhenReady = () => {
			const messageRef = messagesRefs.current[anchoredTopScrollMessageId];
			const container = ref.current;
			const messageEl = messageRef?.current;
			if (container && messageEl) {
				const shouldUseBottomSpacer =
					!isEmbeddedBox || !isEmbeddedAutoHeightHost();
				if (
					isEmbeddedBox &&
					shouldUseBottomSpacer &&
					anchoredTopScrollClientHeightRef.current === null
				) {
					anchoredTopScrollClientHeightRef.current =
						container.clientHeight;
				}
				const containerRect = container.getBoundingClientRect();
				const messageRect = messageEl.getBoundingClientRect();
				const targetScrollTop = Math.max(
					0,
					container.scrollTop +
						messageRect.top -
						containerRect.top -
						topScrollGap
				);
				const scrollHeightWithoutSpacer =
					container.scrollHeight - bottomScrollSpacerHeight;
				const effectiveClientHeight =
					isEmbeddedBox &&
					anchoredTopScrollClientHeightRef.current !== null
						? anchoredTopScrollClientHeightRef.current
						: container.clientHeight;
				const neededSpacerHeight = Math.max(
					0,
					shouldUseBottomSpacer
						? Math.min(
								effectiveClientHeight,
								Math.ceil(
									targetScrollTop +
										effectiveClientHeight -
										scrollHeightWithoutSpacer
								)
							)
						: 0
				);

				if (neededSpacerHeight !== bottomScrollSpacerHeight) {
					setBottomScrollSpacerHeight(neededSpacerHeight);
					frameId = window.requestAnimationFrame(scrollWhenReady);
					return;
				}

				if (pendingTopScrollMessageId === anchoredTopScrollMessageId) {
					container.scrollTop = targetScrollTop;
					setPendingTopScrollMessageId(null);
				}
				return;
			}

			attempts += 1;
			if (attempts < maxAttempts) {
				frameId = window.requestAnimationFrame(scrollWhenReady);
			}
		};

		frameId = window.requestAnimationFrame(scrollWhenReady);

		return () => {
			if (frameId !== null) {
				window.cancelAnimationFrame(frameId);
			}
		};
	}, [
		anchoredTopScrollMessageId,
		bottomScrollSpacerHeight,
		isEmbeddedBox,
		pendingTopScrollMessageId,
		state.messages
	]);

	useEffect(() => {
		if (isFetching) return;
		setAnchoredTopScrollMessageId(null);
		setPendingTopScrollMessageId(null);
		setBottomScrollSpacerHeight(0);
		anchoredTopScrollClientHeightRef.current = null;
	}, [isFetching]);

	useEffect(() => {
		if (labels.footerMessage) {
			setParsedFooterText(labels.footerMessage);
		} else {
			setParsedFooterText(null);
		}
	}, [labels.footerMessage]);

	const isWhite = ['#ffffff', '#FFFFFF', 'rgb(255, 255, 255)'].includes(
		color
	);
	const isFloatingSmall = !isEmbeddedBox && hideHeader;
	const chatRegionLabel = botName || labels.floatingButton;
	const messageFetchAnswer = useMessageAction(fetchAnswer);
	const messageNativeEscalate = useMessageAction(startNativeHelpdesk);
	const messageSupportCheck = useMessageAction(checkSupportAvailability);
	const messageAttachmentDownload = useMessageAction(downloadHelpdeskAttachment);
	const messageSendGeneratedUi = useMessageAction(sendGeneratedUiMessage);
	const messageLeadSubmit = useMessageAction(handleLeadCollectSubmit);
	const messageLeadRequest = useMessageAction(requestLeadCollectForEscalation);
	const messageLeadEscalated = useMessageAction(() => {
		setPendingLeadCapture(null);
		setIsLeadCaptureLocked(false);
	});
	const messageLeadCancel = useMessageAction((message) => {
		cancelPendingGeneratedUiAction();
		if (message?.leadForm?.cancellable) dispatch({ type: 'remove_message', payload: { id: message.id } });
		messageLeadEscalated();
	});
	const messageBookingMetadata = useMessageAction(async (metadata) => {
		if (!metadata || typeof metadata !== 'object') return;
		updateIdentity({ metadata });
		await updateConversationMetadata(metadata);
	});

	useEffect(() => {
		if (isOpen) {
			setTimeout(() => scrollToBottom(ref), 0);
		}
	}, [isOpen]);

	useEffect(() => {
		if (isEmbeddedBox || typeof setIsOpen !== 'function') return;

		const handleEscape = (event) => {
			if (event.key === 'Escape') {
				setIsOpen(false);
			}
		};

		document.addEventListener('keydown', handleEscape);
		return () => {
			document.removeEventListener('keydown', handleEscape);
		};
	}, [isEmbeddedBox, setIsOpen]);

	// Handle drag and drop events
	const handleDragEnter = (e) => {
		e.preventDefault();
		e.stopPropagation();
		setIsDragging(true);
	};

	const handleDragLeave = (e) => {
		e.preventDefault();
		e.stopPropagation();

		// Only reset isDragging if we're leaving the target element
		// and not entering a child element of the target
		if (!e.currentTarget.contains(e.relatedTarget)) {
			setIsDragging(false);
		}
	};

	const handleDragOver = (e) => {
		e.preventDefault();
		e.stopPropagation();
		if (!isDragging) setIsDragging(true);
	};

	const handleDrop = (e) => {
		e.preventDefault();
		e.stopPropagation();
		setIsDragging(false);

		const files = Array.from(e.dataTransfer.files);

		// Check if all files are images
		const allImages = files.every((file) => file.type.startsWith('image/'));

		if (files.length > 0 && !allImages) {
			console.warn('DOCSBOT: Only image files are allowed');
			return;
		}

		processImageFiles(files);
	};

	return (
		<div
			className={clsx(
				alignment === 'left' ? 'docsbot-left' : '',
				'docsbot-wrapper',
				isEmbeddedBox ? 'docsbot-embedded' : 'docsbot-floating',
				effectiveTheme === 'dark' && 'dark'
			)}
			part="wrapper"
			data-docsbot-theme={effectiveTheme}
			data-docsbot-helpdesk={helpdeskActive ? 'true' : undefined}
			style={{
				...(mediaMatch.matches && !isEmbeddedBox
					? {
							left:
								alignment === 'left'
									? horizontalMargin ?? 20
									: 'auto',
							right:
								alignment === 'right'
									? horizontalMargin ?? 20
									: 'auto',
							bottom: (verticalMargin ?? 20) + 80
						}
					: {}),
				...chatThemeStyles
			}}
		>
			<section
				className="docsbot-chat-container"
				id={chatPanelId}
				aria-label={chatRegionLabel}
			>
				<div className="docsbot-chat-inner-container">
					{!isEmbeddedBox && (
						<button
							type="button"
							className={'mobile-close-button'}
							onClick={(e) => {
								e.preventDefault();
								setIsOpen(false);
							}}
							aria-controls={chatPanelId}
							aria-label={labels.close}
						>
							<FontAwesomeIcon size="lg" icon={faXmark} />
							<span className="mobile-close-button-label">
								{labels.close}
							</span>
						</button>
					)}
					{isVoiceCallView ? (
						<VoiceCallView
							apiBase={apiBaseUrl}
							teamId={teamId}
							botId={botId}
							conversationId={voiceConversationId}
							signature={signature}
							identify={identify}
							labels={labels}
							color={color}
							historyItems={voiceCallHistoryItems}
							onConversationId={handleVoiceConversationId}
							onTranscriptFinal={upsertVoiceTranscriptMessage}
							onHangupMessageOrder={reorderVoiceHangupMessages}
							onClientAction={upsertVoiceClientActionMessage}
							onSchedulerBookingMetadata={async (metadata) => {
								if (!metadata || typeof metadata !== 'object') {
									return;
								}
								updateIdentity({ metadata });
								await updateConversationMetadata(metadata);
							}}
							fetchAnswer={fetchAnswer}
							isCalendlyScriptReady={isCalendlyScriptReady}
							isTidyCalScriptReady={isTidyCalScriptReady}
							leadCollectMode={leadCollect?.mode}
							onLeadCollectRequest={
								requestLeadCollectForEscalation
							}
							onPrepareCall={helpdeskActive ? prepareVoiceCall : undefined}
							onUnavailable={leaveUnavailableVoiceCall}
							support={helpdeskEnabled && getHelpdeskSession() ? {
								onNativeEscalate: messageNativeEscalate,
								onCheckSupport: messageSupportCheck,
								nativeTicket: helpdesk?.mode === 'ticket' || supportMode === 'ticket',
								supportMode: helpdesk?.mode === 'live' ? supportMode : null,
								supportTeam, supportEmails
							} : undefined}
							onExit={endVoiceCallView}
						/>
					) : (
						<>
							<div
								className={clsx(
									'docsbot-chat-header',
									isEmbeddedBox && hideHeader && 'unbranded',
									hasConversationStarted && 'is-small',
									liveSupport && 'is-support'
								)}
								data-shadow={
									isWhite &&
									(isFloatingSmall ||
										!isEmbeddedBox ||
										isEmbeddedBox)
								}
							>
								{liveSupport ? (
									<HelpdeskControls typing={staffTyping} ticket={helpdeskTicket} person={supportPerson} team={supportTeam} replied={helpdeskAgentReplied} labels={labels}
										disabled={isFetching || uploads.busy} onAction={changeHelpdeskChannel} />
								) : <div
									className="docsbot-chat-header-inner"
									style={{ width: '100%' }}
								>
									<button
										type="button"
										onClick={() => {
											// Reset hides this control; continue in the composer after render.
											focusInputAfterResetRef.current = true;
											refreshChatHistory();
										}}
										className="docsbot-chat-header-button"
										aria-label={labels?.resetChat}
									>
										<FontAwesomeIcon icon={faRefresh} />
									</button>
									<div
										className="docsbot-chat-header-content"
										style={{
											textAlign:
												headerAlignment === 'left'
													? 'left'
													: 'center'
										}}
									>
										{!(isEmbeddedBox && hideHeader) &&
											(logo ? (
												<div
													className="docsbot-chat-header-branded"
													style={{
														justifyContent:
															headerAlignment ===
															'left'
																? 'start'
																: 'center'
													}}
												>
													<img
														src={logo}
														alt={botName}
														className={
															shouldInvertDocsBotHeaderLogo
																? 'docsbot-header-logo-inverted'
																: undefined
														}
													/>
												</div>
											) : (
												<>
													<h1 className="docsbot-chat-header-title">
														{botName}
													</h1>
													<span className="docsbot-chat-header-subtitle">
														{description}
													</span>
												</>
											))}
									</div>
									{!isEmbeddedBox && (
										<div className="docsbot-chat-header-background-wrapper">
											<div
												className="docsbot-chat-header-background"
												data-shadow="true"
											/>
										</div>
									)}
								</div>}
							</div>

							<div
								className="docsbot-chat-message-container"
								// eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A scrollable log must support keyboard scrolling even when no messages contain links.
								tabIndex={helpdeskActive ? 0 : undefined}
								ref={ref}
								role="log"
								aria-live="polite"
								aria-relevant="additions text"
								aria-busy={isFetching ? 'true' : 'false'}
								aria-label={chatRegionLabel}
							>
								<ConversationMessages
									messagesRefs={messagesRefs}
									getStoredConversationId={getStoredConversationId}
									chatContainerRef={ref}
									fetchAnswer={messageFetchAnswer}
									nativeTicket={helpdesk?.mode === 'ticket' || supportMode === 'ticket'}
									supportMode={helpdesk?.mode === 'live' ? supportMode : null}
									onCheckSupport={messageSupportCheck}
									nativeHandoff={liveSupport || movedToEmail}
									onNativeEscalate={helpdeskEnabled && getHelpdeskSession() ? messageNativeEscalate : null}
									onHelpdeskDownload={messageAttachmentDownload}
									AttachmentList={HelpdeskAttachments}
									helpdeskLabels={labels}
									staffTypingName={staffTyping ? staffTyping.name || labels.helpdeskTeam : null}
									staffPhoto={supportPerson?.authorPhoto}
									supportTeam={supportTeam}
									supportEmails={supportEmails}
									supportWaiting={liveSupport && !helpdeskAgentReplied}
									supportSent={liveSupport && !helpdeskAgentReplied && helpdeskTicket.mode === 'ticket'}
									supportReturnedAfter={helpdeskReturnedAfter}
									onSendGeneratedUiMessage={messageSendGeneratedUi}
									uiActionsPending={isFetching || isLeadFormVisible || isLeadCaptureLocked}
									inputRef={inputRef}
									onLeadCollectSubmit={messageLeadSubmit}
									onLeadCollectRequest={messageLeadRequest}
									onLeadCollectEscalated={messageLeadEscalated}
									onLeadCollectCancel={messageLeadCancel}
									onSchedulerBookingMetadata={messageBookingMetadata}
									leadCollectMode={leadCollect?.mode}
									pendingLeadCapture={pendingLeadCapture}
									isCalendlyScriptReady={isCalendlyScriptReady}
									isTidyCalScriptReady={isTidyCalScriptReady}
								/>

								{!hasConversationStarted &&
									Object.keys(questions).length >= 1 && (
										<div
											className={clsx(
												'docsbot-chat-suggested-questions-container consecutive-bot-message',
												botIcon && 'has-avatar'
											)}
										>
											<span className="docsbot-chat-suggested-questions-title bg-slate-100 text-slate-800">
												{labels.suggestions}
											</span>
											<div className="docsbot-chat-suggested-questions-grid">
												{Object.keys(questions).map(
													(index) => {
														const suggestion =
															questions[index];
														const prompt =
															typeof suggestion ===
															'string'
																? suggestion
																: suggestion?.question;
														const chipLabel =
															typeof suggestion ===
															'string'
																? suggestion
																: (suggestion?.label ??
																	prompt);
														return (
															<button
																key={
																	'question' +
																	index
																}
																type="button"
																dir="auto"
																onClick={() => {
																	const messageId =
																		uuidv4();
																	dispatch({
																		type: 'add_message',
																		payload:
																			{
																				id: messageId,
																				variant:
																					'user',
																				message:
																					prompt,
																				loading: false,
																				timestamp:
																					Date.now()
																			}
																	});
																	fetchAnswer(
																		prompt
																	);
																	setChatInput(
																		''
																	);
																	scrollMessageToTopAfterRender(
																		messageId
																	);
																	if (
																		mediaMatch.matches
																	) {
																		inputRef.current?.focus();
																	} else {
																		inputRef.current?.blur();
																	}
																}}
																className="docsbot-chat-suggested-questions-button"
															>
																{chipLabel}
															</button>
														);
													}
												)}
											</div>
										</div>
									)}

								{bottomScrollSpacerHeight > 0 && (
									<div
										aria-hidden="true"
										style={{
											height: bottomScrollSpacerHeight,
											marginTop: 0,
											pointerEvents: 'none'
										}}
									/>
								)}
							</div>

							<div className="docsbot-chat-footer">
								{!isAtBottom && (
									<button
										type="button"
										className={clsx(
											'docsbot-scroll-button',
											isAtBottom && 'hide'
										)}
										onClick={scrollToLatestContent}
										aria-label="Scroll to latest messages"
									>
										<FontAwesomeIcon icon={faChevronDown} />
									</button>
								)}

								<div className="docsbot-chat-footer-inner-wrapper">
									<div className="docsbot-chat-input-container">
										{showPiiRedactionStatus && (
											<div
												className={clsx(
													'docsbot-privacy-protection-status',
													isPiiRedactionBypassed &&
														'is-bypassed'
												)}
												role="status"
												aria-live="polite"
											>
												<div
													className="docsbot-privacy-protection-loader"
													aria-hidden="true"
												>
													<Loader />
												</div>
												<div className="docsbot-privacy-protection-copy">
													<strong>
														{
															labels.privacyProtectionLoading
														}
													</strong>
													<span>
														{isPiiRedactionBypassed
															? labels.privacyProtectionBypassWarning
															: labels.privacyProtectionLoadingDetail}
													</span>
												</div>
												{isPiiRedactionOverrideAvailable &&
													!isPiiRedactionBypassed && (
														<button
															type="button"
															className="docsbot-privacy-protection-bypass"
															onClick={
																handlePiiRedactionBypass
															}
														>
															{
																labels.privacyProtectionSendAnyway
															}
														</button>
													)}
											</div>
										)}
										{helpdeskError && <div className="docsbot-helpdesk-notice is-error" role="alert"><span className="docsbot-helpdesk-notice-icon"><HelpdeskIcon kind="error" /></span><div className="docsbot-helpdesk-notice-content"><span>{labels.helpdeskError}</span>{helpdeskSessionInvalid && <button className="docsbot-helpdesk-reset" type="button" onClick={refreshChatHistory}>{labels.resetChat}</button>}</div></div>}
										{movedToEmail && <div className="docsbot-helpdesk-notice" role="status">
											<HelpdeskIcon kind="success" />
											<div className="docsbot-helpdesk-notice-content">
												<span>{labels.helpdeskMoved}</span>
												<button type="button" className="docsbot-helpdesk-reset" onClick={refreshChatHistory}>{labels.resetChat}</button>
											</div>
										</div>}
										{liveSupport && <HelpdeskFiles uploads={uploads} labels={labels} disabled={isFetching} />}
										<form
											hidden={movedToEmail}
											style={movedToEmail ? { display: 'none' } : undefined}
											className={`docsbot-chat-input-form ${hasDisabledSubmit && !isFetching ? 'has-disabled-submit' : ''} ${isRecordingAudio ? 'is-recording-audio' : ''}`}
											onSubmit={handleSubmit}
											onDragEnter={
												useImageUpload
													? handleDragEnter
													: null
											}
											onDragLeave={
												useImageUpload
													? handleDragLeave
													: null
											}
											onDragOver={
												useImageUpload
													? handleDragOver
													: null
											}
											onDrop={
												useImageUpload
													? handleDrop
													: null
											}
										>
											{/* Hidden file input */}
											{useImageUpload && (
												<input
													type="file"
													ref={fileInputRef}
													onChange={handleImageSelect}
													accept="image/*"
													multiple
													className="docsbot-hidden-file-input"
													aria-label="Upload image"
													tabIndex={-1}
												/>
											)}

											{isRecordingAudio && (
												<div
													className="docsbot-audio-recorder-overlay"
													role="group"
													aria-label={
														labels.audioRecord
													}
												>
													<button
														type="button"
														className="docsbot-audio-recorder-cancel"
														onClick={() =>
															stopAudioRecording({
																send: false
															})
														}
														aria-label={
															labels.cancel
														}
													>
														<FontAwesomeIcon
															icon={faXmark}
														/>
													</button>
													<div className="docsbot-audio-recorder-visual">
														<span className="docsbot-audio-recorder-time">
															{formatAudioRecordingTime(
																audioRecordingElapsedMs
															)}
														</span>
														<div
															className="docsbot-audio-recorder-wave"
															aria-hidden="true"
														>
															{audioWaveformLevels.map(
																(
																	level,
																	index
																) => (
																	<span
																		key={
																			index
																		}
																		style={{
																			height: `${Math.round(
																				2 +
																					level *
																						18
																			)}px`,
																			opacity:
																				0.42 +
																				level *
																					0.5
																		}}
																	/>
																)
															)}
														</div>
													</div>
													<button
														type="button"
														className="docsbot-audio-recorder-send"
														onClick={() =>
															stopAudioRecording({
																send: true
															})
														}
														aria-label={
															labels.submit
														}
													>
														<FontAwesomeIcon
															icon={faCheck}
														/>
													</button>
												</div>
											)}

											<div
												className={`docsbot-chat-input-wrapper ${selectedImages.length > 0 ? 'has-images' : ''} ${isDragging ? 'is-dragging' : ''} ${!useImageUpload && !liveSupport && !hasVoiceOrAudioAction ? 'no-media-upload' : ''} ${useImageUpload && hasVoiceOrAudioAction ? 'has-image-audio-upload' : ''}`}
											>
												<label
													id={chatInputLabelId}
													htmlFor={chatInputId}
													className="docsbot-screen-reader-only"
												>
													{labels.inputPlaceholder}
												</label>
												<textarea
													id={chatInputId}
													className={`docsbot-chat-input ${!useImageUpload && !liveSupport && !hasVoiceOrAudioAction ? 'no-media-upload' : ''} ${useImageUpload && hasVoiceOrAudioAction ? 'has-image-audio-upload' : ''}`}
													placeholder={
														labels.inputPlaceholder
													}
													value={chatInput}
													onFocus={(e) => {
														const textarea =
															e.target;
														const form =
															textarea.parentNode
																.parentNode;
														const container =
															form.parentNode;

														container.classList.add(
															'focused'
														);
													}}
													onBlur={(e) => {
														helpdeskRealtimeStopRef.current?.typing(false);
														const textarea =
															e.target;
														const form =
															textarea.parentNode
																.parentNode;
														const container =
															form.parentNode;

														container.classList.remove(
															'focused'
														); // remove focused class
													}}
													onChange={(e) => {
														if (liveChat) helpdeskRealtimeStopRef.current?.typing(Boolean(e.target.value.trim()));
														setChatInput(
															e.target.value
														);

														e.target.style.height =
															'auto';

														// get the computed style of the textarea
														const computed =
															window.getComputedStyle(
																e.target
															);
														const padding =
															parseInt(
																computed.paddingTop
															) +
															parseInt(
																computed.paddingBottom
															);

														if (
															e.target
																.scrollHeight >
															54
														) {
															e.target.style.height =
																e.target
																	.scrollHeight -
																padding +
																'px';
														}
													}}
													onKeyDown={(e) => {
														//this detects if the user is typing in a IME session (ie Kanji autocomplete) to avoid premature submission
														if (
															e.isComposing ||
															e.keyCode === 229
														) {
															return;
														}
														if (
															e.key === 'Enter' &&
															!e.shiftKey
														) {
															handleSubmit(e);
															e.target.style.height =
																'auto';
														}
													}}
													onPaste={(e) => {
														if (!useImageUpload)
															return;

														const clipboardItems =
															e.clipboardData
																.items;
														const imageItems =
															Array.from(
																clipboardItems
															).filter((item) =>
																item.type.startsWith(
																	'image/'
																)
															);

														if (
															imageItems.length >
															0
														) {
															e.preventDefault();

															// Process only one image if multiple are pasted
															// For simplicity, we're just handling the first image
															const item =
																imageItems[0];

															// Convert clipboard item to a file
															const blob =
																item.getAsFile();
															if (blob) {
																// Check if we'd exceed the limit
																if (
																	selectedImages.length >=
																	2
																) {
																	console.warn(
																		'DOCSBOT: Maximum 2 images allowed'
																	);
																	return;
																}

																// Process the pasted image file
																processImageFiles(
																	[blob]
																);
															}
														}
													}}
													ref={inputRef}
													disabled={
														isLeadFormVisible ||
														isRecordingAudio
													}
													aria-labelledby={
														chatInputLabelId
													}
													maxLength={
														inputLimit
															? Math.min(
																	inputLimit,
																	2000
																)
															: 500
													}
													rows={1}
												/>
												{selectedImages.length > 0 && (
													<div className="docsbot-image-preview-container">
														{selectedImages.map(
															(image, index) => (
																<div
																	key={index}
																	className="docsbot-image-preview"
																>
																	<img
																		src={
																			image.url
																		}
																		alt={`Selected ${index + 1}`}
																		className="docsbot-image-preview-img"
																	/>
																	<button
																		type="button"
																		onClick={() =>
																			removeImage(
																				index
																			)
																		}
																		className="docsbot-image-remove-btn"
																		aria-label="Remove image"
																	>
																		<FontAwesomeIcon
																			icon={
																				faTimes
																			}
																		/>
																	</button>
																</div>
															)
														)}
													</div>
												)}
											</div>

											{liveSupport && <HelpdeskUploadButton uploads={uploads} upload={uploadHelpdeskAttachment} labels={labels} disabled={isFetching} />}
											{/* Image upload button - only show when useImageUpload is true */}
											{useImageUpload && (
												<button
													type="button"
													onClick={triggerFileInput}
													className="docsbot-image-upload-btn"
													disabled={
														selectedImages.length >=
															2 ||
														isFetching ||
														isPiiRedactionLoading ||
														isRecordingAudio ||
														isLeadFormVisible
													}
													aria-label="Upload image"
												>
													<FontAwesomeIcon
														icon={faImage}
													/>
												</button>
											)}

											{showAudioRecordButton && (
												<button
													type="button"
													onClick={
														handleAudioButtonClick
													}
													className="docsbot-audio-record-btn"
													disabled={
														isFetching ||
														isPiiRedactionLoading ||
														isLeadFormVisible
													}
													aria-label={
														labels.audioRecord
													}
												>
													<FontAwesomeIcon
														icon={faMicrophone}
													/>
												</button>
											)}

											{isFetching ? (
												<button
													type="button"
													className="docsbot-chat-btn-send docsbot-chat-btn-stop"
													onClick={stopResponse}
													aria-label={
														labels.stopResponse
													}
													title={labels.stopResponse}
												>
													<span
														className="docsbot-stop-response-icon"
														aria-hidden="true"
													>
														<span className="docsbot-stop-response-ring" />
														<span className="docsbot-stop-response-square" />
													</span>
												</button>
											) : showVoiceCallOrbButton ? (
												<button
													type="button"
													onClick={startVoiceCall}
													className="docsbot-chat-btn-send docsbot-chat-btn-voice-orb"
													disabled={
														isFetching ||
														isPiiRedactionLoading ||
														isLeadFormVisible
													}
													aria-label={
														labels.voiceCallStart
													}
													onMouseEnter={() =>
														setIsVoiceOrbHovered(
															true
														)
													}
													onMouseLeave={() =>
														setIsVoiceOrbHovered(
															false
														)
													}
													onFocus={() =>
														setIsVoiceOrbHovered(
															true
														)
													}
													onBlur={() =>
														setIsVoiceOrbHovered(
															false
														)
													}
												>
													<span
														className="docsbot-chat-btn-voice-orb-disc"
														aria-hidden="true"
													/>
													<VoiceOrb
														status={
															VOICE_CALL_STATUS.AGENT_SPEAKING
														}
														color={
															isVoiceOrbHovered
																? color ||
																	'#1292ee'
																: '#a6b3bf'
														}
														size={22}
														compact
														speed={
															isVoiceOrbHovered
																? 1.35
																: 0.5
														}
													/>
												</button>
											) : (
												<button
													type="submit"
													className="docsbot-chat-btn-send"
													{...([
														'#ffffff',
														'#FFFFFF',
														'rgb(255, 255, 255)'
													].includes(color) && {
														style: {
															fill: 'inherit'
														}
													})}
													disabled={
														isComposerSubmitDisabled
													}
													aria-label={labels.submit}
												>
													<FontAwesomeIcon
														icon={faPaperPlane}
														className="docsbot-chat-btn-send-icon"
														aria-hidden="true"
													/>
												</button>
											)}
										</form>
									</div>

									{(branding || parsedFooterText?.trim()) && (
										<div className="docsbot-chat-credits">
											{parsedFooterText?.trim() &&
												(keepFooterVisible ||
													Object.keys(state.messages)
														.length <= 1) && (
													<Suspense fallback={null}>
														<LazyStreamdown
															className={clsx(
																'docsbot-chat-credits--policy',
																'docsbot-streamdown'
															)}
															allowedDomains={
																allowedDomains
															}
															linkSafetyEnabled={
																linkSafetyEnabled
															}
															mode="static"
														>
															{parsedFooterText}
														</LazyStreamdown>
													</Suspense>
												)}

											{branding && (
												<a
													href="https://docsbot.ai?utm_source=chatbot&utm_medium=chatbot&utm_campaign=chatbot"
													target="_blank"
													rel="noopener"
													aria-label={
														labels.poweredBy +
														' DocsBot'
													}
												>
													<span aria-hidden="true">
														{labels.poweredBy}
													</span>
													<DocsBotLogo
														aria-hidden="true"
														className="docsbot-logo"
													/>
												</a>
											)}
										</div>
									)}
								</div>
							</div>
						</>
					)}
				</div>
			</section>
		</div>
	);
};
