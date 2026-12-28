import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Activity } from '../src/activity.ts';
import { ThreadController } from '../src/threadController.ts';
import { parseBlocks, plainText } from '../src/markdownText.ts';
import { transcriptRows } from '../src/transcriptRows.ts';
import { pendingQuestions, submittedAnswers } from '../src/clarification.ts';

const session = id => ({ session_id: id, title: id });
const snapshot = id => ({
  session_id: id, stored_session_id: id, subscription_id: 'sub-' + id,
  last_sequence: 0, execution_generation: 1, messages: [], running: false,
});

function setup() {
  const alerts = [];
  const activity = new Activity((id, kind) => alerts.push([id, kind]), () => {});
  const list = { changes: 0, changed() { this.changes++; } };
  const thread = new ThreadController(activity, list);
  const reads = [];
  const detached = [];
  const client = {
    async call(method, params) {
      if (method === 'session.detach') return detached.push(params.subscription_id);
      if (method === 'session.transcript') return { rows: [] };
      if (method === 'subagent.list') return { subagents: [] };
      const { promise, resolve, reject } = Promise.withResolvers();
      reads.push({ method, params, resolve, reject });
      return promise;
    },
  };
  thread.connect(client);
  return { thread, client, reads, detached, alerts, list };
}

test('clarify events use the prompt RPC and a late acknowledgement leaves the next question intact', async () => {
  const { thread, reads, alerts } = setup();
  thread.choose(session('one'), false);
  const prompt = { kind: 'clarify', prompt_id: 'p1', execution_generation: 1,
    question: 'Which?', choices: ['Red', 'Blue'], multi_select: true };
  thread.onEvent({ type: 'clarify.request', session_id: 'one', seq: 1, payload: prompt });
  reads[0].resolve({ ...snapshot('one'), running: true });
  await setImmediate();
  const [request] = thread.chat.requests;
  const answers = submittedAnswers(pendingQuestions(request.params), { q0: { selected: ['Red', 'Blue'] } });
  const sent = thread.respond(request.id, { answers, outcome: 'submitted' });
  assert.equal(reads[1].method, 'clarify.respond');
  assert.deepEqual(reads[1].params, { session_id: 'one', prompt_id: 'p1', execution_generation: 1, answer: '["Red","Blue"]' });
  thread.onEvent({ type: 'clarify.settled', session_id: 'one', seq: 2, payload: { prompt_id: 'p1' } });
  thread.onEvent({ type: 'clarify.request', session_id: 'one', seq: 3, payload: { ...prompt, prompt_id: 'p2' } });
  reads[1].resolve({ status: 'resolved', prompt_id: 'p1' });
  await sent;
  assert.deepEqual(thread.chat.requests.map(r => r.prompt.prompt_id), ['p2']);
  assert.deepEqual(alerts, [['one', 'clarify'], ['one', 'clarify']]);
});

test('a resumed prompt survives a failed reply and Skip sends an empty answer', async () => {
  const { thread, reads } = setup();
  thread.choose(session('one'), false);
  const prompt = { kind: 'clarify', prompt_id: 'p1', execution_generation: 1, question: 'Where?' };
  reads[0].resolve({ ...snapshot('one'), running: true, prompts: [prompt] });
  await setImmediate();
  const [request] = thread.chat.requests;
  const first = thread.respond(request.id, { answers: { q0: 'Home' }, outcome: 'submitted' });
  reads[1].reject(new Error('Try again'));
  await first;
  assert.equal(thread.chat.requests[0], request);
  const skip = thread.respond(request.id, { outcome: 'cancelled' });
  assert.equal(reads[2].params.answer, '');
  reads[2].resolve({ status: 'resolved', prompt_id: 'p1' });
  await skip;
  assert.deepEqual(thread.chat.requests, []);
});

test('a burst updates the live reply at most once per window without publishing the whole app', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { thread } = setup();
  thread.acceptSnapshot({ ...snapshot('one'), running: true });
  const base = thread.snapshot();
  const renders = [];
  const updates = [];
  thread.subscribe(() => updates.push(thread.snapshot()));
  thread.subscribeProgress(base.chat, chat => renders.push(chat));
  const delta = seq => thread.onEvent({ type: 'message.delta', session_id: 'one', seq, payload: { text: String(seq) } });
  const chunks = Array.from({ length: 2000 }, (_, i) => i + 1);
  for (const seq of chunks) delta(seq);
  t.mock.timers.tick(49);
  delta(2000); // overlap from the replay log
  assert.equal(thread.chat.sequence, 2000);
  assert.equal(thread.chat.stream, chunks.join(''));
  assert.equal(thread.snapshot(), base);
  assert.equal(renders.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(renders, [thread.chat]);
  thread.onEvent({ type: 'tool.start', session_id: 'one', seq: 2001, payload: { name: 'read' } });
  t.mock.timers.tick(50);
  assert.equal(renders[1].activity, 'Running read');
  delta(2002);
  assert.equal(updates.length, 0);
  thread.onEvent({ type: 'message.complete', session_id: 'one', seq: 2003 });
  assert.equal(updates[0].chat.stream, chunks.join('') + '2002');
  assert.equal(updates[0].chat.running, false);
  assert.equal(updates[0].chat.activity, '');
  t.mock.timers.tick(100);
  assert.equal(renders.length, 2);
});

test('a late transcript catches up and a pending update cannot cross a chat switch', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { thread } = setup();
  thread.acceptSnapshot({ ...snapshot('one'), running: true });
  thread.onEvent({ type: 'message.delta', session_id: 'one', seq: 1, payload: { text: 'one' } });
  t.mock.timers.tick(50);
  const rendered = [];
  const unsubscribe = thread.subscribeProgress(thread.snapshot().chat, chat => rendered.push(chat.stream));
  assert.deepEqual(rendered, ['one']);
  thread.onEvent({ type: 'message.delta', session_id: 'one', seq: 2, payload: { text: ' more' } });
  thread.choose(null, false);
  thread.acceptSnapshot({ ...snapshot('two'), running: true });
  thread.onEvent({ type: 'message.delta', session_id: 'two', seq: 1, payload: { text: 'two' } });
  t.mock.timers.tick(50);
  unsubscribe();
  assert.deepEqual(rendered, ['one']);
  assert.equal(thread.chat.stream, 'two');
  thread.disconnect();
  assert.equal(thread.snapshot().chat.stream, 'two');
});

test('buffered events preserve the latest sequence and surface approval and failure immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { thread, reads } = setup();
  thread.choose(session('one'), false);
  for (let seq = 1; seq <= 200; seq++) {
    thread.onEvent({ session_id: 'one', seq, type: seq % 2 ? 'message.delta' : 'tool.progress', payload: { text: 'a' } });
  }
  thread.onRequest({ id: 'request', method: 'approval', params: { session_id: 'one' } });
  reads[0].resolve({ ...snapshot('one'), running: true });
  await setImmediate();
  const { chat } = thread.snapshot();
  assert.equal(chat.stream, 'a'.repeat(100));
  assert.equal(chat.sequence, 200);
  assert.equal(chat.requests[0].id, 'request');
  const last = [];
  thread.subscribeProgress(chat, value => last.push(value));
  thread.onEvent({ session_id: 'one', seq: 201, type: 'message.delta', payload: { text: '!' } });
  thread.onEvent({ session_id: 'one', seq: 202, type: 'message.complete', payload: { error: 'Stopped' } });
  assert.equal(thread.snapshot().error, 'Stopped');
  assert.equal(thread.snapshot().chat.stream, 'a'.repeat(100) + '!');
  assert.equal(thread.snapshot().chat.requests.length, 0);
  t.mock.timers.tick(50);
  assert.deepEqual(last, []);
});

test('a small table survives completion, preview refresh and transcript replacement', async () => {
  const { thread, reads, list } = setup();
  thread.choose(session('one'), false);
  reads[0].resolve({ ...snapshot('one'), running: true });
  await setImmediate();
  const text = '| Name | Value |\n| --- | --- |\n| **Hello** | two |';
  const event = (seq, type, payload) => thread.onEvent({ session_id: 'one', seq, type, payload });
  event(1, 'message.delta', { text: text.slice(0, 24) });
  event(2, 'message.delta', { text: text.slice(24) });
  event(3, 'message.complete');
  assert.equal(thread.chat.stream, text);
  assert.equal(thread.chat.running, false);
  assert.equal(list.changes, 1);
  assert.equal(plainText(thread.chat.stream), 'Name Value Hello two');
  reads[1].resolve({ ...snapshot('one'), last_sequence: 3, display_messages: [{ role: 'assistant', display_content: text }] });
  await setImmediate();
  assert.equal(thread.chat.stream, '');
  const rows = transcriptRows(thread.chat.messages);
  assert.equal(rows.length, 1);
  assert.equal(parseBlocks(rows[0].text)[0].type, 'table');
});

test('a late resume detaches an abandoned chat but leaves a reopened one subscribed', async () => {
  const { thread, reads, detached } = setup();
  thread.choose(session('one'), false);
  thread.choose(session('two'), false);
  thread.choose(session('one'), false);
  reads[2].resolve({ ...snapshot('one'), info: { title: 'Latest' } });
  await setImmediate();
  reads[0].resolve(snapshot('one'));
  reads[1].resolve(snapshot('two'));
  await setImmediate();
  assert.equal(thread.chat.title, 'Latest');
  assert.deepEqual(detached, ['sub-two']);
});

test('on reconnect the replay joins buffered live text and requests exactly once', async () => {
  const { thread, client, reads, alerts } = setup();
  thread.choose(session('one'), false);
  reads[0].resolve({ ...snapshot('one'), running: true, replay_epoch: 'log' });
  await setImmediate();
  const delta = (seq, text) => ({
    session_id: 'one', type: 'message.delta', seq, execution_generation: 1, payload: { text },
  });
  thread.onEvent(delta(1, 'first '));
  thread.disconnect();
  thread.connect({ ...client });
  reads[1].resolve({ ...snapshot('one'), running: true, replay_epoch: 'log', last_sequence: 2 });
  await setImmediate();
  assert.equal(reads[2].method, 'session.events.since');
  assert.equal(reads[2].params.last_seen, 1);
  thread.onEvent(delta(2, 'overlap'));
  thread.onEvent(delta(3, 'third'));
  thread.onRequest({ id: 'q', method: 'approval', params: { session_id: 'one' } });
  reads[2].resolve({ events: [delta(2, 'second ')] });
  await setImmediate();
  assert.equal(thread.chat.stream, 'first second third');
  assert.equal(thread.chat.requests.length, 1);
  assert.deepEqual(alerts, [['one', 'approval']]);
  assert.equal(thread.attaching, false);
});

test('a background completion refreshes the list without replacing the visible reply', async () => {
  const { thread, reads, detached, alerts, list } = setup();
  thread.choose(session('one'), true);
  reads[0].resolve({ ...snapshot('one'), running: true });
  await setImmediate();
  thread.choose(session('two'), true);
  thread.onEvent({ session_id: 'one', type: 'message.complete', seq: 1 });
  reads[1].resolve(snapshot('two'));
  await setImmediate();
  assert.deepEqual(detached, ['sub-one']);
  assert.deepEqual(alerts, [['one', 'complete']]);
  assert.equal(list.changes, 1);
  assert.equal(thread.chat.id, 'two');
});

test('a failed read can be retried and an old socket cannot cancel the new read', async () => {
  const { thread, client, reads } = setup();
  thread.choose(session('one'), false);
  reads[0].reject(new Error('Temporary failure'));
  await setImmediate();
  assert.equal(thread.snapshot().threadError, 'Temporary failure');
  thread.retryThread();
  thread.disconnect();
  thread.connect({ ...client });
  reads[1].reject(new Error('Old socket closed'));
  await setImmediate();
  assert.equal(thread.attaching, true);
  assert.equal(thread.snapshot().threadError, '');
  reads[2].resolve(snapshot('one'));
  await setImmediate();
  assert.equal(thread.chat.id, 'one');
  assert.equal(thread.attaching, false);
});
