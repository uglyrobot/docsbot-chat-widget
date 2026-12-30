import React, { useState } from 'react';

// A support person beside the bot: their own photo, else an initial, else a team icon.
// A removed photo, or a site that blocks our images, falls back to the initial.
// The dot shows team availability where known.
// The same person keeps the same soft colour everywhere.
const tint = name => [...(name || '')].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 9973, 7) % 6;

export const SupportAvatar = ({ status, name, photo }) => {
	const [failed, setFailed] = useState(null);
	return (
		<span className="docsbot-helpdesk-avatar" data-tint={name ? tint(name) : undefined} aria-hidden="true">
			{photo && failed !== photo ? (
				<img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setFailed(photo)} />
			) : name ? Array.from(name.trim())[0]?.toUpperCase() : (
				<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
					<circle cx="9" cy="8" r="3.5" />
					<path d="M2.5 19.5c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18.2 14.6c1.9.8 3 2.5 3.3 4.9" />
				</svg>
			)}
			{status && <i data-status={status} />}
		</span>
	);
};

// Overlapping faces stand for the team, until one person takes the conversation.
export const SupportTeam = ({ people, status }) => people?.length ? (
	<span className="docsbot-helpdesk-stack" aria-hidden="true">
		{people.map((person, index) => <SupportAvatar key={index} {...person} status={index === people.length - 1 ? status : undefined} />)}
	</span>
) : <SupportAvatar status={status} />;
