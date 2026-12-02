import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { ApprovedActions } from '../bridge/approval.mjs';
import { BrowserEngine } from '../companion/engine.js';
import { BROWSE_CAPABILITY, READ_CAPABILITY, policyGuard } from '../companion/scopes.js';

const origin = 'https://example.com';
const guard = { kind: BROWSE_CAPABILITY, origins: [origin] };
const noPrompt = async () => { throw new Error('Unexpected prompt/replay'); };
function host() {
  const calls = [];
  const bridge = { status: { connected: true, capabilities: [READ_CAPABILITY, BROWSE_CAPABILITY] }, call: async (tool, args, options) => {
    calls.push({ tool, args, options });
    return { content: [], ...(options.guard && { [options.guard.kind === READ_CAPABILITY ? 'readScope' : 'browseScope']: { kind: options.guard.kind, origin } }) };
  } };
  const gate = new ApprovedActions(bridge); gate.grantBrowse(origin);
  return { bridge, gate, calls };
}
function companion() {
  const calls = [], data = { owned: { sessionId: 'ours', groupId: 5, tabIds: [7] } };
  const tab = { id: 7, groupId: 5, windowId: 8, url: origin + '/', status: 'complete' };
  const api = {
    storage: { session: { get: async () => data, set: async patch => Object.assign(data, patch) } },
    tabs: { get: async () => ({ ...tab }), update: async (id, args) => { calls.push(['navigate', id]); tab.url = args.url; } },
    windows: { update: async () => {} },
    scripting: { executeScript: async () => [] },
    debugger: { attach: async () => {}, detach: async () => calls.push(['detach']), sendCommand: async (_target, command) => {
      calls.push([command]);
      if (command === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame', loaderId: 'loader', url: tab.url } } };
      return { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } };
    } },
  };
  const engine = new BrowserEngine(api);
  engine.safety = async () => ({ safe: true, url: tab.url });
  const execute = (tool, args = {}) => engine.execute({ sessionId: 'ours', tool, args: { tabId: 7, ...args }, guard });
  return { engine, api, tab, data, calls, execute };
}

test('browse grants cover existing-tab navigation, scrolling and reads but never new tabs or interaction tools', async () => {
  const { gate, calls } = host();
  await gate.call('navigate', { tabId: 7, url: origin + '/next' }, { confirm: noPrompt });
  await gate.call('scroll', { tabId: 7, deltaY: 100 }, { confirm: noPrompt });
  await gate.call('read', { tabId: 7 }, { confirm: noPrompt });
  assert.deepEqual(calls[0].options.guard, guard);
  assert.equal(calls[2].options.guard.kind, READ_CAPABILITY);
  for (const [tool, args] of [['navigate', { url: origin }], ['navigate', { tabId: 7, url: 'https://other.example' }], ...['click', 'type', 'key', 'eval', 'tabs'].map(tool => [tool, {}])]) await assert.rejects(gate.call(tool, args, { confirm: async () => false }), /denied/);
  assert.equal(calls.length, 3);
  await assert.rejects(gate.call('scroll', { tabId: 7, deltaY: 100 }), /interactive/);
});

test('read and browse grants combine without widening other tools; each grant kind revokes independently', async () => {
  const { gate, calls } = host();
  gate.grantRead('https://read.example');
  await gate.call('read', { tabId: 7 }, { confirm: noPrompt });
  assert.deepEqual(calls[0].options.guard.origins, [origin, 'https://read.example']);
  gate.revokeRead();
  assert.deepEqual(gate.browseOrigins, [origin]);
  await gate.call('read', { tabId: 7 }, { confirm: noPrompt });
  gate.revokeBrowse();
  await assert.rejects(gate.call('read', { tabId: 7 }, { confirm: async () => false }), /denied/);
  gate.grantBrowse(origin); gate.stop();
  assert.deepEqual(gate.browseOrigins, []);
});

test('only PRE-operation browse rejection permits a separate approval; post-action failures never replay navigation or scroll', async () => {
  for (const tool of ['navigate', 'scroll']) {
    const { gate, bridge } = host(); let calls = 0, prompts = 0;
    const args = { tabId: 7, url: origin + '/next', deltaY: 100 };
    bridge.call = async (_tool, _args, options) => { calls++; return options.guard ? { is_error: true, error_code: 'BROWSE_SCOPE_MISMATCH', content: [] } : { content: [] }; };
    await gate.call(tool, args, { confirm: async () => { prompts++; return true; } });
    assert.equal(calls, 2); assert.equal(prompts, 1);
    for (const code of ['BROWSE_STATE_CHANGED', 'READ_SCOPE_MISMATCH', 'UNKNOWN_ERROR']) {
      calls = 0;
      bridge.call = async () => { calls++; return { is_error: true, error_code: code, content: [] }; };
      assert.equal((await gate.call(tool, args, { confirm: noPrompt })).error_code, code);
      assert.equal(calls, 1);
    }
    bridge.call = async () => { throw new Error('Timed out'); };
    await assert.rejects(gate.call(tool, args, { confirm: noPrompt }), /Timed out/);
    bridge.call = async () => ({ content: [] });
    await assert.rejects(gate.call(tool, args, { confirm: noPrompt }), /Result withheld/);
  }
});

test('browse revocation cancels in-flight permission-backed actions; capability downgrade cannot auto-dispatch', async () => {
  const { gate, bridge, calls } = host();
  let started; const ready = new Promise(resolve => { started = resolve; });
  bridge.call = async (_tool, _args, { signal }) => new Promise((_resolve, reject) => { started(); signal.addEventListener('abort', () => reject(new Error('revoked')), { once: true }); });
  const pending = gate.call('scroll', { tabId: 7, deltaY: 100 }, { confirm: noPrompt });
  const rejected = assert.rejects(pending, /revoked/);
  await ready; gate.revokeBrowse(); await rejected;
  gate.grantBrowse(origin); bridge.status.capabilities = [];
  await assert.rejects(gate.call('navigate', { tabId: 7, url: origin }, { confirm: async () => false }), /denied/);
  assert.deepEqual(calls, []);
});

test('combined site grants are bounded and browse guards reject writes/unknown policy fields', () => {
  const { gate } = host();
  for (let i = 0; i < 31; i++) gate.grantRead(`https://site${i}.example`);
  assert.throws(() => gate.grantBrowse('https://extra.example'), /32/);
  gate.grantRead(origin); // Same origin is not an extra slot.
  for (const tool of ['tabs', 'click', 'type', 'key', 'eval', 'cleanup_safe']) assert.throws(() => policyGuard(tool, guard), { code: 'READ_GUARD_INVALID' });
  assert.throws(() => policyGuard('navigate', { ...guard, allowAll: true }), { code: 'READ_GUARD_INVALID' });
});

test('guarded navigation checks destination/current/pending origin and keep/safety state BEFORE navigation', async () => {
  const { execute, tab, data, calls, engine } = companion();
  for (const args of [{ url: 'https://outside.example' }, { url: origin, tabId: undefined }]) await assert.rejects(execute('navigate', args), { code: 'BROWSE_SCOPE_MISMATCH' });
  tab.pendingUrl = 'https://outside.example';
  await assert.rejects(execute('navigate', { url: origin }), { code: 'BROWSE_SCOPE_MISMATCH' });
  delete tab.pendingUrl; data.owned.keptTabIds = [7];
  await assert.rejects(execute('navigate', { url: origin }), { code: 'BROWSE_SCOPE_MISMATCH' });
  data.owned.keptTabIds = []; engine.safety = async () => ({ safe: false });
  await assert.rejects(execute('navigate', { url: origin }), { code: 'BROWSE_SCOPE_MISMATCH' });
  engine.safety = async () => ({ safe: true, url: 'https://outside.example' });
  await assert.rejects(execute('navigate', { url: origin }), { code: 'BROWSE_SCOPE_MISMATCH' });
  assert.deepEqual(calls, []);
});

test('same-origin navigation attests scope; a redirected navigation fails AFTER one update and is not safe to replay', async () => {
  const { execute, tab, api, calls } = companion();
  const result = await execute('navigate', { url: origin + '/next', keepOpen: true });
  assert.deepEqual(result.browseScope, { kind: BROWSE_CAPABILITY, origin });
  // Explicit protection is irreversible through keepOpen=false.
  await assert.rejects(execute('navigate', { url: origin, keepOpen: false }), { code: 'BROWSE_SCOPE_MISMATCH' });
  const second = companion();
  second.api.tabs.update = async () => { second.calls.push(['navigate']); second.tab.url = 'https://outside.example/private'; };
  await assert.rejects(second.execute('navigate', { url: origin + '/redirect' }), { code: 'BROWSE_STATE_CHANGED' });
  assert.equal(second.calls.filter(call => call[0] === 'navigate').length, 1);
  assert.equal(calls.filter(call => call[0] === 'navigate').length, 1);
});

test('scoped scroll checks inside the actual isolated document; post-scroll origin changes never become safe-to-replay errors', async () => {
  for (const change of ['none', 'pre-document', 'post-document', 'late-tab']) {
    const { api, execute, tab, calls } = companion();
    api.scripting.executeScript = async request => {
      if (request.files) return [];
      const location = { origin: change === 'pre-document' ? 'https://outside.example' : origin };
      const context = { location, input: request.args, __piBrowserDom: { run: () => {
        calls.push(['scroll']);
        if (change === 'post-document') location.origin = 'https://outside.example';
        if (change === 'late-tab') tab.url = 'https://outside.example';
        return { scrolled: true };
      } } };
      return [{ frameId: 0, result: runInNewContext(`(${request.func.toString()})(...input)`, context) }];
    };
    if (change === 'none') assert.deepEqual((await execute('scroll', { deltaY: 100 })).browseScope, { kind: BROWSE_CAPABILITY, origin });
    else await assert.rejects(execute('scroll', { deltaY: 100 }), { code: change === 'pre-document' ? 'BROWSE_SCOPE_MISMATCH' : 'BROWSE_STATE_CHANGED' });
    assert.equal(calls.filter(call => call[0] === 'scroll').length, change === 'pre-document' ? 0 : 1);
    assert.equal(calls.some(call => call[0] === 'Input.dispatchMouseEvent'), false);
  }
});
