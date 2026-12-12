import assert from 'node:assert/strict';
import test from 'node:test';
import { applyChatEvent, restoreChat } from '../src/chatState.ts';
import { applyModelChange } from '../src/modelSettings.ts';

const snapshot = {
  session_id: 'active', stored_session_id: 'saved', subscription_id: 'phone',
  info: { title: 'First chat', model: 'small', reasoning_effort: 'low' },
  messages: [], running: false, revision: 2, execution_generation: 3, last_sequence: 10, replay_epoch: 'a',
};

test('a reply moves through tool work and streaming without rebuilding stored history', () => {
  const initial = restoreChat(snapshot).chat;
  const started = applyChatEvent(initial, { type: 'message.start', execution_generation: 4, seq: 11 }, 123).chat;
  const tool = applyChatEvent(started, { type: 'tool.start', payload: { name: 'read' }, seq: 12 }).chat;
  assert.equal(tool.activity, 'Running read');
  const reply = applyChatEvent(tool, { type: 'message.delta', payload: { text: 'Hello' }, seq: 13 }).chat;
  assert.equal(reply.stream, 'Hello');
  assert.equal(reply.replyStartedAt, 123);
  assert.equal(reply.activity, '');
  assert.equal(reply.messages, initial.messages);
  assert.equal(initial.running, false);
  const done = applyChatEvent(reply, { type: 'message.complete', payload: { error: 'Stopped' }, seq: 14 });
  assert.equal(done.chat.running, false);
  assert.equal(done.error, 'Stopped');
});

test('reconnect keeps a partial reply only in the same run and replay log', () => {
  const running = { ...snapshot, running: true };
  const previous = { ...restoreChat(running).chat, stream: 'First half' };
  const resumed = restoreChat({ ...running, last_sequence: 12 }, previous);
  assert.equal(resumed.chat.stream, 'First half');
  assert.equal(resumed.lastSeen, 10);
  for (const change of [{ replay_epoch: 'b' }, { execution_generation: 4 }, { last_sequence: 8 }, { running: false }]) {
    const restored = restoreChat({ ...running, ...change }, previous);
    assert.equal(restored.chat.stream, '');
    assert.equal(restored.lastSeen, 0);
  }
});

test('a stale model response cannot overwrite a newer revision or skip confirmation', () => {
  const original = restoreChat(snapshot).chat;
  const latest = { ...original, model: 'large', revision: 4 };
  const change = { operation: 'model', payload: { model: 'medium', provider: 'local' } };
  assert.equal(applyModelChange(latest, original, change, { revision: 3 }), latest);
  assert.equal(applyModelChange(latest, original, change, { confirm: 'required' }), latest);
  assert.equal(applyModelChange(latest, original, change, { revision: 5 }).model, 'medium');
});

test('deferring an effort change preserves the current turn, including a reset to profile defaults', () => {
  const original = restoreChat(snapshot).chat;
  const reset = { operation: 'reasoning', payload: { effort: null } };
  const queued = applyModelChange(original, original, reset, { status: 'deferred' });
  assert.equal(queued.effort, 'low');
  assert.equal(queued.nextEffort, null);
  const applied = applyModelChange(queued, queued, reset, {});
  assert.equal(applied.effort, null);
  assert.equal(applied.nextEffort, undefined);
});
