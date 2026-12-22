# DocsBot AI Chat Widget

Embeddable chat widget to integrate with DocsBot.ai

Full documentation can be found at https://docsbot.ai/docs/embeddable-chat-widget

For SharePoint Online, see the [DocsBot SharePoint setup guide](https://docsbot.ai/documentation/doc/add-a-private-docsbot-to-sharepoint-online) or [download the web part from DocsBot](https://docsbot.ai/api/sharepoint/package/1.1.0.0). Its source and packaging now live [in the site repository](https://github.com/uglyrobot/docsbot-site/tree/main/tools/sharepoint).

### Reasoning Effort

When using the widget in agent mode with a signed request, you can control the reasoning depth of responses by supplying a `reasoningEffort` option. Valid values are `minimal`, `low`, `medium`, and `high`. The parameter is only sent to the API when `signature` is set.

### Inline Media Source Player

**Embed Video and Audio** is on by default for new and existing bots. Turn it off under **Widget Appearance → Content** to show links only. Supported citations and standalone provider video links in answers load players only when opened. Mount and runtime options can turn playback off for that widget, but cannot override a disabled dashboard setting. YouTube (including vertical Shorts), Vimeo, Loom, and Wistia use their own players; downloadable MP4/WebM and supported audio use browser-native controls. Playback starts at a cited timestamp when available. The original citation or answer link stays available as a fallback. Unsupported links remain links, and hidden sources never load media. Provider permissions and the host site’s Content Security Policy still apply.

### Live voice calls

When browser voice is enabled for a bot, the widget creates a browser WebRTC connection by posting its SDP offer to the DocsBot endpoint `/teams/{team_id}/bots/{bot_id}/voice`. OpenAI credentials are never sent to the browser. The existing `useAudioUpload` recorded-message control remains separate from live voice.

The live-call request sends the same flattened public `identify` fields chat-agent uses (plus `referrer` when missing) via the `X-DocsBot-Metadata` header — not a nested `metadata` object. Trusted `priv_*` values still come only from the signed JWT `signature`, never from client identify.

If the widget is placed inside an iframe, the embedding page must delegate microphone access:

```html
<iframe src="https://example.com/chat" allow="microphone"></iframe>
```

The embedding page's `Permissions-Policy` response header must also allow the framed origin when a restrictive policy is used, for example `Permissions-Policy: microphone=(self "https://example.com")`. Without both permissions, browsers may block the microphone without showing a permission prompt; the widget reports that distinction to the caller.

Set `options.useVoiceAgent` to `true` or `false` to override the bot’s server `useVoiceAgent` flag for the live-call control. When omitted, the widget uses the bot config. Voice uses the same API base as chat: the local API when `options.localDev` is true and `https://api.docsbot.ai` in production.

After the widget is mounted, call **`DocsBotAI.startVoiceCall()`** from a user gesture (for example a site button) to enter live voice mode. On the floating launcher it opens the panel if needed; in `#docsbot-widget-embed` it starts voice in the always-visible chat. It returns a Promise that resolves `true` when voice UI starts, or `false` if the widget is not mounted or voice is unavailable.

```js
document.getElementById('talk-btn').addEventListener('click', () => {
  DocsBotAI.startVoiceCall();
});
```

Public DOM events fire on `document` when live voice UI starts and ends:

```js
document.addEventListener('docsbot_voice_call_start', (event) => {
  console.log('voice started', event.detail.conversationId);
});
document.addEventListener('docsbot_voice_call_end', (event) => {
  console.log('voice ended', event.detail.conversationId);
});
```

| Event | When | `detail` |
|-------|------|----------|
| `docsbot_voice_call_start` | Voice WebRTC data channel opens (connecting UI settles) | `{ conversationId: string \| null }` |
| `docsbot_voice_call_end` | Caller leaves voice (End call, Back, remote close, etc.) | `{ conversationId: string \| null }` |
| `docsbot_tool_call` | Tool requested in text chat **or** live voice (same shape) | `{ name: string, data: object \| string \| null }` |
| `docsbot_lead_capture` | Lead form submission is accepted by the lead capture API | `{ conversationId: string \| null, fields: object, metadata: object }` |

Listen on `document` to trigger analytics after a lead has been saved. `fields`
contains the values submitted through the lead form. `metadata` contains the
complete public metadata sent to the lead API, including merged `identify`
values and the submitted fields.

```js
document.addEventListener('docsbot_lead_capture', (event) => {
  console.log('Captured lead fields:', event.detail.fields);
  console.log('Captured lead metadata:', event.detail.metadata);

  fbq('trackCustom', 'DocsBotLeadCaptured', {
    conversation_id: event.detail.conversationId,
  });
});
```

Lead fields may contain personal information. Do not send names, email
addresses, phone numbers, or other prohibited customer data to Meta Pixel.

Finalized caller and agent transcripts are appended to the same canonical
conversation history as text-chat turns. Voice-mode `customButtonCallback` and
`supportCallback` calls therefore receive the complete mixed text-and-voice
history in their existing `history` argument; the callback signatures and
`event.preventDefault()` behavior are unchanged.

### `signature`: legacy HMAC or JWT (Stripe tools, private bots)

Pass **`signature`** in `DocsBotAI.mount` / `init`. It may be either the **legacy expiring HMAC** string or an **HS256 JWT** signed with your bot’s **signature key** (Widget embed page). The widget sends `Authorization: Bearer <signature>` on chat-agent and related API calls.

For **Stripe Actions**, put `priv_stripe_customer_id` only inside the JWT payload (`metadata.priv_stripe_customer_id`). Do **not** put it in client-side `identify` or public `metadata`.

Generate a test token locally:

```bash
DOCSBOT_SIGNATURE_KEY="…" node scripts/docsbot-sign-metadata-jwt.mjs
```

Optional env vars: `DOCSBOT_TEAM_ID`, `DOCSBOT_BOT_ID`, `STRIPE_CUSTOMER_ID`, `DOCSBOT_JWT_TTL_SEC`.

### Custom CTA buttons (agent mode)

When using the **agent** chat API, you can opt in to `custom_button` terminal events from the model:

- Set **`options.useCustomButtons`** to `true`. The widget then sends `custom_buttons: true` on the agent `POST` body so the backend may return a `custom_button` SSE event (markdown body plus one CTA).
- Optionally pass a top-level **`customButtonCallback`** — `(event, key, button, history, metadata) => void | Promise<void>` — to observe or override the default behavior. **`key`** is the server `functionKey` for this CTA (use it to branch on which button was clicked). **`button`** is `{ functionKey, url, buttonText, message, answer }`. Call **`event.preventDefault()`** on the synthetic `event` to cancel opening the CTA URL in a new tab. The **`metadata`** object merges `identify` with `conversationId`, `conversationUrl` (when in agent mode), `answerType: 'custom_button'`, `functionKey`, `url`, `buttonText`, and `message`. If the callback throws, the widget logs a warning and still performs default navigation when not cancelled.

This mirrors the pattern of **`supportCallback`** (separate callback, host-controlled navigation), but without ticket or escalation API calls. Example:

```js
DocsBotAI.init({
  id: 'teamId/botId',
  customButtonCallback: async (event, key, button, history, metadata) => {
    if (key === 'book_demo') {
      // Let the default behavior run: open button.url in a new tab
      return;
    }
    if (key === 'handle_in_app') {
      event.preventDefault(); // skip default new-tab navigation for this key only
      // e.g. route in your SPA using button.url or metadata
      return;
    }
    // Optional: guard for unknown keys
    // console.warn('Unhandled custom button key:', key);
  },
  options: {
    isAgent: true,
    useCustomButtons: true,
  },
});
```

### Color theme

The widget defaults to light mode. Set `options.theme` to `'dark'` or `'auto'`
to override it:

```js
DocsBotAI.init({
  id: 'teamId/botId',
  options: {
    theme: 'light', // 'light' (default), 'dark', or 'auto'
    color: '#1292EE',
  },
});
```

`auto` follows the browser or OS color scheme and updates live when
`prefers-color-scheme` changes. The configured brand
color remains the fill for the header, launcher, and primary actions. Dark-mode
user messages use a quieter brand-tinted fill, while the widget derives
contrast-safe text, focus, link, and icon colors from the brand.

## Locales

Non-English strings live under **`src/locales/`** (one module per language). English defaults are in **`src/constants/defaultLabels.mjs`**. At runtime the widget merges defaults with the lazy-loaded locale. To add a language, add **`src/locales/<code>.js`** and register it in **`src/utils/localeImports.js`**. Run **`pnpm run test:labels`** to verify every locale has required keys and differs from English where expected. English matches in **`src/utils/localeLabelAllowlist.mjs`** should stay limited to rare cases where a specific term is genuinely identical in that language, not as a fallback for unfinished translations.

## Development

- `pnpm install` to install dependencies.
- `pnpm run start` to spin up a local server with hot reloading that can be accessed at http://localhost:3005/. The html for this page is found in `public/index.html`, and is used to test the embeddable chat widget on a local server. The embed code is using a test bot from the DocsBot.ai staff account.

## Production Deployment

A Github action is configured that on pushes to main builds the `build/chat.js` file, uploades it to BunnyCDN storage, and purges the CDN zone that is used by the embeddable chat widget.

## CDN

The embeddable chat widget is hosted on our CDN at https://widget.docsbot.ai/chat.js. The CDN caches this file for 1 day, and instructs browsers to cache it for 1hr as well. This means that if you update the embeddable chat widget, it may take up to 1hr for the changes to be reflected on customer sites after we automatically purge the CDN cache.

## Third-Party Notices

Third-party attribution and redistributed asset notices are maintained in
[`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md). A plain-text copy is also
published with the widget CDN build as `THIRD_PARTY_NOTICES.txt`.

## Update options without remounting

After `DocsBotAI.init()` or `DocsBotAI.mount()` resolves, call `DocsBotAI.updateOptions(patch)` from your application's route-change handler:

```js
DocsBotAI.updateOptions({
  questions: ['How does pricing work?', 'Can I change plans later?'],
  suggestedQuestions: 2,
  labels: { suggestions: 'Questions about pricing' },
});
```

This returns `true` when the patch is accepted (React applies it on the next render), or `false` if the widget is not ready or has been unmounted. Invalid values or unsupported keys throw `TypeError`; the entire patch is rejected. It does not fetch configuration, remount the widget, clear history, discard typed input, or open/close the panel. Call it explicitly from your router; the widget does not watch navigation automatically.

Supported runtime keys:

- `questions`, `suggestedQuestions`, `labels`
- `botName`, `description`, `color`, `theme`, `icon`, `botIcon`, `logo`, `customCSS`
- `alignment`, `headerAlignment`, `hideHeader`, `showButtonLabel`
- `horizontalMargin`, `verticalMargin`, `keepFooterVisible`, `showAgentActivity`

Omitted keys stay unchanged. `labels` merges per key and accepts string values (including empty strings). Question arrays replace the previous pool, accepting strings or `{ label, question }` objects. Suggestions are randomly selected without duplicate prompts, up to `suggestedQuestions` (default 3), during both initialization and runtime updates. Changing only the count selects from the retained full pool; unrelated updates do not reshuffle suggestions. Use `questions: []` or `suggestedQuestions: 0` to hide them. Counts must be nonnegative integers; margins must be finite nonnegative numbers. Theme accepts `auto`, `light`, or `dark`; alignment accepts `left` or `right`; header alignment accepts `left` or `center`. `logo: null` removes the logo.

Suggestions retain their existing visibility rule: they appear before the conversation gets underway. Updating `labels.firstMessage` affects the next chat reset or fresh chat, not messages already displayed. Runtime changes last for this mounted instance; pass page-specific initial options again after a full page load. Agent mode, locale, authentication, domain restrictions, and capability settings remain initialization-only.

Verification: `pnpm run test:options` runs merge/validation tests. With `pnpm run dev:web` already running, `pnpm run test:options:browser` checks both widget surfaces without triggering a production build. Set `WIDGET_TEST_URL` to use another development-server URL.

### Generated UI actions and host-authored interfaces

OpenUI remains optional. Enabling generation preloads its renderer when the widget opens;
when generation is disabled, adding/restoring an actual UI message loads it on demand.

A submitted form keeps a visible user turn with the action label. Expand that turn to
read the submitted field/value pairs. The existing API receives the label, form name,
values and action parameters as plain text; raw JSON is not printed in the transcript.
This is a submission snapshot, not an indication that a business operation succeeded.
The bot or your application must confirm the result. Form drafts are not persisted by
this action API. No Firestore schema or API request fields are added.

Host JavaScript can render an interface without asking the model:

```js
await DocsBotAI.addUIMessage({
  message: 'Choose an item.',
  response: `root = Stack([Card([TextContent("Demo item"), choose])])
choose = Button("Choose this item", @ToAssistant("Choose demo item", "item-42"))`,
});
```

This returns a Promise (false for invalid input/unmounted widget), opens a floating
widget if necessary, and uses the same official component allowlist and styles.
It is display-only and makes no API call. It does not add that interface to server
conversation history, so include the necessary item context in the action. Existing
`addBotMessage(text)` and `addUserMessage(text, send)` work as before.

Every supported generated action (buttons, forms, follow-ups, clickable cards/list
items) dispatches a cancelable `docsbot_ui_action` event on `document`. It includes
`type`, `humanFriendlyMessage`, `formName`, `formState`, `params`, `teamId`, `botId`,
`messageId`, `response` (the UI program), and `message` (the model-facing text).

```js
document.addEventListener('docsbot_ui_action', async event => {
  const { params, formState, messageId } = event.detail;
  if (params?.context !== 'item-42') return; // Default: send a user turn to the bot.
  event.preventDefault(); // Take ownership synchronously, before awaiting anything.
  console.log('Selected item', { formState, messageId });
  await DocsBotAI.addBotMessage('Your application handled this selection.');
});
```

Without cancellation the widget adds the user turn and requests the next bot reply.
Cancellation skips both. This hook handles explicitly clicked actions, not every
keystroke or local tab/accordion change. Invalid form submits and streaming controls
do not emit actions. The current contract supports `@ToAssistant` only: it does not
execute model-supplied JavaScript, navigate arbitrary URLs, or register UI tools.
Host code maps known contexts to its own application handlers.

References: [OpenUI custom chat actions](https://www.openui.com/docs/build-agents/custom-chat-ui),
[conversation history and form state](https://www.openui.com/docs/build-agents/conversation-history).
Offline regression captures can be regenerated with `pnpm run test:openui:browser`, then
`node scripts/openui-actions-gallery.mjs`; preview `/openui-gallery/actions/index.html`.

### One-time and repeatable action groups

The pinned DocsBot library adds **ActionGroup** around the official components:

```text
root = Stack([decision])
decision = ActionGroup("demo-choice", "once", [Card([CardHeader("Request a demo?"), choices])], {pending:"Sending…", submitted:"Submitted", retry:"Response interrupted — review and retry"})
choices = Buttons([Button("Yes", @ToAssistant("Request a demo")), Button("Maybe later", @ToAssistant("Skip the demo"), "secondary")])
```

- `once` retires the entire form/choice group after an acknowledged conversation turn.
- `repeatable` stays usable; a repeatable form prevents identical-value submission and
  re-enables its action buttons after values change. Unwrapped official actions remain repeatable.
- Supply all three status labels in the UI language. Use unique group names; groups cannot nest.
- Pending requests prevent duplicate clicks. A failed/interrupted response restores retry.
  The user should review the transcript before retrying an interrupted response: an external
  operation may have completed even if the response was interrupted.
- Submitted controls stay readable. Other groups, tabs, charts, images stay usable in a live chat.
- Widget submission state and form snapshots are saved in its existing local transcript.
  Reopening/reloading retains completed locks. This is browser-local interaction state,
  not a backend idempotency guarantee or a cross-device transaction record.
- Dashboard logs always override the lifecycle to read-only. Live dashboard chat keeps
  lifecycle state for its current conversation; server-side draft/lock persistence is not added.

Host actions may own asynchronous completion:

```js
document.addEventListener('docsbot_ui_action', event => {
  if (event.detail.actionGroup?.name !== 'my-group') return;
  event.preventDefault();
  // Call synchronously; resolve true only after your application accepts the action.
  event.detail.respondWith(handleKnownApplicationAction(event.detail));
});
```

Cancellation without `respondWith` leaves the group available. A resolved false or
rejection restores retry. `addUIMessage({response,message,readOnly:true})` can also
show a completely frozen host-authored snapshot. Business operations must use their
backend's own duplicate protection; no new mutation tools are introduced here.

Run the offline browser suite and then `node scripts/openui-lifecycle-gallery.mjs`
for eight full-conversation examples, four views, and before/pending/after/retry/history
captures at `/openui-gallery/lifecycle/index.html`.
