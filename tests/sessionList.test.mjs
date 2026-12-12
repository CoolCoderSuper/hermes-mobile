import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionList } from '../src/sessionList.ts';

function client() {
  const pending = [];
  return {
    pending,
    call(method, params) {
      assert.equal(method, 'session.list');
      const { resolve, promise } = Promise.withResolvers();
      pending.push({ ...params, respond: id => resolve({ sessions: [{ session_id: id, title: id }] }) });
      return promise;
    },
  };
}

test('late live and stored pages from a previous search cannot replace current results', async () => {
  const list = new SessionList();
  const gateway = client();
  list.connect(gateway);
  const refresh = list.refresh({ search: 'new' });
  const [oldLive, oldStored, newLive, newStored] = gateway.pending;
  assert.equal(newStored.query, 'new');
  newLive.respond('new');
  newStored.respond('new');
  await refresh;
  oldStored.respond('old');
  oldLive.respond('new but stale');
  await Promise.resolve();
  assert.deepEqual(list.snapshot().sessions.map(s => s.title), ['new']);
  assert.equal(list.snapshot().listBusy, false);
});

test('a disconnected socket cannot publish stale pages after reconnect', async () => {
  const list = new SessionList();
  const old = client();
  const next = client();
  list.connect(old);
  list.disconnect();
  list.connect(next);
  old.pending.forEach(request => request.respond('old'));
  await Promise.resolve();
  assert.deepEqual(list.snapshot().sessions, []);
  assert.equal(list.snapshot().listBusy, true);
  next.pending.forEach(request => request.respond('new'));
  await Promise.resolve();
  assert.equal(list.snapshot().sessions[0].title, 'new');
});

test('a burst of session changes schedules only one follow-up refresh', async () => {
  const list = new SessionList();
  const gateway = client();
  list.connect(gateway);
  for (let i = 0; i < 8; i++) list.changed();
  assert.equal(gateway.pending.length, 2);
  gateway.pending.forEach(request => request.respond('old'));
  await Promise.resolve();
  assert.deepEqual(gateway.pending.map(request => request.scope), ['live', 'stored', 'live', 'stored']);
});
