import { useEffect, useState } from 'react';
import { useConfig } from '../configContext/ConfigContext';
import { getApiBaseUrl } from '../../utils/apiBaseUrl.mjs';
import { helpdeskFetch, isLiveHelpdesk } from '../../utils/helpdeskSession.mjs';
import { startHelpdeskRealtime } from '../../utils/helpdeskRealtime.mjs';
import { countUnread, supportToWatch } from '../../utils/helpdeskUnread.mjs';

// The chat disconnects when it closes. Keep listening for a support reply while
// a request is open, so the launcher can say that one has arrived.
export function useSupportUnread(isOpen) {
	const { isAgent, teamId, botId, storageScope, signature, localDev, localApiBase } = useConfig();
	const [unread, setUnread] = useState(0);
	useEffect(() => {
		setUnread(0);
		if (isOpen || !isAgent) return;
		const watched = supportToWatch(localStorage, { teamId, historyKey: storageScope ? `${botId}-${storageScope}` : botId });
		if (!watched) return;
		const { session, at } = watched;
		const url = `${getApiBaseUrl(localDev, localApiBase)}/teams/${teamId}/bots/${botId}/conversations/${encodeURIComponent(session.conversationId)}/helpdesk`;
		const headers = {
			'Content-Type': 'application/json', accept: 'application/json', 'X-Helpdesk-Token': session.token,
			...(signature && { Authorization: `Bearer ${signature}` })
		};
		let done = false;
		const finish = () => { done = true; stop(); };
		const stop = startHelpdeskRealtime({
			isCurrent: () => !done,
			refresh: async ({ signal }) => {
				const response = await helpdeskFetch(url, { headers: { ...headers, 'Cache-Control': 'no-store' }, cache: 'no-store', signal });
				if ([401, 403, 404].includes(response.status)) finish();
				if (!response.ok) throw new Error('Support unavailable');
				const { ticket, messages } = await response.json();
				if (signal.aborted) return;
				setUnread(countUnread(messages, at));
				// Nothing more will arrive once the request is closed or moved to email.
				if (!isLiveHelpdesk(ticket)) finish();
			},
			getGrant: async ({ signal }) => {
				const response = await helpdeskFetch(`${url}/realtime`, { method: 'POST', headers, cache: 'no-store', signal });
				if (!response.ok) throw new Error('Realtime unavailable');
				return response.json();
			}
		});
		return finish;
	}, [isOpen, isAgent, teamId, botId, storageScope, signature, localDev, localApiBase]);
	return unread;
}
