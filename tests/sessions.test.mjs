import assert from 'node:assert/strict';
import test from 'node:test';
import { cancelRequests, eventAction, replayText, snapshotThread } from '../src/sessionEvents.ts';
import { conversationRows, mergeSessionPage, readSessionPage } from '../src/sessionPicker.ts';

const thread = snapshotThread({
  session_id: 'live', stored_session_id: 'stored', subscription_id: 'sub',
  execution_generation: 3, replay_epoch: 'epoch', last_sequence: 8,
});
const delta = (seq, text) => ({ type: 'message.delta', payload: { text }, seq, execution_generation: 3 });

test('recover only the missing deltas through the current snapshot, including RPC envelopes', () => {
  const frames = [
    delta(1, 'seen'),
    { ...delta(2, 'other'), session_id: 'unrelated' },
    { ...delta(3, 'old'), execution_generation: 2 },
    { ...delta(4, 'expired'), replay_epoch: 'previous' },
    delta(5, 'first'),
    { params: delta(5, 'duplicate') },
    { params: { ...delta(8, ' second'), session_id: 'stored' } },
    delta(9, 'queued'),
  ];
  assert.equal(replayText(thread, frames, 1), 'first second');
});

test('ignore stale completions but reattach on a new replay epoch or a gap', () => {
  const completion = { type: 'message.complete', session_id: 'live', execution_generation: 3, seq: 9 };
  assert.equal(eventAction(thread, completion), 'apply');
  assert.equal(eventAction(thread, { ...completion, session_id: 'stored' }), 'apply');
  assert.equal(eventAction(thread, { ...completion, session_id: 'other' }), 'ignore');
  assert.equal(eventAction(thread, { ...completion, execution_generation: 2 }), 'ignore');
  assert.equal(eventAction(thread, { ...completion, seq: 8 }), 'ignore');
  assert.equal(eventAction(thread, { ...completion, replay_epoch: 'restarted', seq: 1 }), 'resync');
  assert.equal(eventAction(thread, { ...completion, type: 'session.replay_gap', seq: 1 }), 'resync');
  assert.throws(() => snapshotThread({}), /conversation ID/);
});

test('remove approvals by either their RPC ID or their request ID', () => {
  const a = { id: 'a', params: { request_id: 'request-a' } };
  const b = { id: 'b', params: {} };
  const c = { id: 'c', params: {} };
  assert.deepEqual(cancelRequests([a, b], { request_id: 'request-a' }), [b]);
  assert.deepEqual(cancelRequests([a, b, c], { request_ids: ['request-a', 'b'] }), [c]);
  assert.deepEqual(cancelRequests([a, b], {}), [a, b]);
});

test('live aliases cannot bring hidden, archived or background sessions back into the picker', () => {
  const stored = [
    { session_id: 'one', hidden: true, resolved_id: 'legacy' },
    { session_id: 'two', archived: true },
    { session_id: 'three', source: 'subagent' },
  ];
  const live = readSessionPage({ sessions: ['legacy', 'two', 'three', 'four'].map(id => ({ id, running: true })) });
  assert.deepEqual(conversationRows(stored, live.sessions, '').map(s => s.session_id), ['four']);
  assert.deepEqual(conversationRows(stored, live.sessions, 'not found'), []);
  assert.throws(() => readSessionPage({}), /conversation list/);
});

test('polling retains displaced rows and the cursor for the oldest loaded page', () => {
  const page = (ids, next_cursor) => readSessionPage({ sessions: ids.map(id => ({ id })), next_cursor });
  const first = page(['a', 'b'], 'second');
  const older = page(['b', 'c', 'd'], 'third');
  const loaded = mergeSessionPage(first, older, 'append');
  const fresh = page(['new', 'a'], 'second');
  const polled = mergeSessionPage(loaded, fresh, 'poll');
  assert.deepEqual(polled, page(['new', 'a', 'b', 'c', 'd'], 'third'));
  assert.deepEqual(mergeSessionPage(polled, first, 'replace'), first);
  const final = page(['a'], null);
  assert.deepEqual(mergeSessionPage(polled, final, 'poll'), final);
});
