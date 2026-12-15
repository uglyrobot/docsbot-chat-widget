import React, { Children, isValidElement, lazy, useId, useMemo, useState } from 'react';
import { getSourceInlineMedia } from '../../utils/sourceMedia.mjs';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlay, faChevronUp } from '@fortawesome/free-solid-svg-icons';
import { remarkHideOpenUiCode } from '../../utils/openuiMarkdown.mjs';
import { useConfig } from '../configContext/ConfigContext';

/** Hosts always treated as safe when link safety is on (apex + subdomains via isAllowedHost). */
const LINK_SAFETY_ALWAYS_ALLOWED_HOSTS = ['stripe.com'];
const EMPTY_DOMAINS = [];

const getHostname = (value) => {
	if (!value) return null;
	const trimmed = value.trim().toLowerCase();
	if (!trimmed) return null;
	if (trimmed.includes('://')) {
		try {
			return new URL(trimmed).hostname;
		} catch (error) {
			return null;
		}
	}
	const hostname = trimmed.split('/')[0];
	return hostname || null;
};

const isAllowedHost = (hostname, allowedHosts) =>
	allowedHosts.some(
		(allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`)
	);

const isSafeLink = (url, allowedHosts) => {
	if (!url) return false;
	if (url.startsWith('#')) return true;

	let resolvedUrl;
	try {
		resolvedUrl = new URL(url, window.location.origin);
	} catch (error) {
		return false;
	}

	if (resolvedUrl.protocol !== 'http:' && resolvedUrl.protocol !== 'https:') {
		return true;
	}

	return isAllowedHost(resolvedUrl.hostname, allowedHosts);
};

function AnswerVideo({ media, title }) {
	const [open, setOpen] = useState(false);
	const playerId = useId();
	return (
		<div className="docsbot-answer-video">
			<button type="button" className="docsbot-answer-video-button" aria-expanded={open}
				aria-controls={playerId} aria-label={title} onClick={() => setOpen(value => !value)}>
				<FontAwesomeIcon icon={open ? faChevronUp : faPlay} aria-hidden="true" />
			</button>
			<div id={playerId} hidden={!open}>
				{open && <iframe
					className={media.portrait ? 'docsbot-answer-video-portrait' : undefined}
					src={media.src}
					title={title}
					allow="encrypted-media; fullscreen; picture-in-picture"
					referrerPolicy="strict-origin-when-cross-origin"
					allowFullScreen
				/>}
			</div>
		</div>
	);
}

function answerVideoParagraph(node, children, checkLink) {
	// Require a paragraph containing just one ordinary Markdown link. Keep the built-in
	// anchor, including its link safety checks, intact as a fallback.
	if (node?.children?.length !== 1 || node.children[0].tagName !== 'a') return null;
	const [link] = Children.toArray(children);
	const href = link?.props?.href;
	if (!isValidElement(link) || typeof href !== 'string' || !checkLink(href)) return null;
	const media = getSourceInlineMedia({ type: 'url', url: href });
	if (!media?.embedded) return null;
	const title = node.children[0].children?.map(child => child.value || '').join('').trim() || new URL(href).hostname;
	return <AnswerVideo key={media.src} media={media} title={title} />;
}

export const LazyStreamdown = lazy(async () => {
	const [
		streamdownModule,
		remarkExternalLinksModule,
		hardenModule,
		codeModule,
		mermaidModule,
		mathModule,
		cjkModule
	] = await Promise.all([
		import('streamdown'),
		import('remark-external-links'),
		import('rehype-harden'),
		import('@streamdown/code'),
		import('@streamdown/mermaid'),
		import('@streamdown/math'),
		import('@streamdown/cjk')
	]);

	const { Streamdown, defaultRemarkPlugins, defaultRehypePlugins } = streamdownModule;
	const remarkExternalLinks =
		remarkExternalLinksModule.default || remarkExternalLinksModule;
	const { harden } = hardenModule;
	const code = codeModule.code || codeModule.default;
	const createMermaidPlugin = mermaidModule.createMermaidPlugin;
	const math = mathModule.math || mathModule.default;
	const cjk = cjkModule.cjk || cjkModule.default;

	const externalLinksPlugin = [
		remarkExternalLinks,
		{
			target: '_blank',
			rel: ['noopener', 'noreferrer']
		}
	];

	// Merge default remark plugins with our custom plugin
	const remarkPlugins = [
		...Object.values(defaultRemarkPlugins),
		externalLinksPlugin
	];

	// Merge default rehype plugins with our custom plugin
	const rehypePlugins = [
		...Object.values(defaultRehypePlugins),
		[
			harden,
			{
				allowedLinkPrefixes: ['*'], // Allow all link prefixes (domains), but protocols are still restricted
				allowedProtocols: [
					'http',
					'https',
					'mailto',
				],
				allowDataImages: false,
			},
		],
	];

	const StreamdownWithPlugins = ({
		children,
		allowedDomains = EMPTY_DOMAINS,
		linkSafetyEnabled = false,
		allowAnswerVideo = false,
		...props
	}) => {
		const { effectiveTheme, labels, inlineMediaSourcePlayer } = useConfig();
		const guardedRemarkPlugins = useMemo(
			() => [...remarkPlugins, [remarkHideOpenUiCode, { label: labels.uiUnavailable }]],
			[labels.uiUnavailable]
		);
		const mermaid = useMemo(
			() =>
				createMermaidPlugin({
					config: {
						theme: effectiveTheme === 'dark' ? 'dark' : 'default'
					}
				}),
			[effectiveTheme]
		);
		const currentHost = window.location.hostname.toLowerCase();
		const normalizedAllowedHosts = useMemo(() => [
			currentHost,
			...LINK_SAFETY_ALWAYS_ALLOWED_HOSTS,
			...allowedDomains
				.map(getHostname)
				.filter((domain) => Boolean(domain))
		], [currentHost, allowedDomains]);

		const linkSafety = {
			enabled: linkSafetyEnabled,
			onLinkCheck: (url) =>
				linkSafetyEnabled
					? isSafeLink(url, normalizedAllowedHosts)
					: false
		};

		// Never replace Streamdown's anchors. Only add an opt-in player beside a safe link.
		const videoComponents = useMemo(() => allowAnswerVideo && inlineMediaSourcePlayer === true ? {
			p: ({ node, children: paragraph, ...pProps }) => (
				<>
					<p {...pProps}>{paragraph}</p>
					{answerVideoParagraph(node, paragraph, url => !linkSafetyEnabled || isSafeLink(url, normalizedAllowedHosts))}
				</>
			)
		} : undefined, [allowAnswerVideo, inlineMediaSourcePlayer, linkSafetyEnabled, normalizedAllowedHosts]);

		return (
			<Streamdown
				{...props}
				linkSafety={linkSafety}
				components={videoComponents}
				plugins={{
					code,
					mermaid,
					math,
					cjk
				}}
				remarkPlugins={guardedRemarkPlugins}
				rehypePlugins={rehypePlugins}
			>
				{children}
			</Streamdown>
		);
	};

	return { default: StreamdownWithPlugins };
});
