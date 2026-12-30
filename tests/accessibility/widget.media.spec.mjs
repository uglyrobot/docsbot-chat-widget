import { test, expect } from "@playwright/test";

const fixtureOrigin = new URL(process.env.WIDGET_TEST_URL || "http://127.0.0.1:3128").origin;
const sources = [
  { type: "youtube", title: "Short tutorial", url: "https://www.youtube.com/shorts/dQw4w9WgXcQ?t=24s" },
  { type: "media", title: "Audio recording", url: "https://example.invalid/citation.wav#t=1" },
  { type: "media", title: "Video recording", url: "https://example.invalid/citation.webm#t=1" },
  { type: "url", title: "Provider tutorial", url: "https://vimeo.com/123456789#t=30s" },
  { type: "media", title: "Original document", url: "https://example.invalid/original.html" },
];

function silentWav() {
  const rate = 8000;
  const samples = rate * 3;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

async function mount(page, options = {}, config = {}, answer = "Training sources.") {
  const requests = [];
  const sse = `event: stream\ndata: Training sources.\n\nevent: done\ndata: ${JSON.stringify({ answer, sources, id:"fixture", history:[] })}\n\n`;
  const html = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
    <div id="docsbot-widget-embed" style="height:700px"></div><script src="/chat.js"></script><script>
    DocsBotAI.mount({id:"fixture/media",options:${JSON.stringify({
      localDev:true, localApiBase:"http://127.0.0.1:9000", isAgent:true, piiRedaction:false, ...options
    })}});
    </script></html>`;
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/__media-fixture") return route.fulfill({contentType:"text/html",body:html});
    if (url.pathname.endsWith("/widget/fixture/media")) {
      return route.fulfill({contentType:"application/json",body:JSON.stringify({
        name:"Media fixture", language:"en", allowedDomains:[], questions:[], inlineMediaSourcePlayer:true, ...config,
      })});
    }
    if (url.pathname.endsWith("/chat-agent")) {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ contentType: "text/event-stream", body:sse });
    }
    if (url.hostname === "www.youtube-nocookie.com") return route.fulfill({contentType:"text/html",body:"<p>Local provider fixture</p>"});
    if (url.hostname === "example.invalid" && url.pathname === "/citation.wav") {
      const wav = silentWav();
      const range = route.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
      const start = Number(range?.[1] || 0);
      const end = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
      return route.fulfill({
        status: range ? 206 : 200, contentType:"audio/wav",
        headers: {"accept-ranges":"bytes", ...(range && {"content-range":`bytes ${start}-${end}/${wav.length}`})},
        body:wav.subarray(start,end+1),
      });
    }
    // Production webpack chunks are addressed to the CDN. Serve this build locally.
    if (url.origin === "https://widget.docsbot.ai" && /^\/[\w.-]+\.(?:js|css)$/.test(url.pathname)) {
      return route.fulfill({response: await page.request.get(fixtureOrigin + url.pathname)});
    }
    if (url.origin === fixtureOrigin) return route.continue();
    return route.abort();
  });
  await page.goto("/__media-fixture");
  const root = page.locator("#docsbot-widget-embed");
  const input = root.locator("textarea");
  await input.fill("Show me the training clips");
  await input.press("Enter");
  await expect(root.getByText("Training sources.")).toBeVisible();
  expect(requests.map(r => r.inline_media_source_player)).toEqual([(config.inlineMediaSourcePlayer ?? true) && (options.inlineMediaSourcePlayer ?? true)]);
  return root;
}

test("plays native media and opens timestamped portrait video without eager loading", async ({page}) => {
  await page.setViewportSize({width:390,height:850});
  const root = await mount(page);
  await expect(root.locator(".docsbot-source-media-player iframe, .docsbot-source-media-player audio, .docsbot-source-media-player video")).toHaveCount(0);
  const shorts = root.getByRole("button",{name:"Short tutorial"});
  await shorts.focus();
  await shorts.press("Enter");
  const frame = root.locator('iframe[title="Short tutorial"]');
  await expect(frame).toHaveAttribute("src","https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=24&rel=0");
  await expect(frame).toHaveAttribute("allowfullscreen","");
  expect(await frame.evaluate(el => getComputedStyle(el).aspectRatio)).toBe("9 / 16");
  await expect(root.getByRole("link",{name:"Open source"}).first()).toHaveAttribute("href",sources[0].url);
  await shorts.click();
  await expect(frame).toHaveCount(0);
  await root.getByRole("button",{name:"Audio recording"}).click();
  const audio = root.locator("audio");
  await expect(audio).toHaveAttribute("controls","");
  await expect.poll(() => audio.evaluate(el => el.currentTime)).toBe(1);
  await audio.evaluate(el => el.play());
  await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(1);
  await root.getByRole("button",{name:"Audio recording"}).click();
  await expect(audio).toHaveCount(0);
  await root.getByRole("button",{name:"Video recording"}).click();
  await expect(root.locator("video")).toHaveAttribute("playsinline","");
  await expect(root.getByRole("link",{name:"Original document"})).toBeVisible();
});

test("remote setting can be disabled locally and hidden citations stay unlinked", async ({page}) => {
  const root = await mount(page,{inlineMediaSourcePlayer:false,noURLSourceTypes:["media"],hideSources:["youtube"]});
  await expect(root.getByRole("link",{name:"Provider tutorial"})).toBeVisible();
  await expect(root.getByText("Audio recording")).toBeVisible();
  await expect(root.getByRole("link",{name:"Audio recording"})).toHaveCount(0);
  await expect(root.getByRole("button",{name:"Audio recording"})).toHaveCount(0);
  await expect(root.getByText("Short tutorial")).toHaveCount(0);
  await expect(root.locator(".docsbot-source-media-player")).toHaveCount(0);
});

const answerUrl = "https://www.youtube.com/watch?v=X-g9bBalNh8&t=10";
const answerWithVideo = `Training sources.\n\n[Watch the walkthrough](${answerUrl})\n\n[Other link](https://example.invalid/other)`;

test("a video linked in the answer plays only after the visitor opens it", async ({page}) => {
  const root = await mount(page, {}, {}, answerWithVideo);
  const link = root.getByRole("link", { name: "Watch the walkthrough" });
  await expect(link).toHaveAttribute("href", answerUrl);
  await expect(root.getByRole("link", {name:"Other link"})).toBeVisible();
  await expect(root.locator(".docsbot-answer-video iframe")).toHaveCount(0);
  const play = root.getByRole("button", { name: "Watch the walkthrough" });
  await play.press("Enter");
  await expect(root.locator(".docsbot-answer-video iframe")).toHaveAttribute(
    "src", "https://www.youtube-nocookie.com/embed/X-g9bBalNh8?start=10&rel=0"
  );
  await expect(link).toBeVisible();
  await play.press("Enter");
  await expect(root.locator(".docsbot-answer-video iframe")).toHaveCount(0);
});

test("remote opt-out sends false and preserves the answer link without a player", async ({page}) => {
  const root = await mount(page, {inlineMediaSourcePlayer:true}, {inlineMediaSourcePlayer:false}, answerWithVideo);
  await expect(root.getByRole("link", {name:"Watch the walkthrough"})).toHaveAttribute("href", answerUrl);
  await expect(root.locator(".docsbot-answer-video")).toHaveCount(0);
});

test("link protection keeps unapproved video links as ordinary checked links", async ({page}) => {
  const root = await mount(page, {}, {linkSafetyEnabled:true}, answerWithVideo);
  await expect(root.getByRole("button", {name:"Watch the walkthrough"})).toBeVisible();
  await expect(root.locator(".docsbot-answer-video")).toHaveCount(0);
});

test("video providers keep the viewer URL and only open the matching player", async ({ page }) => {
  const videos = [
    ["Vimeo", "https://vimeo.com/123456/xdeab789#t=2m", "https://player.vimeo.com/video/123456?h=xdeab789&dnt=1#t=120s"],
    ["Loom", "https://www.loom.com/share/1234567890abcdef1234567890abcdef?t=80s", "https://www.loom.com/embed/1234567890abcdef1234567890abcdef?t=80s"],
    ["Wistia", "https://acme.wistia.com/medias/123456789a?wtime=10", "https://fast.wistia.net/embed/iframe/123456789a?time=10"],
    ["Unknown account", "https://fast.wistia.net/embed/iframe/123456789a"],
    ["Unsupported", "https://example.invalid/video.html"],
  ];
  const answer = ["Training sources.", ...videos.map(([name, href]) => `[${name}](${href})`)].join("\n\n");
  const root = await mount(page, {}, {}, answer);
  const frame = root.locator(".docsbot-answer-video iframe");
  for (const [name, href, embed] of videos) {
    await expect(root.getByRole("link", { name, exact:true })).toHaveAttribute("href", href);
    const button = root.getByRole("button", { name, exact:true });
    await expect(frame).toHaveCount(0);
    if (!embed) {
      await expect(button).toHaveCount(0);
      continue;
    }
    await button.click();
    await expect(frame).toHaveAttribute("src", embed);
    await button.click();
    await expect(frame).toHaveCount(0);
  }
});
