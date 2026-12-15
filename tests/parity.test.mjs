import test from 'node:test';
import assert from 'node:assert/strict';
import { sidebarIndex, sharedRows, writeFlag, loadSidebar } from '../src/sidebar.ts';
import { applyChatEvent, restoreChat } from '../src/chatState.ts';
import { contextUsage, destination, mergeAgents, target } from '../src/chatDetails.ts';
import { groupParagraphs, parseBlocks, plainText } from '../src/markdownText.ts';
import { transcriptRows } from '../src/transcriptRows.ts';

const base = { id: 'current', _lineage_ids: ['first', 'current'], message_count: 1002, unread: false,
  runtime_revision: 7, title: 'Build', pinned: false };
const listed = { session_id: 'first', title: 'Build', last_reply: 'Changed', message_count: 1000, unread: true };
const snapshot = { session_id: 'runtime', stored_session_id: 'first', info: {}, running: true, execution_generation: 5 };

test('shared read status wins over an old dot, a changed preview and message count', () => {
  const index = sidebarIndex([base]);
  assert.equal(sharedRows([listed], index, '')[0].unread, false);
  assert.equal(sharedRows([{ ...listed, message_count: 1002, last_reply: 'Again' }], index, '')[0].unread, false);
  assert.equal(sharedRows([{ ...listed, unread: undefined }], new Map(), '')[0].unread, undefined);
});

test('older unread rows and pins appear once across live and compressed aliases', () => {
  const index = sidebarIndex([{ ...base, pinned: true }, { ...base, _lineage_ids: [], id: 'old', unread: true, title: 'Other' }]);
  const rows = sharedRows([{ ...listed, running: true }, { ...listed, session_id: 'current' }], index, '');
  assert.deepEqual(rows.map(x => x.session_id), ['first', 'old']);
  assert.equal(rows[0].running, true);
  assert.equal(rows[0].pinned, true);
  assert.equal(sharedRows([], index, 'Other')[0].unread, true);
});

test('hidden and background rows cannot be resurrected by pin or unread flags', () => {
  for (const extra of [{hidden:true}, {archived:true}, {source:'subagent'}, {source:'cron'}]) {
    assert.deepEqual(sharedRows([listed], sidebarIndex([{ ...base, ...extra, unread: true }]), ''), []);
  }
});

test('sidebar reads use authenticated pages for both connection types and reject missing flags', async t => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    urls.push(url);
    assert.equal(opts.headers.Authorization, 'Bearer demo');
    assert.equal(opts.redirect, 'error');
    const sessions = url.endsWith('=0') ? Array.from({ length: 100 }, (_, i) => ({ ...base, id: String(i), _lineage_ids: [] })) : [base];
    return { ok: true, json: async () => ({ sessions, total: 101 }) };
  });
  for (const paired of [true, false]) {
    const index = await loadSidebar({ url: 'https://example.test', token:'demo', paired }, new AbortController().signal);
    assert.equal(index.get('first').runtime_revision, 7);
  }
  assert.match(urls[1], /mobile\/sidebar\?offset=100$/);
  assert.match(urls[3], /api\/sessions\?.*offset=100$/);
  assert.throws(() => sidebarIndex([{id:'x'}]));
});

test('sidebar edit uses the resolved ID and revision with just the intended flag', async () => {
  const call = async (method, params) => {
    assert.equal(method, 'session.mutate');
    assert.deepEqual(params, { session_id:'current', operation:'sidebar', payload:{unread:false}, request_id:'req', expected_revision:7 });
    return { revision:8 };
  };
  assert.equal(await writeFlag({call}, base, 'unread', false, 'req'), 8);
});

test('local labels never mask a known external destination, and a changed run invalidates review', () => {
  const chat = restoreChat({ ...snapshot, source:'local' }, null, { ...listed, source:'discord' }).chat;
  assert.equal(destination(chat.source), 'Discord');
  assert.equal(destination('gui'), '');
  assert.equal(destination(''), 'Unknown destination');
  assert.equal(destination(restoreChat({ ...snapshot, source:'local', created_source:'sms' }, null).chat.source), 'SMS');
  assert.notEqual(target(chat), target({ ...chat, generation:6 }));
  assert.notEqual(target(chat), target({ ...chat, source:'telegram' }));
  assert.equal(applyChatEvent(chat, { type:'session.info', payload:{source:'gui'} }).chat.source, 'discord');
});

test('use context occupancy and track subagent activity through completion', () => {
  assert.equal(contextUsage({total_tokens:3}), undefined);
  const chat = restoreChat({ ...snapshot, usage:{context_used:35, context_max:100} }, null).chat;
  assert.equal(chat.usage.used, 35);
  const next = applyChatEvent(chat, {type:'subagent.start',payload:{subagent_id:'a',goal:'Read'}}).chat;
  const done = applyChatEvent(next, {type:'subagent.complete',payload:{subagent_id:'a'}}).chat;
  assert.equal(done.agents[0].goal, 'Read');
  assert.equal(done.agents[0].status, 'finished');
  assert.equal(mergeAgents(next.agents, [], true)[0].status, 'finished');
  assert.equal(applyChatEvent(done, {type:'error',payload:{message:'Failed'}}).error, 'Failed');
});

test('a cold resume finds all 13 saved children even when the live roster is empty', () => {
  let n = 0;
  const messages = [3, 2, 2, 1, 2, 3].map((size, i) => {
    const ids = Array.from({length: size}, () => 'child-' + ++n);
    return {role:'tool', tool_call_id:'call-' + i, content:JSON.stringify({
      status:'dispatched', subagent_ids:ids, goals:ids.map(id => 'Review ' + id),
    })};
  });
  const display_messages = messages.map(({tool_call_id}) => ({role:'tool', name:'delegate_task', tool_call_id}));
  const chat = restoreChat({...snapshot, messages, display_messages, running:false}, null).chat;
  assert.equal(chat.messages, display_messages);
  assert.equal(chat.agents.length, 13);
  const saved = mergeAgents(chat.agents, [], true);
  assert.equal(saved.length, 13);
  assert.ok(saved.every(a => a.status === 'finished' && a.goal === 'Review ' + a.subagent_id));
  const live = mergeAgents(saved, [{subagent_id:'child-1', status:'running'}], true);
  assert.equal(live.length, 13);
  assert.equal(live.find(a => a.status === 'running').goal, 'Review child-1');
});

test('only valid delegation results produce saved agents and repeated IDs stay unique', () => {
  const result = {results:[{subagent_id:'a', goal:'Inspect', status:'failed'}]};
  const {chat} = restoreChat({...snapshot, messages:[
    {role:'user',content:JSON.stringify({subagent_ids:['wrong']})},
    {role:'tool',tool_name:'other',content:{subagent_id:'wrong'}},
    {role:'tool',tool_name:'delegate_task',content:'{"partial"'},
    {role:'tool',tool_name:'delegate_task',content:{subagent_ids:['a',null]}},
    {role:'tool',tool_name:'delegate_task',content:result},
  ]}, null);
  assert.deepEqual(chat.agents,[{subagent_id:'a',goal:'Inspect',status:'failed'}]);
});

test('paragraph selection keeps inline formatting and stops at tables and images', () => {
  const groups = groupParagraphs(parseBlocks('First **bold**\n\nSecond\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nThird\n\n![image](/file.png)'));
  assert.deepEqual(groups.map(group => Array.isArray(group) ? group.length : group.type), [2, 'table', 1, 'paragraph']);
  assert.equal(groups[0][0].tokens[1].type, 'strong');
});

test('rendered search and previews omit syntax, keep table cells and respect code fences', () => {
  const text = '## **Ready**\n\n- [x] Task\n\n| Client | Status |\n|---|---|\n| Mobile | OK |';
  assert.equal(plainText(text), 'Ready Task Client Status Mobile OK');
  assert.deepEqual(parseBlocks(text).filter(t => t.type !== 'space').map(t => t.type), ['heading','list','table']);
  const file = 'MEDIA: C:\\Build\\result.pdf';
  assert.equal(parseBlocks('Done\n' + file).at(-1).type, 'delivery');
  assert.equal(parseBlocks('~~~\n' + file + '\n~~~')[0].type, 'code');
  assert.notEqual(parseBlocks('MEDIA: https://example.org/x')[0].type, 'delivery');
});

test('reports and hidden data never become human prompts', () => {
  const rows = transcriptRows([
    {role:'user',display_metadata:{model_only:true},text:'hidden'},
    {role:'user',display_kind:'process_complete',text:'finished'},
    {role:'user',display_kind:'steer',text:'adjust'},
    {role:'system',row_kind:'compaction',text:'summary'},
  ]);
  assert.deepEqual(rows.map(r => r.role), ['work','user','assistant']);
  assert.equal(rows[1].kind, 'steer');
  assert.match(rows[2].text, /Context summary/);
});
