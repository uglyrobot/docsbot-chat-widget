import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNativeConversationId, helpdeskStorageKey, readHelpdeskSession, isLiveHelpdesk, publicHelpdeskMessages } from './helpdeskSession.mjs';
test('capabilities are scoped to team, bot and the current conversation', () => {
  assert.notEqual(helpdeskStorageKey('one', 'bot'), helpdeskStorageKey('two', 'bot'));
  const storage = { getItem: () => JSON.stringify({conversationId:'a', token:'secret'}) };
  assert.equal(readHelpdeskSession(storage, 'key', 'a').token, 'secret');
  assert.equal(readHelpdeskSession(storage, 'key', 'b'), null);
  assert.equal(readHelpdeskSession({getItem: () => '{'}, 'key', 'a'), null);
});
test('only paused live conversations route to operators and only public replies render', () => {
  assert.equal(isLiveHelpdesk({mode:'live', aiPaused:true, status:'open'}), true);
  assert.equal(isLiveHelpdesk({mode:'live', aiPaused:false, status:'open'}), false);
  assert.equal(isLiveHelpdesk({mode:'ticket', aiPaused:true, status:'open'}), true);
  assert.equal(isLiveHelpdesk({mode:'live', aiPaused:true, status:'resolved'}), false);
  assert.deepEqual(publicHelpdeskMessages([{id:'1',type:'reply',sender:'agent',text:'hi'}, {id:'2',type:'note',sender:'agent',text:'private'}, {id:'3',type:'reply',sender:'visitor',text:'hi'}]).map(m => m.id), ['1']);
});

test('attachment descriptors are limited to public replies and names cannot contain paths or control bytes', async () => {
  const { publicHelpdeskAttachments, safeHelpdeskFilename } = await import('./helpdeskSession.mjs');
  const file = {id:'file-id',name:'notes.txt',size:3,mime:'text/plain',storagePath:'secret'};
  assert.deepEqual(publicHelpdeskAttachments({type:'note',sender:'agent',attachments:[file]}), []);
  assert.deepEqual(publicHelpdeskAttachments({type:'reply',sender:'visitor',attachments:[file]}), []);
  assert.deepEqual(publicHelpdeskAttachments({type:'reply',sender:'agent',attachments:[file, {id:'',name:'bad'}, {id:'..',name:'traversal'}]}), [{id:'file-id',name:'notes.txt',size:3,mime:'text/plain'}]);
  assert.equal(safeHelpdeskFilename('../folder/file\u0000.html'), '_folder_file_.html');
});

test('native network calls propagate cancellation and place a deadline on requests without a parent signal', async t => {
  const { helpdeskFetch } = await import('./helpdeskSession.mjs');
  const durations = [];
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', duration => {
    durations.push(duration);
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  t.mock.method(globalThis, 'fetch', async (_, opts) => opts);
  const parent = new AbortController();
  const read = await helpdeskFetch('/helpdesk', {signal:parent.signal});
  const grant = await helpdeskFetch('/helpdesk/realtime', {method:'POST'});
  const file = await helpdeskFetch('/helpdesk/attachments/example', {signal:parent.signal});
  assert.deepEqual(durations, [12000,12000,60000]);
  deadlines[1].abort();
  assert.equal(grant.signal.aborted, true);
  assert.equal(grant.method, 'POST');
  assert.equal(read.signal.aborted, false);
  parent.abort();
  assert.equal(read.signal.aborted, true);
  assert.equal(file.signal.aborted, true);
});

test('ordinary history never reads the fallback conversation ID during capability lookup', () => {
  let reads = 0;
  const blocked = () => { reads++; throw new Error('Storage blocked'); };
  assert.equal(readHelpdeskSession({getItem:()=>null}, 'key', blocked), null);
  assert.equal(readHelpdeskSession({getItem:()=>'{}'}, 'key', blocked), null);
  assert.equal(reads, 0);
  const stored = {getItem:()=>JSON.stringify({conversationId:'hd_test',token:'test'})};
  assert.equal(readHelpdeskSession(stored, 'key', blocked), null);
  assert.equal(reads, 1);
  assert.equal(readHelpdeskSession(stored, 'key', ()=>'hd_test').token, 'test');
});

test('legacy customer identifiers are not mistaken for lost capabilities', () => {
  assert.equal(isNativeConversationId('hd_customer_42'), false);
  assert.equal(isNativeConversationId('hd_08c14a6c-c6b8-45ca-b546-a5ba819bb182'), true);
  assert.equal(isNativeConversationId('hd_email_08c14a6c-c6b8-45ca-b546-a5ba819bb182'), true);
});

test('direct delivery requires consecutive public revisions, ignores duplicates and excludes staff fields', async () => {
  const { liveReplyDelta } = await import('./helpdeskSession.mjs');
  const ticket = {conversationId:'c',mode:'live',aiPaused:true,status:'pending',updatedAt:'2026-01-01T01:01:00.123456+00:00'};
  const message = {id:'agent_'+'c'.repeat(64),sender:'agent',text:'My reply',type:'reply',authorId:'internal',authorName:'Maya',authorAvatar:'08c14a6c-c6b8-45ca-b546-a5ba819bb182'};
  const frame = {v:1,type:'delivery',audience:'public',conversationId:'c',before:'2026-01-01T01:01:00.123456Z',
    after:'2026-01-01T01:01:00.123457Z',status:'open',message};
  const result = liveReplyDelta(ticket,frame);
  assert.equal(result.messages[0].text,message.text);
  assert.equal(result.messages[0].authorId,undefined);
  assert.equal(result.messages[0].authorName,'Maya');
  assert.equal(result.messages[0].authorAvatar,message.authorAvatar);
  assert.deepEqual(liveReplyDelta(result.ticket,frame),{unchanged:true});
  for (const override of [{audience:'operator'}, {conversationId:'d'}, {before:'2026-01-01T01:01:00.123455Z'},
    {message:{...message,type:'note'}}, {status:'resolved'}]) assert.equal(liveReplyDelta(ticket,{...frame,...override}),null);
});

test('staff photos only ever load from DocsBot', async () => {
  const { staffPhotoUrl } = await import('./helpdeskSession.mjs');
  const id = '08c14a6c-c6b8-45ca-b546-a5ba819bb182';
  assert.equal(staffPhotoUrl(id), `https://docsbot.ai/api/avatars/${id}`);
  for (const value of [undefined, null, '', 'https://tracker.example/a.png', `../${id}`, `${id}?x`]) assert.equal(staffPhotoUrl(value), undefined);
});
