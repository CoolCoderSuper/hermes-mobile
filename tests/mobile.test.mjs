import assert from 'node:assert/strict';
import test from 'node:test';
import { isPairingCode, pairPhone, readPairingCode, sameGateway } from '../src/pairing.ts';
import { conversationRows } from '../src/sessionPicker.ts';

const url = 'https://example.org';
const code = 'a'.repeat(43);
const token = 'b'.repeat(43);
const qr = (override = {}) => 'hermes-mobile:' + JSON.stringify({
  version: 2, url, code, expiresAt: Date.now() + 180_000, ...override,
});

test('ignore unrelated QR codes without leaving the scanner', () => {
  assert.equal(isPairingCode('exp://localhost:8081'), false);
  assert.equal(isPairingCode(qr()), true);
});

test('QR credential rotation preserves the pairing, changing PC or manual credentials does not', () => {
  const previous = { url, token, paired: true };
  assert.equal(sameGateway(previous, { ...previous, token: code }), true);
  assert.equal(sameGateway(previous, { ...previous, url: 'https://other.example.org' }), false);
  assert.equal(sameGateway(previous, { url, token }), false);
  assert.equal(sameGateway({ url, token }, { url, token: code }), false);
  assert.equal(sameGateway({ url, token }, { url, token }), true);
  assert.equal(sameGateway(previous, null), false);
});

test('require an HTTPS origin and a current v2 code', () => {
  assert.deepEqual(readPairingCode(qr()), { url, code });
  for (const input of ['hello', 'hermes-mobile:invalid', qr({ version: 1, token }), qr({ code: 'x' }),
    qr({ expiresAt: 0 }), qr({ url: 'http://example.org' }), qr({ url: url + '/path' }),
    qr({ url: 'https://user:password@example.org' }), qr({ url: url + '?a=b' })]) {
    assert.throws(() => readPairingCode(input));
  }
});

test('exchange a code for a separate phone credential', async t => {
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(endpoint, url + '/pair');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer ' + code);
    assert.equal(options.redirect, 'error');
    return Response.json({ token });
  });
  assert.deepEqual(await pairPhone(qr(), 'android'), { url, token, paired: true });
});

test('reject used codes and invalid credentials', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  await assert.rejects(pairPhone(qr(), 'android'), /expired/);
  request.mock.mockImplementation(async () => Response.json({ token: 'short' }));
  await assert.rejects(pairPhone(qr(), 'ios'));
});

test('merge a resumed thread with its original and keep background sessions out', () => {
  const original = { session_id: 'one', title: 'Original', resolved_id: 'two', message_count: 2 };
  const resumed = { session_id: 'two', running: true };
  const worker = { session_id: 'three', source: 'cron', running: true };
  const empty = { session_id: 'four', message_count: 0 };
  assert.deepEqual(conversationRows([original, worker, empty], [resumed, worker], ''),
    [{ ...original, running: true }]);
});
