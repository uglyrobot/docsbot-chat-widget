import { expect, test } from '@playwright/test';
import { installWidgetMocks, mockWidgetConfig } from './helpers/widgetMocks.mjs';

async function chat(page, { mode = 'live', embed = true, emailReplies } = {}) {
  const support = {ticket:null, messages:[]}, seen = [];
  await installWidgetMocks(page, {...mockWidgetConfig, isAgent:true, useEscalation:true, helpdesk:{enabled:true, mode}});
  await page.routeWebSocket('wss://live.example/connect', socket => {
    support.socket = socket;
    socket.onMessage(message => message === 'ping' && socket.send('pong'));
    socket.send(JSON.stringify({type:'ready',v:1,typing:true}));
  });
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/sessions', route => route.fulfill({json:{conversationId:'hd_thread',token:'secret'}}));
  await page.route('https://api.docsbot.ai/teams/**/helpdesk/availability', route => route.fulfill({json:{mode}}));
  await page.route('https://api.docsbot.ai/teams/**/conversations/**/helpdesk**', route => {
    if (route.request().url().endsWith('/realtime')) return route.fulfill({json:{enabled:true,url:'wss://live.example/connect',token:'a.b.c',expiresAt:new Date(Date.now()+900000).toISOString()}});
    if (route.request().url().endsWith('/seen')) { seen.push(route.request().postDataJSON().messageId); return route.fulfill({json:{seen:true}}); }
    if (route.request().method() === 'POST') support.ticket = {mode,status:'open',aiPaused:true,...(emailReplies && {emailReplies}),createdAt:new Date().toISOString()};
    return route.fulfill({json:support});
  });
  await page.route('**/thread-harness', route => route.fulfill({contentType:'text/html; charset=utf-8',body:`<body>${embed ? '<div id="docsbot-widget-embed" style="height:650px"></div>' : ''}<script src="/chat.js"></script><script>window.ready=DocsBotAI.mount({id:'test/thread',options:{identify:{name:'Guest',email:'guest@example.com'},isAgent:true}})</script></body>`}));
  await page.goto('/thread-harness'); await page.evaluate(() => window.ready);
  support.seen = () => seen;
  support.change = () => support.socket.send(JSON.stringify({type:'invalidate',v:1}));
  support.say = (...texts) => {
    for (const text of texts) support.messages.push({id:text,type:'reply',sender:'agent',authorName:'Maya',text,createdAt:new Date().toISOString()});
    support.change();
  };
  return support;
}
async function escalate(page) {
  const input = page.locator('textarea').first();
  await input.fill('I need support'); await input.press('Enter');
  await page.getByRole('button',{name:'Contact support'}).click();
}

test('the header and thread always show whether a person or AI is answering', async ({page}) => {
  const support = await chat(page);
  const header = page.locator('.docsbot-chat-header');
  await expect(header).toContainText(mockWidgetConfig.botName ?? '');
  await escalate(page);
  await expect(header).toContainText('Support team');
  await expect(header).toContainText('Waiting for a support agent…');
  support.say('Hi!', 'Which plan?');
  await expect(header).toContainText('Maya');
  await expect(header).not.toContainText('Waiting');
  // Two replies in a row read as one turn.
  await expect(page.locator('.docsbot-helpdesk-row .docsbot-helpdesk-avatar').filter({visible:true})).toHaveCount(1);
  await expect(page.locator('.docsbot-helpdesk-row time')).toHaveCount(1);
  support.socket.send(JSON.stringify({type:'typing',v:1,key:'k',role:'operator',name:'Maya',active:true}));
  await expect(header).toContainText('Maya is typing…');
  await expect(page.locator('.docsbot-helpdesk-dots')).toBeVisible();
  support.ticket = {...support.ticket, status:'resolved', aiPaused:false};
  support.change();
  await expect(page.getByText('You’re back with the AI assistant.')).toBeVisible();
  await expect(header).not.toContainText('Maya');
  await expect(page.locator('.docsbot-helpdesk-dots')).toHaveCount(0);
  // The note stays where the handover happened.
  const input = page.locator('textarea').first();
  await input.fill('Thanks, one more question'); await input.press('Enter');
  const [note, question] = await Promise.all([page.getByText('You’re back with the AI assistant.'), page.getByText('Thanks, one more question').last()].map(item => item.boundingBox()));
  expect(note.y).toBeLessThan(question.y);
});

test('the closed launcher counts new support replies, also after a reload', async ({page}) => {
  const support = await chat(page, {embed:false});
  await page.getByRole('button',{name:/Help/}).click();
  await escalate(page);
  support.say('Seen');
  await expect(page.getByText('Seen',{exact:true})).toBeVisible();
  const close = () => page.getByRole('button',{name:'Close',exact:true}).last().click();
  const unread = page.getByRole('button',{name:/Support team \(2\)/});
  await close();
  await expect(page.getByRole('button',{name:/Help/})).toBeVisible();
  await expect(page.locator('.docsbot-support-unread')).toHaveCount(0);
  await page.waitForTimeout(50);
  support.say('Still there?', 'I sent the refund');
  await expect(unread).toBeVisible();
  await page.reload(); await page.evaluate(() => window.ready);
  await unread.click();
  await expect(page.getByText('I sent the refund')).toBeVisible();
  await close();
  await expect(page.getByRole('button',{name:/Help/})).toBeVisible();
  await expect(page.locator('.docsbot-support-unread')).toHaveCount(0);
});

test('a visitor who never asked for support causes no background requests', async ({page}) => {
  const support = await chat(page, {embed:false});
  let requests = 0;
  page.on('request', request => { if (request.url().includes('/helpdesk')) requests++; });
  await page.reload(); await page.evaluate(() => window.ready);
  await page.waitForTimeout(500);
  expect(requests).toBe(0);
  expect(support.socket).toBeUndefined();
});

test('a reply is reported as seen only while the chat is open, and only if it could be emailed', async ({page}) => {
  const support = await chat(page, {embed:false, emailReplies:true});
  await page.getByRole('button',{name:/Help/}).click();
  await escalate(page);
  support.say('One');
  await expect.poll(support.seen).toEqual(['One']);
  await page.getByRole('button',{name:'Close',exact:true}).last().click();
  support.say('Two', 'Three');
  const unread = page.getByRole('button',{name:/Support team \(2\)/});
  await expect(unread).toBeVisible();
  await page.mouse.move(20, 20); await page.mouse.move(60, 60);
  expect(support.seen()).toEqual(['One']);
  await unread.click();
  await expect(page.getByText('Three',{exact:true})).toBeVisible();
  await expect.poll(support.seen).toEqual(['One', 'Three']);
  support.ticket = {...support.ticket, emailReplies:false};
  support.say('Four');
  await expect(page.getByText('Four',{exact:true})).toBeVisible();
  expect(support.seen()).toEqual(['One', 'Three']);
});
