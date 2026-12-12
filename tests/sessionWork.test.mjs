import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionWork, unconfirmedSend } from '../src/sessionWork.ts';

const submission = { scope: 'phone-pairing', storedId: 'chat' };

test('a lost acknowledgement warns once and an old send cannot release the next operation', async () => {
  const work = new SessionWork();
  const send = work.begin();
  const response = Promise.withResolvers();
  send.submission = submission;
  const completion = response.promise.finally(() => work.finish(send));
  assert.equal(work.begin(), undefined);

  assert.equal(work.disconnect('phone-pairing', 'chat'), unconfirmedSend);
  assert.equal(work.disconnect('phone-pairing', 'chat'), undefined);
  const next = work.begin();
  response.reject(new Error('Connection closed.'));
  await assert.rejects(completion, /closed/);
  assert.equal(work.owns(send), false);
  assert.equal(work.owns(next), true);
  assert.equal(work.busy, true);
  assert.equal(work.finish(next), true);
  assert.equal(work.busy, false);
});

test('a disconnected upload or a completed submit needs no warning', () => {
  const work = new SessionWork();
  work.begin();

  assert.equal(work.disconnect('phone-pairing', 'chat'), undefined);
  const send = work.begin();
  send.submission = submission;
  work.finish(send);

  assert.equal(work.disconnect('phone-pairing', 'chat'), undefined);
});

test('a different conversation or pairing discards the interrupted send', () => {
  for (const [scope, storedId] of [['phone-pairing', 'other'], ['new-pairing', 'chat']]) {
    const work = new SessionWork();
    work.begin().submission = submission;

    assert.equal(work.disconnect(scope, storedId), undefined);
    assert.equal(work.disconnect('phone-pairing', 'chat'), undefined);
  }
});
