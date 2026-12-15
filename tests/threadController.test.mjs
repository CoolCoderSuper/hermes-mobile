import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Activity } from '../src/activity.ts';
import { ThreadController } from '../src/threadController.ts';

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
