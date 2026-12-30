import assert from "node:assert/strict";
import test from "node:test";

import { getSourceInlineMedia } from "./sourceMedia.mjs";

test("builds a media player from signed media URLs with time fragments", () => {
  const media = getSourceInlineMedia({
    type: "media",
    title: "Demo video",
    url: "https://storage.googleapis.com/test/media.mp4?X-Goog-Signature=abc#t=10.6,47.98",
  });

  assert.equal(media.kind, "video");
  assert.equal(media.start, 10.6);
  assert.equal(
    media.src,
    "https://storage.googleapis.com/test/media.mp4?X-Goog-Signature=abc"
  );
});

test("infers audio media from file extension", () => {
  const media = getSourceInlineMedia({
    type: "media",
    title: "Podcast",
    url: "https://storage.googleapis.com/test/podcast.mp3#t=12.3",
  });

  assert.equal(media.kind, "audio");
  assert.equal(media.start, 12.3);
});

test("builds a timestamped YouTube embed URL", () => {
  const media = getSourceInlineMedia({
    type: "youtube",
    title: "Launch video",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=83s",
  });

  assert.equal(media.kind, "youtube");
  assert.equal(media.start, 83);
  assert.equal(
    media.src,
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=83&rel=0"
  );
});

test("parses colon timestamps from metadata fallbacks", () => {
  const media = getSourceInlineMedia({
    type: "media",
    url: "https://example.com/video.webm",
    start_time: "01:02:03.5",
  });

  assert.equal(media.start, 3723.5);
  assert.equal(media.kind, "video");
});

test("ignores unauthorized source types", () => {
  assert.equal(
    getSourceInlineMedia({
      type: "zendesk-tickets",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=83s",
    }),
    null
  );
});

test("ignores media sources that are original/HTML URLs without a playable file", () => {
  assert.equal(
    getSourceInlineMedia({
      type: "media",
      title: "Training recording",
      url: "https://example.com/recordings/training-session",
    }),
    null
  );
  assert.equal(
    getSourceInlineMedia({
      type: "media",
      title: "Training recording",
      url: "https://example.com/recordings/training-session.html",
    }),
    null
  );
});

test("allows media playback from explicit mime when the URL has no extension", () => {
  const media = getSourceInlineMedia({
    type: "media",
    url: "https://storage.googleapis.com/test/signed-object?X-Goog-Signature=abc#t=4",
    mimeType: "audio/mpeg",
  });

  assert.equal(media.kind, "audio");
  assert.equal(media.start, 4);
});


test("builds provider embeds from supported website citations", () => {
  const get = url => getSourceInlineMedia({ type: "url", url });
  const shorts = get("https://www.youtube.com/shorts/dQw4w9WgXcQ?t=1m23s");
  assert.equal(shorts.portrait, true);
  assert.equal(shorts.start, 83);
  assert.equal(get("https://youtu.be/dQw4w9WgXcQ").portrait, false);
  assert.equal(get("https://vimeo.com/123456789/abc12345#t=1m5s").src,
    "https://player.vimeo.com/video/123456789?h=abc12345&dnt=1#t=65s");
  assert.equal(get("https://www.loom.com/share/1234567890abcdef1234567890abcdef?t=10s").src,
    "https://www.loom.com/embed/1234567890abcdef1234567890abcdef?t=10s");
  assert.equal(get("https://acme.wistia.com/medias/123456789a?wtime=10.5").src,
    "https://fast.wistia.net/embed/iframe/123456789a?time=10");
  assert.equal(get("https://acme.wistia.com/m/123456789a?wtime=10").src,
    "https://fast.wistia.net/embed/iframe/123456789a?time=10");
  assert.equal(get("https://fast.wistia.net/embed/iframe/123456789a?time=10"), null);
  assert.equal(get("https://acme.wistia.com/s/8dvf1ohu9s0mhiq"), null);
});

test("does not open a player for an unsupported or non-HTTPS media source", () => {
  for (const url of [
    "https://localhost/test.mp4",
    "https://127.0.0.1/test.mp4",
    "https://[::1]/test.mp4",
    "https://video.local/test.mp4",
    "https://metadata.google.internal/test.mp4",
    "http://example.invalid/video.mp4",
    "https://example.invalid/video.avi",
    "https://example.invalid/video.html",
    "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.invalid/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
    "https://wrong@www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/playlist?list=test",
    "https://www.youtube.com/watch?v=invalid",
    "https://www.loom.com/share/1234567890abcdef1234567890abcdef/extra",
  ]) assert.equal(getSourceInlineMedia({type:"media",url}), null, url);
});

test("does not manufacture embeddable media from an ordinary source URL", () => {
  assert.equal(getSourceInlineMedia({type:"url",url:"https://example.invalid/video.mp4"}), null);
  assert.equal(getSourceInlineMedia({type:"media",url:"https://example.invalid/player.html", mimeType:"video/mp4"}), null);
});

test("ignores invalid timestamp values and never carries arbitrary iframe options", () => {
  const media = getSourceInlineMedia({type:"youtube", url:"https://youtu.be/dQw4w9WgXcQ?t=-1&autoplay=1&origin=https://example.invalid",timestamp:"2:03"});
  assert.equal(media.src, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=123&rel=0");
});
