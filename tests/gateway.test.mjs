import assert from 'node:assert/strict';
import test from 'node:test';
import { AccessDenied, Gateway, RpcError } from '../src/gateway.ts';

const connection = { url: 'https://example.org', token: 'sample-token' };

function setup(t) {
  const opened = Promise.withResolvers();
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      opened.resolve(this);
    }
    receive(frame) { this.onmessage({ data: JSON.stringify(frame) }); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
  };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ticket: 'one-time' }));
  const listener = { event: t.mock.fn(), request: t.mock.fn(), close: t.mock.fn() };
  const gateway = new Gateway(listener);
  t.after(() => {
    gateway.close();
    globalThis.WebSocket = original;
  });
  return { gateway, listener, fetch, opened: opened.promise };
}

test('send the deployment token only to the ticket endpoint and fall back on method-not-found', async t => {
  const { gateway, opened, fetch, listener } = setup(t);
  const connecting = gateway.connect(connection);
  const socket = await opened;
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, connection.url + '/api/webapp/socket-ticket?socket=gateway');
  assert.equal(options.headers.Authorization, 'Bearer sample-token');
  assert.equal(options.redirect, 'error');
  assert.equal(socket.url, 'wss://example.org/api/ws');
  assert.deepEqual(socket.protocols, ['hermes-gateway-v1', 'hermes-gateway-ticket.one-time']);
  assert.equal(socket.sent.length, 0);
  socket.receive({ method: 'event', params: { type: 'gateway.ready' } });
  await Promise.resolve();
  const hello = socket.sent[0];
  assert.equal(hello.method, 'client.hello');
  socket.receive({ id: hello.id, error: { code: -32601, message: 'No hello' } });
  await Promise.resolve();
  const fallback = socket.sent[1];
  assert.equal(fallback.method, 'client.capabilities');
  assert.deepEqual(fallback.params, hello.params.capabilities);
  socket.receive({ id: fallback.id, result: {} });
  await connecting;

  const request = { id: 'approval-1', method: 'approval', params: { session_id: 'one' } };
  socket.receive(request);
  assert.deepEqual(listener.request.mock.calls[0].arguments, [request]);
  const first = gateway.call('session.list', {});
  const second = gateway.call('model.options', {});
  socket.receive({ id: socket.sent[3].id, result: 'models' });
  socket.receive({ id: socket.sent[2].id, error: { code: 400, message: 'Bad query' } });
  await assert.rejects(first, e => e instanceof RpcError && e.code === 400);
  assert.equal(await second, 'models');

  const pending = gateway.call('session.list', {});
  socket.onerror();
  socket.onclose();
  await assert.rejects(pending, /closed/);
  assert.equal(listener.close.mock.callCount(), 1);
});

test('closing during the handshake settles even if the socket never fires onclose', { timeout: 1500 }, async t => {
  const { gateway, opened, listener } = setup(t);
  const connecting = gateway.connect(connection);
  const socket = await opened;
  gateway.close();
  await assert.rejects(connecting, /closed/);
  socket.receive({ method: 'event', params: { type: 'gateway.ready' } });
  assert.equal(listener.close.mock.callCount(), 0);
  assert.equal(listener.event.mock.callCount(), 0);
  assert.equal(socket.sent.length, 0);
});

test('distinguish a revoked pairing from a transport failure', async t => {
  const { gateway, fetch } = setup(t);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  await assert.rejects(gateway.connect({ ...connection, paired: true }), AccessDenied);
  assert.equal(fetch.mock.callCount(), 1);
});
