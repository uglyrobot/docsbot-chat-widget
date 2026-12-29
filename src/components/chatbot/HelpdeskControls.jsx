import { useEffect, useRef, useState } from 'react';
import { SupportAvatar } from './SupportAvatar';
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

export function HelpdeskControls({ typing, ticket, replied, uploads, labels, Icon, disabled, onAction, onReset }) {
	const [step, setStep] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const [invite, setInvite] = useState(null);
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
	const firstField = useRef(null);
	const actions = useRef(null);
	const leaveStep = () => {
		setStep('');
		setError(false);
		actions.current?.focus();
	};
	useEffect(() => {
		if (step && !busy) firstField.current?.focus();
	}, [step, busy, invite]);
	useEffect(() => {
		if (!invite) return;
		const delay = Math.max(0, Date.parse(invite.expiresAt) - Date.now());
		const timer = setTimeout(() => {
			setInvite(null);
			if (step === 'continue') setError('expired');
		}, delay);
		return () => clearTimeout(timer);
	}, [invite, step]);
	if (ticket?.movedToEmail) return (
		<div className="docsbot-helpdesk-notice" role="status">
			<Icon kind="success" />
			<div className="docsbot-helpdesk-notice-content">
				<span>{labels.helpdeskMoved}</span>
				<button type="button" className="docsbot-helpdesk-reset" onClick={onReset}>{labels.resetChat}</button>
			</div>
		</div>
	);
	const pending = step === 'continue' && Boolean(invite);
	const canCancel = pending && typeof invite?.cancelId === 'string' && /^[a-f0-9]{64}$/.test(invite.cancelId);
	const cancelInvitation = async () => {
		if (!canCancel) {
			setInvite(null);
			return leaveStep();
		}
		setBusy(true);
		setError(false);
		try {
			const result = await onAction('continue/cancel', { cancelId: invite.cancelId });
			if (result?.cancelled !== true) throw new Error();
			setInvite(null);
			leaveStep();
		} catch {
			// Never imply a copied address has stopped working on a network error.
			setError('cancel');
		} finally {
			setBusy(false);
		}
	};
	const closeDisclosure = event => {
		const details = actions.current?.closest('details');
		if (event.key !== 'Escape' || !details?.open) return;
		event.preventDefault();
		event.stopPropagation();
		details.open = false;
		// Collapsing keeps a live invitation available for explicit cancellation.
		if (busy || canCancel) actions.current?.focus();
		else leaveStep();
	};
	const offline = ticket.mode === 'ticket';
	const locked = disabled || busy || uploads.busy;
	const submit = async event => {
		event.preventDefault();
		if (locked || pending) return;
		const contactEmail = new FormData(event.currentTarget).get('email');
		setBusy(true);
		setError(false);
		try {
			const result = await onAction(step, contactEmail ? { contactEmail } : {});
			if (step === 'continue') {
				if (!/^continue\+[a-f0-9]{32}@[a-z0-9.-]+$/.test(result?.address) || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error();
				// Keep the sender with the temporary invitation in memory in this tab.
				setInvite({ ...result, from: contactEmail });
			}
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
					{typing ? <span className="docsbot-helpdesk-notice-icon docsbot-helpdesk-typing">
						<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor">
							{[4, 9, 14].map(x => <circle key={x} cx={x} cy="9" r="1.6" />)}
						</svg></span> : replied ? <SupportAvatar /> :
						<span className="docsbot-helpdesk-notice-icon"><Icon kind={offline ? 'success' : 'waiting'} /></span>}
					<span className="docsbot-helpdesk-channel" role="status">
						<span>{typing ? labels.helpdeskTyping.replace('{name}', typing.name || labels.helpdeskTeam) : replied ? labels.helpdeskTeam : offline ? labels.ticketSubmitted : labels.waitingForAgent}</span>
						{(offline || (delayed && !replied)) && <small>{labels.helpdeskReturn}</small>}
					</span>
					<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m4 7 5 5 5-5"/></svg>
				</summary>
				{!step ? <div className="docsbot-helpdesk-choices">
					{ticket.canMoveToEmail && <button type="button" disabled={locked} onKeyDown={closeDisclosure} onClick={() => setStep('continue')}>{labels.helpdeskEmail}</button>}
					<button type="button" disabled={locked} onKeyDown={closeDisclosure} onClick={() => setStep('resume')}>{labels.helpdeskResume}</button>
				</div> : (
					<form onSubmit={submit} className="docsbot-helpdesk-choices">
						{step === 'continue' ? <>
							{!invite && <label>{labels.helpdeskEmailAddress}
								<input ref={firstField} onKeyDown={closeDisclosure} disabled={locked} name="email" type="email" autoComplete="email" required maxLength={254} />
							</label>}
							{!invite ? <span>{labels.helpdeskVerify}</span> : <>
								<span>{labels.helpdeskEmailAddress} <strong><bdi dir="ltr">{invite.from}</bdi></strong></span>
								<strong>{labels.helpdeskInviteTo}</strong>
								<a ref={error ? null : firstField} onKeyDown={closeDisclosure} href={`mailto:${invite.address}`} dir="ltr">{invite.address}</a>
								<span>{labels.helpdeskInviteExpires} <time dateTime={invite.expiresAt}>{new Date(invite.expiresAt).toLocaleTimeString()}</time></span>
							</>}
						</> : <span>{labels.helpdeskResume}</span>}
						{error && <span role="alert">{error === 'expired' || (error === 'cancel' && !pending)
							? labels.helpdeskInviteExpired : error === 'cancel' ? labels.helpdeskInviteCancelError : labels.helpdeskError}</span>}
						{!pending && <button onKeyDown={closeDisclosure} ref={step === 'resume' ? firstField : null} type="submit" disabled={locked}>{labels.continue}</button>}
						<button type="button" ref={pending && error ? firstField : null} disabled={busy} onKeyDown={closeDisclosure} onClick={pending ? cancelInvitation : leaveStep}>{pending && !canCancel ? labels.close : labels.cancel}</button>
						{canCancel && <button type="button" disabled={busy} onKeyDown={closeDisclosure} onClick={leaveStep}>{labels.close}</button>}
					</form>
				)}
			</details>
			{uploads.busy && <progress aria-label={labels.helpdeskAttach} />}
			{uploads.error && <div role="alert" className="docsbot-helpdesk-inline-error">
				{uploads.error === 'limit' ? `${labels.helpdeskFilesHint} · ${formats}` : labels.helpdeskError}
			</div>}
			{uploads.files.length > 0 && <div className="docsbot-helpdesk-pending">
				{uploads.files.map(file => (
					<button key={file.id} type="button" disabled={locked} onClick={() => uploads.remove(file.id)}
						aria-label={`${labels.cancel} · ${safeHelpdeskFilename(file.name)}`}>
						<span dir="auto">{safeHelpdeskFilename(file.name)}</span>
						<span aria-hidden="true">×</span>
					</button>
				))}
			</div>}
		</div>
	);
}
