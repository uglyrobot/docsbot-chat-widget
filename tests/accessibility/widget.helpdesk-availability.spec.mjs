import { expect, test } from '@playwright/test';
import { installWidgetMocks, mockWidgetConfig } from './helpers/widgetMocks.mjs';

async function offer(page, { mode = 'live', availability, accepted, messages = [], before, label = 'Contact support', config } = {}) {
  const posts = []; let asked = 0;
  await installWidgetMocks(page, {...mockWidgetConfig, isAgent:true, useEscalation:true, helpdesk:{enabled:true, mode}, ...config});
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/sessions', route => route.fulfill({json:{conversationId:'hd_available',token:'secret'}}));
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/availability', route => { asked++; return availability ? route.fulfill({json:{mode:availability}}) : route.fulfill({status:503}); });
  let ticket = null;
  await before?.();
  await page.route('https://api.docsbot.ai/teams/**/conversations/**/helpdesk**', route => {
    if (route.request().url().endsWith('/realtime')) return route.fulfill({json:{enabled:false}});
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      ticket = {mode:accepted || posts[0].mode,status:'open',aiPaused:true,createdAt:new Date().toISOString()};
    }
    return route.fulfill({json:{ticket,messages:ticket ? messages : []}});
  });
  await page.route('**/availability-harness', route => route.fulfill({contentType:'text/html; charset=utf-8',body:`<body><div id="docsbot-widget-embed" style="height:650px"></div><script src="/chat.js"></script><script>window.ready=DocsBotAI.mount({id:'test/available',options:{identify:{name:'Guest',email:'guest@example.com'},isAgent:true}})</script></body>`}));
  await page.goto('/availability-harness'); await page.evaluate(() => window.ready);
  const root = page.locator('#docsbot-widget-embed');
  const input = root.locator('textarea').first();
  await input.fill('I need support'); await input.press('Enter');
  await expect(root.getByRole('button',{name:label})).toBeVisible();
  return { root, posts, asked: () => asked };
}
const details = root => root.getByLabel('More details (optional)');

test('an available team is shown before opening a live chat', async ({page}) => {
  const { root, posts } = await offer(page, {availability:'live'});
  await expect(root.getByText('We’re online now')).toBeVisible();
  await expect(details(root)).toHaveCount(0);
  await root.getByRole('button',{name:'Contact support'}).click();
  await expect(root.getByText('Waiting for a support agent…')).toBeVisible();
  expect(posts.map(post => post.mode)).toEqual(['live']);
});

test('an unavailable team takes a message and opens a ticket', async ({page}) => {
  const { root, posts } = await offer(page, {availability:'ticket'});
  await expect(root.getByText(/We’re away right now/)).toBeVisible();
  await details(root).fill('Please change my plan');
  await root.getByRole('button',{name:'Contact support'}).click();
  await expect(root.getByText('Your request has been sent to support.')).toBeVisible();
  await expect(root.getByText('Please change my plan')).toBeVisible();
  await expect(root.getByText('Waiting for a support agent…')).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({mode:'ticket',details:'Please change my plan'});
});

test('the server decides when availability is unknown or has just changed', async ({page}) => {
  const { root, posts } = await offer(page, {accepted:'ticket'});
  await expect(root.getByText(/We’re (online|away)/)).toHaveCount(0);
  await root.getByRole('button',{name:'Contact support'}).click();
  await expect(root.getByText('Your request has been sent to support.')).toBeVisible();
  expect(posts[0].mode).toBe('live');
});

test('a ticket-only bot never claims to be online or away', async ({page}) => {
  const { root, asked } = await offer(page, {mode:'ticket', availability:'live'});
  await expect(details(root)).toBeVisible();
  await expect(root.getByText(/We’re (online|away)/)).toHaveCount(0);
  // It asks once, only for the team's faces.
  expect(asked()).toBe(1);
});

// The model words its own button, so it can promise a connection nobody can make.
const sayYes = page => page.route(/\/chat-agent$/, route => {
  const data = {answer:'Shall I connect you?',options:{yes:'Yes, connect me',no:'No'},history:[],id:'answer-support'};
  return route.fulfill({contentType:'text/event-stream',headers:{'access-control-allow-origin':'*'},body:`event: support_escalation\ndata: ${JSON.stringify(data)}\n\n`});
});
for (const [name, options, label] of [
  ['keeps the AI’s wording when the team is online', {availability:'live'}, 'Yes, connect me'],
  ['replaces it when the team is away', {availability:'ticket'}, 'Contact support'],
  ['replaces it on a ticket-only bot', {mode:'ticket'}, 'Contact support'],
]) test(`the offer button ${name}`, async ({page}) => {
  const { root } = await offer(page, {...options, before:() => sayYes(page), label});
  await expect(root.locator('.docsbot-helpdesk-action-primary')).toHaveText(label);
});

test('a new support reply scrolls into view unless the customer has scrolled up', async ({page}) => {
  const now = () => new Date().toISOString();
  const long = id => ({id,type:'reply',sender:'agent',text:Array(9).fill(`Step ${id}`).join('\n\n'),createdAt:now()});
  const messages = [long('one'), long('two')];
  const { root } = await offer(page, {availability:'live', messages});
  await root.getByRole('button',{name:'Contact support'}).click();
  await expect(root.getByText('Step two').first()).toBeAttached();
  const add = async id => { messages.push({...long(id),text:`Reply ${id}`}); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await expect(root.getByText(`Reply ${id}`)).toBeAttached({timeout:20000}); };
  await add('three');
  await expect(root.getByText('Reply three')).toBeInViewport({ratio:1});
  const top = await root.getByText('Welcome to the accessibility demo').first().evaluate(node => { let e = node; while (e && e.scrollHeight <= e.clientHeight + 40) e = e.parentElement; e.scrollTop = 0; return e.scrollTop; });
  expect(top).toBe(0); await page.waitForTimeout(200);
  await add('four'); await page.waitForTimeout(300);
  await expect(root.getByText('Reply four')).not.toBeInViewport();
});

test('a staff photo falls back to an initial when it cannot load', async ({page}) => {
  const seen = '08c14a6c-c6b8-45ca-b546-a5ba819bb182', gone = '18c14a6c-c6b8-45ca-b546-a5ba819bb182';
  await page.route('https://docsbot.ai/api/avatars/**', route => route.request().url().endsWith(seen)
    ? route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'}) : route.fulfill({status:404}));
  const reply = (id, authorName, authorAvatar) => ({id,type:'reply',sender:'agent',authorName,authorAvatar,text:`From ${authorName}`,createdAt:new Date().toISOString()});
  const { root } = await offer(page, {availability:'live', messages:[reply('1','Maya',seen), reply('2','Omar',gone), reply('3','Priya')]});
  await root.getByRole('button',{name:'Contact support'}).click();
  const avatars = root.locator('.docsbot-helpdesk-row .docsbot-helpdesk-avatar');
  await expect(avatars.nth(0).locator('img')).toBeVisible();
  await expect(avatars.nth(1)).toHaveText('O');
  await expect(avatars.nth(2)).toHaveText('P');
  await expect(avatars.locator('img')).toHaveCount(1);
});

test('a staff avatar matches the bot avatar, with the name below it', async ({page}) => {
  const messages = ['Maya', 'Alexandria', undefined].map((authorName, i) => ({id:String(i),type:'reply',sender:'agent',authorName,text:`Reply ${i}`,createdAt:new Date().toISOString()}));
  const { root } = await offer(page, {availability:'live', messages, config:{botIcon:'robot'}});
  const bot = await root.locator('.docsbot-chat-bot-avatar-container').first().boundingBox();
  await root.getByRole('button',{name:'Contact support'}).click();
  const rows = root.locator('.docsbot-helpdesk-row');
  await expect(rows).toHaveCount(3);
  for (const [i, name] of ['Maya', 'Alexandria', 'Support team'].entries()) {
    const row = rows.nth(i), bubble = row.locator('.docsbot-helpdesk-reply');
    await expect(bubble).toHaveText(`Reply ${i}`);
    const [avatar, text, label] = await Promise.all([row.locator('.docsbot-helpdesk-avatar'), bubble, row.getByText(name)].map(item => item.boundingBox()));
    expect([avatar.width, avatar.height]).toEqual([bot.width, bot.height]);
    expect(Math.abs(avatar.y - text.y)).toBeLessThan(2);
    expect(label.y).toBeGreaterThanOrEqual(avatar.y + avatar.height);
    expect(label.x + label.width).toBeLessThanOrEqual(text.x);
  }
  if (process.env.SHOT) await root.screenshot({path:process.env.SHOT});
});
