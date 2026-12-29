// A support person beside the bot. The dot shows team availability where known.
export const SupportAvatar = ({ status, name }) => (
	<span className="docsbot-helpdesk-avatar" aria-hidden="true">
		{name ? Array.from(name.trim())[0]?.toUpperCase() : (
			<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
				<circle cx="9" cy="8" r="3.5" />
				<path d="M2.5 19.5c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18.2 14.6c1.9.8 3 2.5 3.3 4.9" />
			</svg>
		)}
		{status && <i data-status={status} />}
	</span>
);
