import { expect, test } from '@playwright/test';
import { installWidgetMocks, mockWidgetConfig } from './helpers/widgetMocks.mjs';

const photo = '08c14a6c-c6b8-45ca-b546-a5ba819bb182';
const nameField = {key:'name',label:'Name',type:'text',required:true}, emailField = {key:'email',label:'Email',type:'email',required:true};

async function open(page, { mode = 'live', leadCollect = false, identify, team, rejectOnce = false, isAgent = true, storage, emailReplies } = {}) {
  const calls = { leads: [], posts: [], other: 0 };
  await installWidgetMocks(page, {...mockWidgetConfig, isAgent, useEscalation:true, supportLink:'#', leadCollect, helpdesk:{enabled:true, mode}});
  if (storage) await page.addInitScript(items => Object.entries(items).forEach(([key, value]) => localStorage.setItem(key, value)), storage);
  let ticket = null;
  page.on('request', request => { if (request.url().includes('/helpdesk')) calls.other++; });
  await page.route('https://docsbot.ai/api/avatars/**', route => route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'}));
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/sessions', route => route.fulfill({json:{conversationId:'hd_contact',token:'secret'}}));
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/availability', route => route.fulfill({json:{mode, ...(team && {team}), ...(emailReplies && {emailReplies})}}));
  await page.route('https://api.docsbot.ai/teams/**/lead', route => { calls.leads.push(route.request().postDataJSON().metadata); return route.fulfill({json:true}); });
  await page.route('https://api.docsbot.ai/teams/**/conversations/**/helpdesk**', route => {
    if (route.request().url().endsWith('/realtime')) return route.fulfill({json:{enabled:false}});
    if (route.request().method() === 'POST') {
      calls.posts.push(route.request().postDataJSON());
      if (rejectOnce && calls.posts.length === 1) return route.fulfill({status:422,json:{}});
      ticket = {mode,status:'open',aiPaused:true,...(emailReplies && {emailReplies}),createdAt:new Date().toISOString()};
    }
    return route.fulfill({json:{ticket,messages:[]}});
  });
  await page.route('**/contact-rules', route => route.fulfill({contentType:'text/html; charset=utf-8',body:`<body><div id="docsbot-widget-embed" style="width:400px;height:650px"></div><script src="/chat.js"></script><script>window.ready=DocsBotAI.mount({id:'test/rules',options:${JSON.stringify({isAgent, ...(identify && {identify})})}})</script></body>`}));
  await page.goto('/contact-rules'); await page.evaluate(() => window.ready);
  const root = page.locator('#docsbot-widget-embed');
  return { root, calls, ask: async () => { const input = root.locator('textarea').first(); await input.fill('I need support'); await input.press('Enter'); },
    contact: () => root.getByRole('button',{name:'Contact support'}).click(), next: () => root.getByRole('button',{name:'Continue',exact:true}).click() };
}

for (const mode of ['live', 'ticket']) test(`a ${mode} request asks for a name and email when lead collection is off`, async ({page}) => {
  const { root, calls, ask, contact, next } = await open(page, {mode});
  await ask(); await contact();
  await expect(root.getByLabel('Your name')).toBeVisible();
  await expect(root.getByText('We’ll reply here in this chat, not by email.').last()).toBeVisible();
  await next();
  expect(calls.posts).toHaveLength(0);
  await root.getByLabel('Your name').fill('Mira Patel');
  await root.getByLabel('Your email address').fill('mira@example.org');
  await next();
  await expect(root.locator('.docsbot-chat-header')).toContainText('Support team');
  expect(calls.posts).toEqual([expect.objectContaining({mode, contactName:'Mira Patel', contactEmail:'mira@example.org'})]);
  // Lead collection is off, so this must not create a lead.
  expect(calls.leads).toEqual([]);
});

test('details collected at the start are not asked for again', async ({page}) => {
  const { root, calls, ask, contact, next } = await open(page, {leadCollect:{enabled:true,mode:'before_response',fields:[nameField, emailField]}});
  await ask();
  await root.getByLabel('Name').fill('Mira'); await root.getByLabel('Email').fill('mira@example.org'); await next();
  await contact();
  await expect(root.getByText('Waiting for a support agent…')).toBeVisible();
  expect(calls.posts).toEqual([expect.objectContaining({contactName:'Mira', contactEmail:'mira@example.org'})]);
  expect(calls.leads).toHaveLength(1);
});

test('only a missing email is requested after a lead form that never asked for it', async ({page}) => {
  const { root, calls, ask, contact, next } = await open(page, {leadCollect:{enabled:true,mode:'before_response',fields:[nameField]}});
  await ask();
  await root.getByLabel('Name').fill('Mira'); await next();
  await contact();
  await expect(root.getByLabel('Your name')).toHaveCount(0);
  await root.getByLabel('Your email address').fill('mira@example.org'); await next();
  await expect(root.getByText('Waiting for a support agent…')).toBeVisible();
  expect(calls.leads.at(-1)).toMatchObject({name:'Mira', email:'mira@example.org'});
});

test('the contact form can be cancelled, and a rejected address is asked for again', async ({page}) => {
  const { root, calls, ask, contact, next } = await open(page, {identify:{name:'Mira'}, rejectOnce:true});
  await ask(); await contact();
  await root.getByRole('button',{name:'Cancel'}).click();
  await expect(root.getByLabel('Your email address')).toHaveCount(0);
  await expect(root.locator('textarea').first()).toBeEnabled();
  await contact();
  await root.getByLabel('Your email address').fill('mira@bad.example'); await next();
  await expect(root.getByRole('alert')).toBeVisible();
  await contact();
  await root.getByLabel('Your email address').fill('mira@example.org'); await next();
  await expect(root.getByText('Waiting for a support agent…')).toBeVisible();
  expect(calls.posts.at(-1).contactEmail).toBe('mira@example.org');
});

test('team faces stand in until a person replies, also after a reload', async ({page}) => {
  const team = [{name:'Maya',avatar:photo},{name:'Omar'},{name:'Priya'},{name:'Extra'}];
  const { root, ask, contact } = await open(page, {team, identify:{name:'Mira',email:'mira@example.org'}});
  await ask();
  await expect(root.locator('.docsbot-helpdesk-offer .docsbot-helpdesk-avatar')).toHaveCount(3);
  await contact();
  const faces = root.locator('.docsbot-chat-header .docsbot-helpdesk-avatar');
  await expect(faces).toHaveCount(3);
  await expect(faces.first().locator('img')).toHaveAttribute('src', `https://docsbot.ai/api/avatars/${photo}`);
  await expect(root.getByText('Maya, Omar, and Priya')).toBeVisible();
  await page.reload(); await page.evaluate(() => window.ready);
  await expect(faces).toHaveCount(3);
});

test('without Agent Mode nothing from the help desk loads, even with a saved request', async ({page}) => {
  const id = 'hd_0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
  const { root, calls, ask } = await open(page, {isAgent:false, storage:{DocsBot_rules_conversationId:id, DocsBot_test_rules_helpdesk:JSON.stringify({conversationId:id,token:'secret'})}});
  await ask();
  await page.waitForTimeout(600);
  expect(calls.other).toBe(0);
  await expect(root.locator('.docsbot-helpdesk-tools, .docsbot-helpdesk-offer')).toHaveCount(0);
});

test('replies by email are promised only where support email works', async ({page}, info) => {
  const { root, ask, contact, next } = await open(page, {mode:'ticket', emailReplies:true});
  const promise = root.getByText('We’ll reply here, and by email if you’ve left.');
  await ask();
  await expect(promise.last()).toBeVisible();
  await contact();
  await expect(root.getByLabel('Your email address')).toBeVisible();
  await expect(promise.last()).toBeVisible();
  await page.screenshot({path: info.outputPath('contact.png')});
  await root.getByLabel('Your name').fill('Mira'); await root.getByLabel('Your email address').fill('mira@example.org');
  await next();
  await expect(root.locator('.docsbot-chat-header')).toContainText('We’ll reply here, and by email if you’ve left.');
  await expect(root.getByText('not by email')).toHaveCount(0);
  await page.screenshot({path: info.outputPath('ticket.png')});
});
