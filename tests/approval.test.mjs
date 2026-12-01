import test from 'node:test';
import assert from 'node:assert/strict';
import { ApprovedActions, approvalText } from '../bridge/approval.mjs';
import { READ_CAPABILITY } from '../companion/scopes.js';

function setup() {
  const calls = [];
  const bridge = { status: { connected: true, browser: { name: 'Test Chrome' } }, call: async (tool, args) => { calls.push({ tool, args }); return { content: [] }; } };
  return { gate: new ApprovedActions(bridge), bridge, calls };
}

function scopedSetup() {
  const setupResult = setup();
  const { gate, bridge, calls } = setupResult;
  bridge.status.capabilities = [READ_CAPABILITY];
  bridge.call = async (tool, args, options = {}) => {
    calls.push({ tool, args, options });
    return { content: [{ type: 'text', text: 'Scoped read result' }], ...(options.guard && { readScope: { kind: READ_CAPABILITY, origin: 'https://example.com' } }) };
  };
  gate.grantRead('https://example.com');
  return setupResult;
}

test('site read permission covers only read/find/screenshots and still requires interactive context', async () => {
  const { gate, calls } = scopedSetup();
  for (const tool of ['read', 'find', 'screenshot']) {
    const result = await gate.call(tool, { tabId: 7 }, { confirm: async () => { throw new Error('Unexpected prompt'); } });
    assert.equal(result.readScope.origin, 'https://example.com');
  }
  assert.ok(calls.every(call => call.options.guard.origins[0] === 'https://example.com'));
  await assert.rejects(gate.call('read', { tabId: 7 }), /interactive pi approval/);
  for (const tool of ['navigate', 'click', 'type', 'scroll', 'key', 'eval', 'tabs']) await assert.rejects(gate.call(tool, {}, { confirm: async () => false }), /denied/);
  assert.equal(calls.length, 3);
});

test('scope rejection falls back only to a real per-call decision; denial never returns page content', async () => {
  const { gate, bridge, calls } = scopedSetup();
  bridge.call = async (tool, args, options = {}) => {
    calls.push({ tool, args, options });
    return options.guard ? { is_error: true, error_code: 'READ_SCOPE_MISMATCH', content: [{ type: 'text', text: 'scope rejected' }] } : { content: [{ type: 'text', text: 'Manually approved read' }] };
  };
  let prompts = 0;
  const result = await gate.call('read', { tabId: 7 }, { confirm: async preview => { assert.match(preview, /guard rejected/); prompts++; return true; } });
  assert.match(result.content[0].text, /Manually approved/);
  assert.equal(prompts, 1);
  assert.equal(calls.length, 2);
  await assert.rejects(gate.call('read', { tabId: 7 }, { confirm: async () => false }), /denied/);
  assert.equal(calls.length, 3); // Third call was guard-only; no second requested read.
});

test('old companions cannot be given session grants and capability loss reverts to manual approval', async () => {
  const { gate, bridge, calls } = setup();
  assert.throws(() => gate.grantRead('https://example.com'), /Reload Pi Browser Companion/);
  bridge.status.capabilities = [READ_CAPABILITY];
  gate.grantRead('https://example.com');
  bridge.status.capabilities = [];
  await assert.rejects(gate.call('read', { tabId: 7 }, { confirm: async () => false }), /denied/);
  assert.deepEqual(calls, []);
});

test('read timeouts, unknown failures and missing scope attestations never trigger automatic retries', async () => {
  const { gate, bridge } = scopedSetup();
  let calls = 0;
  bridge.call = async () => { calls++; throw new Error('Timed out; action may still finish'); };
  await assert.rejects(gate.call('read', { tabId: 7 }, { confirm: async () => { throw new Error('No fallback prompt allowed'); } }), /Timed out/);
  assert.equal(calls, 1);
  bridge.call = async () => ({ content: [{ type: 'text', text: 'UNATTESTED DATA' }] });
  await assert.rejects(gate.call('read', { tabId: 7 }, { confirm: async () => true }), /Result withheld/);
  const failure = { is_error: true, error_code: 'UNKNOWN_ERROR', content: [{ type: 'text', text: 'failed' }] };
  bridge.call = async () => failure;
  assert.equal(await gate.call('read', { tabId: 7 }, { confirm: async () => { throw new Error('No fallback prompt allowed'); } }), failure);
});

test('revocation cancels grant-backed reads and stop clears every session grant', async () => {
  const { gate, bridge } = scopedSetup();
  let started;
  const visible = new Promise(resolve => { started = resolve; });
  bridge.call = async (_tool, _args, options) => new Promise((resolve, reject) => {
    started();
    options.signal.addEventListener('abort', () => reject(new Error('Read cancelled by revocation')), { once: true });
  });
  const read = gate.call('read', { tabId: 7 }, { confirm: async () => true });
  const rejected = assert.rejects(read, /revocation/);
  await visible;
  gate.revokeRead('https://example.com');
  await rejected;
  assert.deepEqual(gate.readOrigins, []);
  gate.grantRead('https://example.com');
  gate.stop();
  assert.deepEqual(gate.readOrigins, []);
  assert.throws(() => gate.grantRead('https://example.com'), /stopped/);
});

test('missing UI, denial and non-boolean acceptance never dispatch actions', async () => {
  const { gate, calls } = setup();
  await assert.rejects(gate.call('navigate', {}), /interactive pi approval/);
  for (const confirm of [async () => false, async () => 'yes', async () => { throw new Error('UI failed'); }]) {
    await assert.rejects(gate.call('navigate', {}, { confirm }), /denied|UI failed/);
  }
  assert.deepEqual(calls, []);
});

test('exact snapshot is shown and each sibling call needs its own approval', async () => {
  const { gate, calls } = setup();
  const args = { url: 'https://example.com' };
  let confirmations = 0;
  const confirm = async preview => { assert.match(preview, /example\.com/); confirmations++; args.url = 'https://changed.example'; return true; };
  await Promise.all([gate.call('navigate', args, { confirm }), gate.call('navigate', args, { confirm })]);
  assert.equal(confirmations, 2);
  assert.ok(calls.every(c => c.args.url === 'https://example.com'));
});

test('abort or shutdown during pending approval cannot dispatch after later acceptance', async () => {
  const { gate, calls } = setup();
  let accept, shown;
  const visible = new Promise(resolve => { shown = resolve; });
  const pending = gate.call('navigate', {}, { confirm: () => { shown(); return new Promise(resolve => { accept = resolve; }); } });
  const rejection = assert.rejects(pending, /cancelled/);
  await visible;
  gate.stop();
  await rejection;
  accept(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, []);
});

test('unpaired browser, oversized previews and Unicode spoofing are guarded', async () => {
  const { gate, bridge, calls } = setup();
  bridge.status.connected = false;
  await assert.rejects(gate.call('navigate', {}, { confirm: async () => true }), /not connected/);
  bridge.status.connected = true;
  await assert.rejects(gate.call('type', { text: 'x'.repeat(12001) }, { confirm: async () => true }), /too long/);
  assert.deepEqual(calls, []);
  assert.match(approvalText('eval', { expression: '\u202ehello' }), /\\u202e/);
  assert.match(approvalText('eval', {}), /signed-in session/);
});
