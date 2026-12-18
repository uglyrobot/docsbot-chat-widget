# DocsBot Employee Chat for SharePoint Online

This pilot connects one Entra tenant, one approved employee security group and one private bot. Use only material every group member may read. Chat does not enforce SharePoint file ACLs or establish that the caller visited a particular page. Users need no DocsBot dashboard seats. The token service runs on DocsBot infrastructure.

## Before installation

1. Have the DocsBot administrator select a dedicated private bot with a signature key. Review its sources, actions, retention and allowed domains for the employee audience. Keep it private. Do not add sources with narrower permissions. If widget domain restrictions are enabled, allow the exact SharePoint host.
2. In the pilot tenant register a single-tenant Entra API named **DocsBot Employee Chat**. Set the application ID URI to `api://<application-client-id>`, set `api.requestedAccessTokenVersion` to 2, and expose the delegated, admin-consent-only scope `Chat.Access`. No client secret, redirect flow on a customer server or Graph grants are needed.
3. On the **API registration**, configure access token group claims for **Groups assigned to the application** (`ApplicationGroup`), using group object IDs. In Enterprise applications assign only the approved employee security group to the API and require assignment. Check licensing for group assignment. Use direct members only. Check for external identities converted to members and restrict who can modify this group. Add the optional access token claim `acct` and, if desired, `email`. Inspect the presence of name and email locally during pilot testing without storing tokens. Only available signed name and email are prefilled as chat metadata. They may be retained with the chat and are never authorization inputs.
4. Give DocsBot operations the directory ID, API application ID, approved security group object ID, exact SharePoint origin and the **application ID** of the tenant's SharePoint Online Client Extensibility Web Application Principal used by AadHttpClient. Verify the latter against the approved client in Entra. Use lowercase GUIDs, not enterprise application object IDs for audience or client.
5. After separate release approval, DocsBot operations must make the signed inline widget available at https://widget.docsbot.ai/chat.js and the exchange at https://docsbot.ai/api/sharepoint/token. Set the server-only environment variable `SHAREPOINT_CHAT` to one JSON object with the following shape. The bot signing key stays in the mapped Firestore bot record. Do not record Authorization headers, JWTs or response bodies in telemetry.

```json
{
  "tenant": "<directory-guid>",
  "audience": "<api-application-guid>",
  "client": "<sharepoint-client-application-guid>",
  "group": "<employee-security-group-guid>",
  "team": "<docsbot-team-id>",
  "bot": "<docsbot-private-bot-id>",
  "origin": "https://example.sharepoint.com"
}
```

The GET response exposes only the public API application ID for resource discovery. POST accepts a delegated access token. Tenant, issuer, audience, client, scope, member status, user ID and group membership must match. Browser data and CORS grant no access. The widget receives a bot-specific JWT lasting up to one hour, capped by Entra expiry. Renewal remounts the chat shortly before expiry and may interrupt a draft or active stream. A failed exchange clears the chat and offers Retry. Group changes may take until Entra refresh to take effect. Existing DocsBot tokens remain usable until expiry plus API clock tolerance. Rotate the bot signing key for emergency invalidation.

Microsoft documents [assigned groups and direct membership](https://learn.microsoft.com/en-us/entra/identity/hybrid/connect/how-to-connect-fed-group-claims), [account status](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference) and [JWT group overage](https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference). Restricting emitted groups reduces the risk of crossing the 200-group JWT limit. Missing, malformed, nested-only or overage membership fails closed. No Graph lookup or group-claim URL is followed.

## Package and consent

1. From this directory use Node 22.14+ on the 22.x line, then run `npm ci` and `npm run build`. Upload `sharepoint/solution/docsbot.sppkg` to the SharePoint tenant app catalog. Review and enable the solution for the pilot site. Avoid tenant-wide availability during testing. Add the app from Site contents if needed.
2. In SharePoint admin center under **Advanced → API access**, verify the resource maps to the intended enterprise application, then approve only **DocsBot Employee Chat / Chat.Access** with an authorized admin account. See [Microsoft's AadHttpClient guide](https://learn.microsoft.com/en-us/sharepoint/dev/spfx/use-aadhttpclient). This delegated approval applies to the shared SPFx principal across the tenant. Other scripts running on the page are trusted. Review tenant CSP for the widget script, chunks, DocsBot API and connections before enabling it.
3. Edit a modern SharePoint page and add **DocsBot** once. Leave theme and welcome blank for bot defaults. The optional heading sits above the chat. Height defaults to 560 px. Welcome edits apply to new chats. A second instance displays a conflict until the first is removed and Retry is chosen. Widget history is scoped per employee in browser storage. Use separate browser profiles on shared devices.
4. Before rollout verify real admin consent, API v2 claims, CORS, CSP, desktop and mobile widths, page navigation, renewal, revoked membership after token refresh, guest denial, duplicate handling and end-to-end private answers with synthetic content. Remove the app, revoke the delegated permission and unset server configuration to roll back.

## Local checks

From the widget repo root install locked dependencies with pnpm, generate CSS using `pnpm exec gulp build`, then run `pnpm exec webpack --mode development` for a local fixture. With Chromium installed and the SPFx dependencies in place, run `cd sharepoint && node browser-test.mjs`. Set CHROME to a system Chromium path or FIXTURE to a different widget bundle directory if needed. The test loads real web part code with SPFx stubs and intercepts widget requests. It needs no tenant credentials.
