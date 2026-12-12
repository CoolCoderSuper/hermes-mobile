import assert from 'node:assert/strict';
import test from 'node:test';
import { Activity, retryDelay } from '../src/activity.ts';

function setup() {
  const events = [];
  const listening = [];
  const activity = new Activity((id, kind) => events.push([id, kind]), value => listening.push(value));
  return { activity, events, listening };
}

const first = { id: 'live', storedId: 'one', subscriptionId: 'a' };
const second = { id: 'new', storedId: 'two', subscriptionId: 'b' };

test('a reconnect retains approval deduplication and routes replies by stored ID', () => {
  const { activity, events, listening } = setup();
  const approval = { id: 'yes-no', method: 'approval', params: {} };
  activity.watch(first);
  activity.request('live', approval);
  activity.watch({ ...first, id: 'resumed', subscriptionId: 'c' });
  activity.request('resumed', approval);
  activity.finish('live', 'complete');
  assert.equal(activity.all().length, 1);
  activity.finish('resumed', 'complete');
  activity.finish('one', 'complete');
  assert.deepEqual(events, [['one', 'approval'], ['one', 'complete']]);
  assert.deepEqual(listening, [true, false]);
});

test('keep listening until the last running conversation finishes', () => {
  const { activity, events, listening } = setup();
  activity.watch(first);
  activity.watch(second);
  activity.request('unknown', { method: 'approval', id: 'x' });
  activity.request('two', { method: 'clarify', id: 'x' });
  activity.finish('one', 'failed');
  assert.deepEqual(listening, [true]);
  activity.clear();
  activity.finish('two', 'complete');
  assert.deepEqual(events, [['two', 'clarify'], ['one', 'failed']]);
  assert.deepEqual(listening, [true, false]);
});

test('space out retries and cap the wait at 30 seconds', () => {
  assert.deepEqual([0,1,2,3].map(n => retryDelay(n, 0)), [800,1600,3200,6400]);
  assert.equal(retryDelay(50, 1), 30_000);
});
