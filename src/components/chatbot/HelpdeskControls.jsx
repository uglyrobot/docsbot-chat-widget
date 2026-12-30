import { useEffect, useRef, useState } from 'react';
import { SupportAvatar, SupportTeam } from './SupportAvatar';
import { safeHelpdeskFilename } from '../../utils/helpdeskSession.mjs';

const fileTypes = ['image/png', 'image/jpeg', 'image/webp', 'text/plain', 'application/pdf'];
const formats = 'PDF, TXT, PNG, JPEG, WebP';

export function useHelpdeskFiles(live) {
	const [files, setFiles] = useState([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const pending = useRef(null);
	const clear = () => {
		pending.current?.abort();
		pending.current = null;
		setBusy(false);
		setFiles([]);
		setError('');
	};
	useEffect(() => {
		if (!live) clear();
		return () => pending.current?.abort();
	}, [live]);
	const choose = async (picked, upload) => {
		if (!live || !picked.length || pending.current) return;
		if (files.length + picked.length > 5 || picked.some(file =>
			!fileTypes.includes(file.type) || !file.size || file.size > 3 * 1024 * 1024 || file.name.length > 180)) {
			setError('limit');
			return;
		}
		const controller = new AbortController();
		pending.current = controller;
		setBusy(true);
		setError('');
		try {
			for (const file of picked) {
				const saved = await upload(file, controller.signal);
				if (controller.signal.aborted) return;
				if (!saved?.id || !/^[a-z0-9_-]{1,128}$/i.test(saved.id) ||
					typeof saved.name !== 'string' || saved.size !== file.size || saved.mime !== file.type) throw new Error();
				const { id, name, size, mime } = saved;
				setFiles(current => [...current, { id, name, size, mime }]);
			}
		} catch (failure) {
			if (!controller.signal.aborted) setError([413, 415, 422].includes(failure.status) ? 'limit' : 'network');
		} finally {
			if (pending.current === controller) {
				pending.current = null;
				setBusy(false);
			}
		}
	};
	const remove = id => {
		setFiles(current => current.filter(file => file.id !== id));
		setError('');
	};
	return { files: live ? files : [], busy, error, choose, remove, clear };
}

export function HelpdeskUploadButton({ uploads, upload, labels, disabled }) {
	const picker = useRef(null);
	return (
		<>
			<input hidden type="file" multiple ref={picker} accept={fileTypes.join(',')}
				onChange={event => {
					const selected = Array.from(event.currentTarget.files || []);
					event.currentTarget.value = '';
					uploads.choose(selected, upload);
				}} />
			<button type="button" className="docsbot-image-upload-btn docsbot-helpdesk-attach"
				aria-label={labels.helpdeskAttach} title={`${labels.helpdeskFilesHint} · ${formats}`}
				disabled={disabled || uploads.files.length >= 5 || uploads.busy}
				onClick={() => picker.current?.click()}>
				<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
					strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
					<path d="m20 11-8.8 8.8a6 6 0 0 1-8.5-8.5l9.5-9.5a4 4 0 0 1 5.7 5.7L8.4 17a2 2 0 0 1-2.8-2.8l8-8" />
				</svg>
			</button>
		</>
	);
}

const Choice = ({ icon, title, hint }) => <>
	<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
	<span className="docsbot-helpdesk-choice"><strong>{title}</strong><small>{hint}</small></span>
</>;

// Who is helping, what is happening and the ways out, in place of the bot's title.
export function HelpdeskControls({ typing, ticket, person, team, replied, labels, disabled, onAction }) {
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const [delayed, setDelayed] = useState(false);
	// Keep ownership unchanged. Surface the existing choices once, including on reload.
	useEffect(() => {
		setDelayed(false);
		if (ticket.mode !== 'live' || replied || ticket.movedToEmail) return;
		const elapsed = Math.max(0, Date.now() - Date.parse(ticket.createdAt)) || 0;
		const timer = setTimeout(() => {
			setDelayed(true);
			const disclosure = actions.current?.closest('details');
			if (disclosure) disclosure.open = true;
		}, Math.max(0, 120000 - elapsed));
		return () => clearTimeout(timer);
	}, [ticket.conversationId, ticket.createdAt, ticket.mode, ticket.movedToEmail, replied]);
	const confirm = useRef(null);
	const actions = useRef(null);
	const leave = () => {
		setConfirming(false);
		setError(false);
		actions.current?.focus();
	};
	useEffect(() => {
		if (confirming && !busy) confirm.current?.focus();
	}, [confirming, busy]);
	useEffect(() => {
		// The menu floats over the chat, so a tap anywhere else puts it away.
		const dismiss = event => {
			const details = actions.current?.closest('details');
			if (details?.open && !event.composedPath().includes(details)) details.open = false;
		};
		document.addEventListener('pointerdown', dismiss);
		return () => document.removeEventListener('pointerdown', dismiss);
	}, []);
	const closeDisclosure = event => {
		const details = actions.current?.closest('details');
		if (event.key !== 'Escape' || !details?.open) return;
		event.preventDefault();
		event.stopPropagation();
		details.open = false;
		if (busy) actions.current?.focus();
		else leave();
	};
	const offline = ticket.mode === 'ticket';
	const locked = disabled || busy;
	const name = person?.authorName;
	const returning = ticket.emailReplies ? labels.helpdeskReturnEmail : labels.helpdeskReturn;
	const status = typing ? labels.helpdeskTyping.replace('{name}', typing.name || labels.helpdeskTeam)
		: offline ? returning : !replied ? labels.waitingForAgent : name ? labels.helpdeskTeam : '';
	const submit = async event => {
		event.preventDefault();
		if (locked) return;
		setBusy(true);
		setError(false);
		try {
			await onAction('resume', {});
		} catch {
			setError(true);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="docsbot-helpdesk-tools">
			<details>
				<summary ref={actions} onKeyDown={closeDisclosure}>
					{person ? <SupportAvatar name={name} photo={person.authorPhoto} /> : <SupportTeam people={team} />}
					<span className="docsbot-helpdesk-channel">
						<strong dir="auto">{name || labels.helpdeskTeam}</strong>
						<small role="status">{status}{delayed && !replied && !typing && <span>{returning}</span>}</small>
					</span>
					<svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><circle cx="4.5" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="15.5" cy="10" r="1.6"/></svg>
				</summary>
				{!confirming ? <div className="docsbot-helpdesk-choices">
					<button type="button" disabled={locked} onKeyDown={closeDisclosure} onClick={() => setConfirming(true)}><Choice icon="M9 6 4 11l5 5M4.5 11H15a5 5 0 0 1 0 10h-2" title={labels.helpdeskResume} hint={labels.helpdeskResumeHint} /></button>
				</div> : (
					<form onSubmit={submit} className="docsbot-helpdesk-choices">
						<span><strong>{labels.helpdeskResume}</strong><br />{labels.helpdeskResumeHint}</span>
						{error && <span role="alert">{labels.helpdeskError}</span>}
						<button onKeyDown={closeDisclosure} ref={confirm} type="submit" disabled={locked}>{labels.continue}</button>
						<button type="button" disabled={busy} onKeyDown={closeDisclosure} onClick={leave}>{labels.cancel}</button>
					</form>
				)}
			</details>
		</div>
	);
}

export function HelpdeskFiles({ uploads, labels, disabled }) {
	if (!uploads.busy && !uploads.error && !uploads.files.length) return null;
	return (
		<div className="docsbot-helpdesk-uploads">
			{uploads.busy && <progress aria-label={labels.helpdeskAttach} />}
			{uploads.error && <div role="alert" className="docsbot-helpdesk-inline-error">
				{uploads.error === 'limit' ? `${labels.helpdeskFilesHint} · ${formats}` : labels.helpdeskError}
			</div>}
			{uploads.files.length > 0 && <div className="docsbot-helpdesk-pending">
				{uploads.files.map(file => (
					<button key={file.id} type="button" disabled={disabled || uploads.busy} onClick={() => uploads.remove(file.id)}
						aria-label={`${labels.cancel} · ${safeHelpdeskFilename(file.name)}`}>
						<span dir="auto">{safeHelpdeskFilename(file.name)}</span>
						<span aria-hidden="true">×</span>
					</button>
				))}
			</div>}
		</div>
	);
}
