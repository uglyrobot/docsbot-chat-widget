const WEB_SOURCE_TYPES = new Set(["url", "urls", "sitemap"]);
const MEDIA_SOURCE_TYPES = new Set(["media", "youtube"]);
const AUDIO_EXTENSIONS = new Set(["aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav"]);
const VIDEO_EXTENSIONS = new Set(["m4v", "mov", "mp4", "ogv", "webm"]);

function normalizeSourceType(type) {
  return typeof type === "string" ? type.trim().toLowerCase().replace(/-/g, "_") : "";
}

// Only HTTPS citations can become subresources. Never embed arbitrary HTML.
function secureUrl(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    // Inline loading is for named public hosts. Keep local and literal addresses as links.
    if (!url.hostname.includes(".") || /(?:^|\.)(?:localhost|local|internal)\.?$/i.test(url.hostname)
      || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) || url.hostname.startsWith("[")) return null;
    return url;
  } catch {
    return null;
  }
}

function parseTimestampValue(value) {
  const limit = 86400 * 7;
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 && value <= limit ? value : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  let seconds;
  if (/^\d+(?:\.\d+)?s?$/i.test(raw)) {
    seconds = Number(raw.replace(/s$/i, ""));
  } else if (/^\d+(?::[0-5]?\d){1,2}(?:\.\d+)?$/.test(raw)) {
    seconds = raw.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  } else {
    const clock = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i);
    if (!clock || !clock.slice(1).some(Boolean)) return null;
    seconds = Number(clock[1] || 0) * 3600 + Number(clock[2] || 0) * 60 + Number(clock[3] || 0);
  }
  return Number.isFinite(seconds) && seconds <= limit ? seconds : null;
}

function getStart(source, url) {
  const fragment = new URLSearchParams(url.hash.slice(1)).get("t")?.split(",")[0];
  for (const value of [
    fragment,
    ...["t", "start", "time_continue", "wtime", "time"].map((key) => url.searchParams.get(key)),
    ...["start", "startTime", "start_time", "timestamp", "time", "seconds"].map((key) => source[key]),
  ]) {
    const parsed = parseTimestampValue(value);
    if (parsed !== null) return parsed;
  }
  return 0;
}

function frame(provider, src, start, portrait = false) {
  return { kind: provider, embedded: true, src: src.toString(), start, portrait };
}

function getEmbed(url, start) {
  const {hostname: host, pathname: path} = url;
  const second = Math.floor(start);
  if (["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtube-nocookie.com"].includes(host)) {
    const shorts = path.startsWith("/shorts/");
    const entry = host === "youtu.be" ? path.match(/^\/([\w-]{11})\/?$/)?.[1] :
      path === "/watch" ? url.searchParams.get("v") :
      path.match(/^\/(?:embed|shorts|live)\/([\w-]{11})\/?$/)?.[1];
    if (!entry || !/^[A-Za-z0-9_-]{11}$/.test(entry)) return null;
    const dest = new URL(`https://www.youtube-nocookie.com/embed/${entry}`);
    dest.searchParams.set("start", String(second));
    dest.searchParams.set("rel", "0");
    return frame("youtube", dest, start, shorts);
  }
  if (["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(host)) {
    const match = (host === "player.vimeo.com"
      ? /^\/video\/(\d{1,15})\/?$/
      : /^\/(\d{1,15})(?:\/([a-z0-9]{6,32}))?\/?$/i).exec(path);
    if (!match) return null;
    const dest = new URL(`https://player.vimeo.com/video/${match[1]}`);
    const hash = match[2] ?? url.searchParams.get("h");
    if (hash && /^[a-z0-9]{6,32}$/i.test(hash)) dest.searchParams.set("h", hash);
    dest.searchParams.set("dnt", "1");
    if (second) dest.hash = `t=${second}s`;
    return frame("vimeo", dest, start);
  }
  if (host === "www.loom.com" || host === "loom.com") {
    const id = path.match(/^\/(?:share|embed)\/([a-f0-9]{32})\/?$/i)?.[1];
    if (!id) return null;
    const dest = new URL(`https://www.loom.com/embed/${id}`);
    if (second) dest.searchParams.set("t", `${second}s`);
    return frame("loom", dest, start);
  }
  if (/^[a-z0-9-]+\.(?:wistia\.(?:com|net)|wi\.st)$/i.test(host)) {
    if (["fast.wistia.net", "fast.wistia.com", "embed.wistia.com", "embed-ssl.wistia.com"].includes(host)) return null;
    // /s/ links use a different identifier from the player media ID.
    const id = path.match(/^\/(?:medias|m)\/([a-z0-9]{10})\/?$/i)?.[1];
    if (!id) return null;
    const dest = new URL(`https://fast.wistia.net/embed/iframe/${id}`);
    if (second) dest.searchParams.set("time", String(second));
    return frame("wistia", dest, start);
  }
  return null;
}

export function getSourceInlineMedia(source) {
  const type = normalizeSourceType(source?.type);
  if (!MEDIA_SOURCE_TYPES.has(type) && !WEB_SOURCE_TYPES.has(type)) return null;
  const url = secureUrl(source?.url);
  if (!url) return null;
  const start = getStart(source, url);
  const embed = getEmbed(url, start);
  if (embed) return embed;
  // Crawled pages and untimestamped, extensionless HTML fall back to links.
  if (type !== "media") return null;
  const ext = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  const mime = normalizeSourceType(source.mediaType || source.mimeType || source.contentType);
  const kind = mime.startsWith("audio/") || mime === "audio" ? "audio" :
    mime.startsWith("video/") || mime === "video" ? "video" :
    AUDIO_EXTENSIONS.has(ext) ? "audio" : VIDEO_EXTENSIONS.has(ext) ? "video" : null;
  if (!kind || /^(?:html?|php|aspx?)$/i.test(ext || "")) return null;
  // Preserve the original signed path and query rather than reserializing it.
  return { kind, start, src: source.url.trim().split("#")[0] };
}
