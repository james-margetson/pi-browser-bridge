import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { LocalBridge } from '../bridge/server.mjs';
import { EXTENSION_ID } from '../bridge/identity.mjs';
import { READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY } from '../companion/scopes.js';

async function setup(t) {
  const bridge = new LocalBridge({ pollMs: 200 });
  await bridge.start();
  t.after(() => bridge.stop());
  const invite = bridge.invitation();
  const headers = { Origin: `chrome-extension://${EXTENSION_ID}`, Authorization: `Bearer ${invite.token}`, 'Content-Type': 'application/json', 'X-Pi-Client': 'test-client' };
  const request = (path, body = {}, override = {}) => fetch(invite.url + path, { method: 'POST', headers: { ...headers, ...override }, body: JSON.stringify(body) });
  const hello = (clientId = 'test-client', capabilities = []) => request('/hello', { version: 1, clientId, sessionId: invite.sessionId, capabilities, name: 'Test Chrome' });
  const connect = async () => { assert.equal((await hello()).status, 200); assert.equal((await request('/poll')).status, 200); };
  return { bridge, invite, headers, request, hello, connect };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

test('loopback binding, origin pin and random secret are all enforced', async t => {
  const { bridge, invite, request } = await setup(t);
  assert.equal(bridge.server.address().address, '127.0.0.1');
  assert.match(invite.token, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(bridge.status).includes(invite.token), false);
  assert.equal((await request('/hello', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('/hello', {}, { Origin: '' })).status, 403);
  assert.equal((await request('/hello', {}, { Authorization: 'Bearer wrong' })).status, 401);
  const rejectedHost = await new Promise((resolve, reject) => {
    const req = httpRequest(invite.url + '/hello', { method: 'POST', headers: { Host: 'evil.example', Origin: `chrome-extension://${EXTENSION_ID}` } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end('{}');
  });
  assert.equal(rejectedHost, 403);
});

test('preflight accepts only the exact companion and explicit headers', async t => {
  const { invite, headers } = await setup(t);
  const options = extra => fetch(invite.url + '/poll', { method: 'OPTIONS', headers: { Origin: headers.Origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type,x-pi-client', ...extra } });
  assert.equal((await options({})).status, 200);
  assert.equal((await options({ 'Access-Control-Request-Headers': 'x-unknown' })).status, 403);
  assert.equal((await options({ Origin: 'https://evil.example' })).status, 403);
  assert.equal((await options({ 'Access-Control-Request-Method': 'GET' })).status, 403);
});

test('one explicit browser pairing, handshake validation, and token rotation', async t => {
  const { bridge, invite, request, hello, connect } = await setup(t);
  assert.equal((await request('/hello', { version: 2 })).status, 400);
  await connect();
  assert.equal(bridge.status.connected, true);
  assert.equal((await hello('other-browser')).status, 409);
  const oldSession = invite.sessionId;
  bridge.resetPairing();
  assert.equal(bridge.status.connected, false);
  assert.notEqual(bridge.invitation().sessionId, oldSession);
  assert.notEqual(bridge.invitation().token, invite.token);
  assert.equal((await hello()).status, 401);
});

test('dispatch snapshots arguments and results cannot resolve an undispatched job', async t => {
  const { bridge, request, connect } = await setup(t);
  await connect();
  const input = { url: 'https://example.com' };
  const result = bridge.call('navigate', input);
  input.url = 'https://changed.example';
  const { job } = await (await request('/poll')).json();
  assert.equal(job.args.url, 'https://example.com');
  const output = { content: [{ type: 'text', text: 'navigated' }] };
  assert.equal((await request('/result', { id: 'wrong-id', result: output })).status, 409);
  assert.equal((await request('/result', { id: job.id, result: output })).status, 200);
  assert.deepEqual(await result, output);
  assert.equal((await request('/result', { id: job.id, result: output })).status, 200);
  assert.equal(bridge.pending.size, 0);
});

test('queued cancellation removes the action and dispatched timeouts are never replayed', async t => {
  const { bridge, request, connect } = await setup(t);
  await connect();
  const signal = new AbortController();
  const queued = bridge.call('tabs', { action: 'new' }, { signal: signal.signal });
  const rejected = assert.rejects(queued, /before dispatch/);
  signal.abort();
  await rejected;
  assert.equal((await (await request('/poll')).json()).job, null);
  const timeout = bridge.call('tabs', { action: 'new' }, { timeoutMs: 150 });
  const timedOut = assert.rejects(timeout, /not retried/);
  const { job } = await (await request('/poll')).json();
  assert.equal(job.tool, 'tabs');
  await timedOut;
  assert.equal((await (await request('/poll')).json()).job, null);
  assert.equal((await request('/result', { id: job.id, result: { content: [] } })).status, 409);
});

test('waiting poll wakes once, competing polls fail, and shutdown rejects pending calls', async t => {
  const { bridge, request, connect } = await setup(t);
  await connect();
  const poll = request('/poll');
  while (!bridge.waiter) await tick();
  assert.equal((await request('/poll')).status, 409);
  const pending = bridge.call('tabs', { action: 'new' });
  const rejected = assert.rejects(pending, /Bridge stopped/);
  const { job } = await (await poll).json();
  assert.ok(job.id);
  await bridge.stop();
  await rejected;
  assert.equal(bridge.pending.size, 0);
  assert.equal(bridge.status.connected, false);
});

test('guarded dispatch requires negotiated capabilities and snapshots host-generated scope separately from model args', async t => {
  const { bridge, request, hello, connect } = await setup(t);
  await connect();
  const guard = { kind: READ_CAPABILITY, origins: ['https://example.com'] };
  await assert.rejects(bridge.call('read', { tabId: 7 }, { guard }), /does not support scoped reads/);
  await hello('test-client', [READ_CAPABILITY]);
  await request('/poll');
  const pending = bridge.call('read', { tabId: 7, guard: { origins: ['https://evil.example'] } }, { guard });
  guard.origins[0] = 'https://changed.example';
  const { job } = await (await request('/poll')).json();
  assert.deepEqual(job.guard.origins, ['https://example.com']);
  assert.deepEqual(job.args.guard.origins, ['https://evil.example']); // Never promoted into host policy.
  await request('/result', { id: job.id, result: { content: [], readScope: { kind: READ_CAPABILITY, origin: 'https://example.com' } } });
  await pending;
  await assert.rejects(bridge.call('eval', {}, { guard }), { code: 'READ_GUARD_INVALID' });
});

test('capability downgrade rejects queued scoped reads before delivery', async t => {
  const { bridge, request, hello } = await setup(t);
  await hello('test-client', [READ_CAPABILITY]);
  await request('/poll');
  const pending = bridge.call('read', { tabId: 7 }, { guard: { kind: READ_CAPABILITY, origins: ['https://example.com'] } });
  const rejected = assert.rejects(pending, /lost scoped-read support/);
  await hello('test-client', []);
  assert.equal((await (await request('/poll')).json()).job, null);
  await rejected;
  assert.equal(bridge.pending.size, 0);
});

test('safe cleanup requires an explicit host-only call, negotiated capability, and no model arguments', async t => {
  const { bridge, request, hello, connect } = await setup(t);
  await connect();
  await assert.rejects(bridge.call('cleanup_safe', {}), /Unknown browser tool/);
  await assert.rejects(bridge.call('cleanup_safe', { enabled: true }, { hostOnly: true }), /Unknown browser tool/);
  await assert.rejects(bridge.call('cleanup_safe', {}, { hostOnly: true }), /does not support safe exit cleanup/);
  await hello('test-client', [SAFE_CLEANUP_CAPABILITY]); await request('/poll');
  const pending = bridge.call('cleanup_safe', {}, { hostOnly: true });
  const { job } = await (await request('/poll')).json();
  assert.equal(job.tool, 'cleanup_safe'); assert.deepEqual(job.args, {});
  await request('/result', { id: job.id, result: { content: [] } }); await pending;
});

test('browse/cleanup capability downgrades reject queued work without delivering or replaying it', async t => {
  const { bridge, request, hello } = await setup(t);
  for (const capability of [BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY]) {
    await hello('test-client', [capability]); await request('/poll');
    const pending = capability === BROWSE_CAPABILITY
      ? bridge.call('navigate', { tabId: 7, url: 'https://example.com' }, { guard: { kind: capability, origins: ['https://example.com'] } })
      : bridge.call('cleanup_safe', {}, { hostOnly: true });
    const rejected = assert.rejects(pending, /required capability/);
    await hello('test-client', []);
    assert.equal((await (await request('/poll')).json()).job, null); await rejected;
  }
});

test('no remote tool injection route, malformed JSON and unknown tools fail closed', async t => {
  const { bridge, invite, headers, request, connect } = await setup(t);
  await connect();
  assert.equal((await request('/call', { tool: 'eval' })).status, 404);
  assert.equal((await fetch(invite.url + '/result', { method: 'POST', headers, body: '{broken' })).status, 400);
  assert.equal((await request('/result', {}, { 'X-Pi-Client': 'not-paired' })).status, 403);
  await assert.rejects(bridge.call('not-a-tool', {}), /Unknown browser tool/);
});
