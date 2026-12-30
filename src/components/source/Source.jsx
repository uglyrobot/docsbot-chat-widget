import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faLink, faFile, faArrowUpRightFromSquare, faPlay, faChevronUp } from "@fortawesome/free-solid-svg-icons";
import { useEffect, useId, useMemo, useState } from "react";
import { useConfig } from "../configContext/ConfigContext";
import { getSourceInlineMedia } from "../../utils/sourceMedia.mjs";

function stripLeadingWww(hostname) {
  if (!hostname) return "";
  return hostname.replace(/^www\./i, "");
}

function parseUrlHostname(urlString) {
  if (!urlString || typeof urlString !== "string") return "";
  try {
    const host = new URL(urlString).hostname || "";
    return stripLeadingWww(host);
  } catch {
    return "";
  }
}

function googleFaviconUrl(urlString) {
  const hostname = parseUrlHostname(urlString);
  if (!hostname) return null;
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=32`;
}

/** Source types that represent web pages / crawled URLs — use site favicon instead of generic link/file icon. */
const WEB_SOURCE_TYPES_FOR_FAVICON = new Set([
  "url",
  "sitemap",
  "urls",
]);

function isWebSourceTypeForFavicon(type) {
  if (type == null || type === "") return false;
  const key = String(type).trim().toLowerCase().replace(/-/g, "_");
  return WEB_SOURCE_TYPES_FOR_FAVICON.has(key);
}

function isHttpUrlString(urlString) {
  if (!urlString || typeof urlString !== "string") return false;
  try {
    const u = new URL(urlString);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function sourceDisplayBase(source) {
  const t = source.title != null ? String(source.title).trim() : "";
  if (t) return t;
  if (source.url) {
    const host = parseUrlHostname(source.url);
    return host || source.url;
  }
  return "";
}

export const Source = ({ source }) => {
  const { noURLSourceTypes, hideSources, inlineMediaSourcePlayer, labels } = useConfig();
  const [isPlayerOpen, setIsPlayerOpen] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);
  const playerId = useId();
  const ALWAYS_HIDE_SOURCE_TYPES = [
    'helpscout',
    'freshdesk',
    'zendesk-tickets',
    'intercom-tickets',
    'jira-issues',
    'qa'
  ];

  const sourceHidden = hideSources === true ||
    (Array.isArray(hideSources) && hideSources.includes(source.type));
  
  // Check if source type matches hideSourceTypes or is in ALWAYS_HIDE_SOURCE_TYPES
  const shouldHideUrl = (noURLSourceTypes &&
    (Array.isArray(noURLSourceTypes)
      ? noURLSourceTypes.includes(source.type)
      : noURLSourceTypes === source.type)) ||
    ALWAYS_HIDE_SOURCE_TYPES.includes(source.type);

  const icon = source.url && !shouldHideUrl ? faLink : faFile;
  const page = source.page ? ` - Page ${source.page}` : "";
  const trimmedTitle =
    source.title != null ? String(source.title).trim() : "";
  const displayText = `${sourceDisplayBase(source)}${page}`;
  const tooltipText =
    !trimmedTitle && source.url && parseUrlHostname(source.url)
      ? `${source.url}${page}`
      : displayText;
  const useSiteFavicon =
    source.url &&
    isWebSourceTypeForFavicon(source.type) &&
    isHttpUrlString(source.url);
  const faviconSrc =
    useSiteFavicon && !faviconFailed ? googleFaviconUrl(source.url) : null;
  const inlineMedia = useMemo(
    () => inlineMediaSourcePlayer === true && !shouldHideUrl && !sourceHidden
      ? getSourceInlineMedia(source) : null,
    [inlineMediaSourcePlayer, shouldHideUrl, sourceHidden, source]
  );
  const canOpenInlineMedia =
    inlineMedia != null && source.url && !shouldHideUrl;

  useEffect(() => {
    setFaviconFailed(false);
  }, [source.url, source.type]);

  useEffect(() => {
    setIsPlayerOpen(false);
  }, [inlineMedia?.src, inlineMedia?.start]);

  if (sourceHidden) return null;

  const seekToCitation = ({ currentTarget: media }) => {
    if (!(inlineMedia?.start > 0)) return;
    // Avoid seeking to the very end of a shorter or replaced recording.
    const time = Number.isFinite(media.duration)
      ? Math.min(inlineMedia.start, Math.max(0, media.duration - 0.25))
      : inlineMedia.start;
    try { media.currentTime = time; } catch { /* The browser can still play from the start. */ }
  };

  // Always reserve the same leading slot so labels align across favicon,
  // document/link, and play icons (and when Google favicon is unavailable).
  const typeOrPlayIcon = canOpenInlineMedia ? (
    <span className="docsbot-source-leading-icon docsbot-source-play-icon" aria-hidden>
      <FontAwesomeIcon icon={isPlayerOpen ? faChevronUp : faPlay} />
    </span>
  ) : (
    <span className="docsbot-source-leading-icon docsbot-source-type-icon" aria-hidden>
      <FontAwesomeIcon icon={icon} />
    </span>
  );
  const leadingIcon =
    faviconSrc != null && !canOpenInlineMedia ? (
      <img
        className="docsbot-source-leading-icon docsbot-source-favicon"
        src={faviconSrc}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        onError={() => setFaviconFailed(true)}
      />
    ) : (
      typeOrPlayIcon
    );

  return (
    <li
      className={[
        !(source.url && !shouldHideUrl) ? 'docsbot-sources-unlinked' : '',
        canOpenInlineMedia ? 'docsbot-source-has-media' : '',
        isPlayerOpen ? 'is-media-open' : '',
      ].filter(Boolean).join(' ') || undefined}
    >
		{source.url && !shouldHideUrl
		? (
      <div className="docsbot-source-link-row">
        {canOpenInlineMedia ? (
          <button
            type="button"
            className="docsbot-source-inline-button"
            title={tooltipText}
            aria-expanded={isPlayerOpen}
            aria-controls={playerId}
            onClick={() => setIsPlayerOpen((open) => !open)}
          >
            <span className="docsbot-source-link-main">
              {leadingIcon}
              <span className="docsbot-source-label">{displayText}</span>
            </span>
          </button>
        ) : (
          <a
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            title={tooltipText}
          >
            <span className="docsbot-source-link-main">
              {leadingIcon}
              <span className="docsbot-source-label">{displayText}</span>
            </span>
            <span className="docsbot-source-external-icon" aria-hidden>
              <FontAwesomeIcon icon={faArrowUpRightFromSquare} />
            </span>
          </a>
        )}

        {canOpenInlineMedia && (
          <a
            className="docsbot-source-external-button"
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            title={labels?.openSource || tooltipText}
          >
            <span className="docsbot-screen-reader-only">
              {labels?.openSource || 'Open source'}
            </span>
            <FontAwesomeIcon icon={faArrowUpRightFromSquare} aria-hidden />
          </a>
        )}
      </div>
		)
		: (
			<>
				{leadingIcon}
				<span className="docsbot-source-label" title={tooltipText}>
					{displayText}
				</span>
			</>
		)}
      {canOpenInlineMedia && (
        <div id={playerId} hidden={!isPlayerOpen} className="docsbot-source-media-player">
          {isPlayerOpen && (inlineMedia.embedded ? (
            <iframe
              key={inlineMedia.src}
              className={inlineMedia.portrait ? "docsbot-source-media-portrait" : undefined}
              src={inlineMedia.src}
              title={displayText}
              allow="encrypted-media; fullscreen; picture-in-picture"
              referrerPolicy="strict-origin-when-cross-origin"
              allowFullScreen
            />
          ) : inlineMedia.kind === "audio" ? (
            // The cited source stays available as a fallback; no caption URL is provided by the API.
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <audio key={inlineMedia.src} aria-label={displayText} src={inlineMedia.src} controls preload="metadata" onLoadedMetadata={seekToCitation} />
          ) : (
            // The cited source stays available as a fallback; no caption URL is provided by the API.
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video key={inlineMedia.src} aria-label={displayText} src={inlineMedia.src} controls preload="metadata" playsInline onLoadedMetadata={seekToCitation} />
          ))}
        </div>
      )}
    </li>
  );
};
