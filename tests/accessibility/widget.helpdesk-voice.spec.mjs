import { expect, test } from '@playwright/test';
import { installWidgetMocks, mockWidgetConfig } from './helpers/widgetMocks.mjs';

const id = 'hd_08c14a6c-c6b8-45ca-b546-a5ba819bb182';

// A call without a microphone or provider. Tests send the events themselves.
async function installCall(page) {
  await page.addInitScript(() => {
    class Channel extends EventTarget {
      readyState = 'connecting';
      send() {}
      close() { this.readyState = 'closed'; this.dispatchEvent(new Event('close')); }
    }
    window.RTCPeerConnection = class extends EventTarget {
      iceGatheringState = 'complete'; connectionState = 'new'; localDescription = null; senders = [];
      addTrack(track) { this.senders.push({ track }); }
      createDataChannel() { return window.callChannel = new Channel(); }
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=offer' }; }
      async setLocalDescription(offer) { this.localDescription = offer; }
      async setRemoteDescription() {
        this.connectionState = 'connected';
        this.dispatchEvent(new Event('connectionstatechange'));
        window.callChannel.readyState = 'open';
        window.callChannel.dispatchEvent(new Event('open'));
      }
      getSenders() { return this.senders; }
      getReceivers() { return []; }
      close() { this.connectionState = 'closed'; }
    };
    const track = { enabled: true, stop() {} };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
    window.sendCallEvent = event => window.callChannel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  });
}

async function open(page, { mode = 'live', available = mode, failOnce = false, sessionFailsOnce = false, voice, identify, enabled = true } = {}) {
  const calls = { sessions: 0, voice: [], posts: [], reads: 0 };
  const state = { ticket: null, messages: [] };
  await installCall(page);
  await installWidgetMocks(page, {...mockWidgetConfig, isAgent:true, useVoiceAgent:true, useEscalation:true, supportLink:'#', leadCollect:false, helpdesk:{enabled, mode}});
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/sessions', route => {
    calls.sessions++;
    return sessionFailsOnce && calls.sessions === 1 ? route.fulfill({status:500}) : route.fulfill({json:{conversationId:id,token:'secret'}});
  });
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/availability', route => route.fulfill({json:{mode:available}}));
  await page.route('https://api.docsbot.ai/teams/**/voice', route => {
    calls.voice.push(route.request().headers());
    if (voice) return voice(route, state);
    return route.fulfill({status:200, contentType:'application/sdp', body:'v=0\r\no=answer', headers:{
      'Access-Control-Allow-Origin':'*', 'Access-Control-Expose-Headers':'X-DocsBot-Voice-Call-Id, X-DocsBot-Conversation-Id',
      'X-DocsBot-Voice-Call-Id':'call', 'X-DocsBot-Conversation-Id':route.request().headers()['x-docsbot-conversation-id'] || 'server-id'}});
  });
  await page.route('https://api.docsbot.ai/teams/**/conversations/**/helpdesk**', route => {
    if (route.request().url().endsWith('/realtime')) return route.fulfill({json:{enabled:false}});
    if (route.request().method() === 'POST') {
      calls.posts.push(route.request().postDataJSON());
      if (failOnce && calls.posts.length === 1) return route.fulfill({status:500,json:{}});
      state.ticket = {mode:available,status:'open',aiPaused:true,createdAt:new Date().toISOString()};
    } else calls.reads++;
    return route.fulfill({json:{ticket:state.ticket,messages:state.messages}});
  });
  await page.route('**/voice-desk', route => route.fulfill({contentType:'text/html; charset=utf-8',body:`<body><div id="docsbot-widget-embed" style="width:400px;height:650px"></div><script src="/chat.js"></script><script>window.ready=DocsBotAI.mount({id:'test/voice',options:${JSON.stringify({isAgent:true, ...(identify && {identify})})}})</script></body>`}));
  await page.goto('/voice-desk'); await page.evaluate(() => window.ready);
  const root = page.locator('#docsbot-widget-embed');
  const view = root.locator('.docsbot-voice-call-view');
  return { root, view, calls, state,
    call: async () => {
      await root.getByRole('button',{name:'Start voice call'}).click();
      await expect(view).toHaveAttribute('data-voice-layout','settled');
      await page.evaluate(() => window.sendCallEvent({type:'conversation.item.input_audio_transcription.completed', item_id:'caller-1', transcript:'My invoice is wrong'}));
    },
    offer: () => page.evaluate(() => {
      window.sendCallEvent({type:'conversation.item.created', item:{id:'offer', call_id:'offer', type:'function_call_output',
        output:JSON.stringify({status:'ok', client_action:{type:'support_escalation', responses:{yes:'Yes, please', no:'No, thanks'}}})}});
      window.sendCallEvent({type:'response.output_audio_transcript.done', item_id:'agent-1', transcript:'Shall I bring in the team?'});
    }) };
}

const known = { name:'Mira Patel', email:'mira@example.org' };
const start = root => root.getByRole('button',{name:'Start voice call'});

for (const available of ['live', 'ticket']) test(`a caller who asks for a person gets a ${available} conversation with the call above it`, async ({page}) => {
  const { root, view, calls, call, offer } = await open(page, { available, identify:known });
  await call();
  // The call belongs to the protected conversation from its first word.
  expect(calls.voice).toEqual([expect.objectContaining({'x-docsbot-conversation-id':id, 'x-helpdesk-token':'secret'})]);
  await offer();
  await view.getByRole('button',{name:'Yes, please'}).or(view.getByRole('button',{name:'Contact support'})).click();
  await expect(view).toHaveCount(0);
  await expect(root.locator('.docsbot-chat-header')).toContainText('Support team');
  await expect(root.getByText('My invoice is wrong')).toBeVisible();
  expect(calls.posts).toEqual([expect.objectContaining({contactName:'Mira Patel', contactEmail:'mira@example.org'})]);
  // People answer by text.
  await expect(start(root)).toHaveCount(0);
});

test('an unknown caller gives a name and email after the call ends', async ({page}) => {
  const { root, view, calls, call, offer } = await open(page);
  await call(); await offer();
  await view.getByRole('button',{name:'Yes, please'}).click();
  await expect(view).toHaveCount(0);
  await root.getByLabel('Your name').fill('Mira Patel');
  await root.getByLabel('Your email address').fill('mira@example.org');
  expect(calls.posts).toHaveLength(0);
  await root.getByRole('button',{name:'Continue',exact:true}).click();
  await expect(root.locator('.docsbot-chat-header')).toContainText('Support team');
  expect(calls.posts).toHaveLength(1);
});

test('a failed request stays in the chat and can be sent again', async ({page}) => {
  const { root, view, calls, call, offer } = await open(page, { failOnce:true, identify:known });
  await call(); await offer();
  await view.getByRole('button',{name:'Yes, please'}).click();
  await expect(root.getByRole('alert')).toBeVisible();
  await root.getByRole('button',{name:'Yes, please'}).click();
  await expect(root.locator('.docsbot-chat-header')).toContainText('Support team');
  expect(calls.posts).toHaveLength(2);
});

test('typing and calling share one conversation', async ({page}) => {
  const { root, view, calls, call } = await open(page);
  const input = root.locator('textarea').first();
  await input.fill('Do you ship abroad?'); await input.press('Enter');
  await expect(root.getByText('Do you ship abroad?')).toBeVisible();
  await expect(start(root)).toBeEnabled();
  await call();
  await expect(view.getByText('Do you ship abroad?')).toBeVisible();
  expect(calls.sessions).toBe(1);
  expect(calls.voice[0]['x-docsbot-conversation-id']).toBe(id);
});

test('a call ends when a person takes over, and calls return with AI', async ({page}) => {
  const { root, view, state, call } = await open(page);
  await call();
  state.ticket = {mode:'live',status:'open',aiPaused:true,createdAt:new Date().toISOString()};
  state.messages = [{id:'one',sender:'agent',type:'reply',authorName:'Maya',text:'I can see the invoice.',createdAt:new Date().toISOString()}];
  await expect(view).toHaveCount(0, {timeout:15000});
  await expect(root.getByText('I can see the invoice.')).toBeVisible();
  await expect(start(root)).toHaveCount(0);
  state.ticket = {...state.ticket, aiPaused:false};
  await expect(start(root)).toBeVisible({timeout:40000});
});

test('a call refused because a person is answering opens the chat instead', async ({page}) => {
  const { root, view, calls } = await open(page, { voice: (route, state) => {
    state.ticket = {mode:'live',status:'open',aiPaused:true,createdAt:new Date().toISOString()};
    return route.fulfill({status:409, json:{error:'Human handoff is active', code:'HELPDESK_AI_PAUSED'}, headers:{'Access-Control-Allow-Origin':'*'}});
  } });
  await start(root).click();
  await expect(root.locator('.docsbot-chat-header')).toContainText('Support team');
  await expect(view).toHaveCount(0);
  await expect(root.getByText('Human handoff is active')).toHaveCount(0);
  expect(calls.voice).toHaveLength(1);
});

test('a call that could not open its conversation can be retried', async ({page}) => {
  const { root, view, calls } = await open(page, { sessionFailsOnce:true });
  await start(root).click();
  await expect(view.getByRole('alert')).toBeVisible();
  // Never fall back to a conversation the inbox cannot receive.
  expect(calls.voice).toHaveLength(0);
  await view.getByRole('button',{name:'Try again'}).or(view.locator('.docsbot-voice-control.is-secondary')).first().click();
  await expect(view).toHaveAttribute('data-voice-layout','settled');
  expect(calls.voice[0]['x-helpdesk-token']).toBe('secret');
});

test('calls without Help Desk send no help desk details', async ({page}) => {
  const { calls, call } = await open(page, { enabled:false });
  await call();
  expect(calls.sessions).toBe(0);
  expect(calls.voice[0]['x-helpdesk-token']).toBeUndefined();
  expect(calls.voice[0]['x-docsbot-conversation-id']).not.toContain('hd_');
});
