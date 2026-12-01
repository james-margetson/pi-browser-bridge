import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { READ_CAPABILITY } from '../companion/scopes.js';
import { BrowserEngine, validUrl } from '../companion/engine.js';
import { EXTENSION_ID } from '../bridge/identity.mjs';
import { VERSION } from '../bridge/build-info.mjs';

function setup() {
  const calls = [];
  const data = { owned: { sessionId: 'our-session', groupId: 5, tabIds: [7] } };
  const tab = { id: 7, groupId: 5, windowId: 8, url: 'https://example.com', status: 'complete' };
  const api = {
    storage: { session: { get: async () => data, set: async patch => Object.assign(data, patch) } },
    tabs: { get: async id => ({ ...tab, id }), remove: async id => calls.push(['remove', id]), update: async (...args) => calls.push(['update', ...args]) },
    windows: { update: async (...args) => calls.push(['window', ...args]) },
    debugger: { attach: async target => calls.push(['attach', target.tabId]), detach: async target => calls.push(['detach', target.tabId]), sendCommand: async (_target, command) => { calls.push([command]); return { data: 'base64-image' }; } },
    scripting: { executeScript: async () => { throw new Error('unexpected DOM injection'); } },
  };
  return { engine: new BrowserEngine(api), calls, data, tab, api };
}

test('independently generated public key pins the companion identity', () => {
  const manifest = JSON.parse(readFileSync(new URL('../companion/manifest.json', import.meta.url)));
  const id = [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16)].map(b => String.fromCharCode(97 + (b >> 4), 97 + (b & 15))).join('');
  assert.equal(id, EXTENSION_ID);
  assert.equal(manifest.background.service_worker, 'worker.js');
  assert.equal(manifest.version, VERSION);
  assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version, VERSION);
  assert.equal(manifest.externally_connectable, undefined);
});

test('URL guard rejects privileged schemes and embedded credentials', () => {
  for (const url of ['chrome://settings', 'file:///tmp/private', 'javascript:alert(1)', 'https://user:secret@example.com']) assert.throws(() => validUrl(url));
  assert.equal(validUrl('https://example.com'), 'https://example.com/');
});

test('unowned, previous-session and moved-out tabs cannot be read, captured, or closed', async () => {
  const { engine, calls, tab } = setup();
  for (const tool of ['read', 'screenshot']) await assert.rejects(engine.execute({ sessionId: 'our-session', tool, args: { tabId: 99 } }), /not created/);
  await assert.rejects(engine.execute({ sessionId: 'other-session', tool: 'tabs', args: { action: 'close', tabId: 7 } }), /not created/);
  tab.groupId = 99;
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'read', args: { tabId: 7 } }), /moved out/);
  assert.deepEqual(calls, []);
});

test('screenshot attaches only to its owned target and always detaches', async () => {
  const { engine, calls } = setup();
  const result = await engine.execute({ sessionId: 'our-session', tool: 'screenshot', args: { tabId: 7 } });
  assert.equal(result.content[0].type, 'image');
  assert.deepEqual(calls, [['attach', 7], ['Page.captureScreenshot'], ['detach', 7]]);
});

test('debugger failure still detaches and unsupported browser-wide keys are rejected', async () => {
  const { engine, calls, api } = setup();
  api.debugger.sendCommand = async () => { throw new Error('CDP failed'); };
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'screenshot', args: { tabId: 7 } }), /CDP failed/);
  assert.deepEqual(calls, [['attach', 7], ['detach', 7]]);
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'key', args: { tabId: 7, key: 'Ctrl+L' } }), /Unsupported key/);
});

test('DOM errors are explicitly propagated before any input is dispatched', async () => {
  const { engine, calls, api } = setup();
  api.scripting.executeScript = async request => request.files ? [] : [{ frameId: 0, result: { ok: false, error: 'Element reference is stale' } }];
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'click', args: { tabId: 7, ref: 'old-ref' } }), /stale/);
  assert.deepEqual(calls, []);
});

const guard = { kind: READ_CAPABILITY, origins: ['https://example.com'] };

test('scoped reads reject mismatched/pending origins and guarded writes before any page operation', async () => {
  const { engine, calls, tab } = setup();
  for (const bad of ['http://example.com', 'https://sub.example.com', 'https://example.com:444', 'https://evil.example']) {
    tab.url = bad;
    await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'read', args: { tabId: 7 }, guard }), { code: 'READ_SCOPE_MISMATCH' });
  }
  tab.url = 'https://example.com';
  tab.pendingUrl = 'https://outside.example';
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'screenshot', args: { tabId: 7 }, guard }), { code: 'READ_SCOPE_MISMATCH' });
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'tabs', args: { action: 'close', tabId: 7 }, guard }), { code: 'READ_GUARD_INVALID' });
  assert.deepEqual(calls, []);
});

test('document-local scope check catches navigation between tabs.get and script injection', async () => {
  const { engine, api, calls } = setup();
  let pageReads = 0;
  api.scripting.executeScript = async request => {
    if (request.files) return [];
    const context = { location: { origin: 'https://outside.example' }, __piBrowserDom: { run: () => { pageReads++; return 'SECRET'; } } };
    return [{ frameId: 0, result: runInNewContext(`(${request.func.toString()})(...input)`, { ...context, input: request.args }) }];
  };
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'read', args: { tabId: 7 }, guard }), { code: 'READ_SCOPE_MISMATCH' });
  assert.equal(pageReads, 0);
  assert.deepEqual(calls, []);
});

test('scoped DOM results require an in-document origin and an owned-tab post-check', async () => {
  const { engine, api, tab } = setup();
  api.scripting.executeScript = async request => request.files ? [] : [{ frameId: 0, result: { ok: true, value: { text: 'Allowed data' }, origin: 'https://example.com' } }];
  const result = await engine.execute({ sessionId: 'our-session', tool: 'read', args: { tabId: 7 }, guard });
  assert.deepEqual(result.readScope, { kind: READ_CAPABILITY, origin: 'https://example.com' });
  api.scripting.executeScript = async request => {
    if (request.files) return [];
    tab.url = 'https://outside.example';
    return [{ frameId: 0, result: { ok: true, value: { text: 'MUST NOT BE RETURNED' }, origin: 'https://example.com' } }];
  };
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'read', args: { tabId: 7 }, guard }), { code: 'READ_SCOPE_MISMATCH' });
});

test('scoped screenshot checks document loaders and rejects A-to-B-to-A navigation without returning the image', async () => {
  const { engine, api, calls } = setup();
  let frameReads = 0;
  api.debugger.sendCommand = async (_target, command) => {
    calls.push([command]);
    if (command === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: ++frameReads === 1 ? 'initial' : 'changed-after-navigation', url: 'https://example.com' } } };
    return { data: 'MUST NOT BE RETURNED' };
  };
  await assert.rejects(engine.execute({ sessionId: 'our-session', tool: 'screenshot', args: { tabId: 7 }, guard }), { code: 'READ_SCOPE_MISMATCH' });
  assert.deepEqual(calls.at(-1), ['detach', 7]);
});

test('stable scoped screenshots carry an exact-origin attestation', async () => {
  const { engine, api } = setup();
  api.debugger.sendCommand = async (_target, command) => command === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main', loaderId: 'stable', url: 'https://example.com/page' } } } : { data: 'image' };
  const result = await engine.execute({ sessionId: 'our-session', tool: 'screenshot', args: { tabId: 7 }, guard });
  assert.equal(result.content[0].data, 'image');
  assert.deepEqual(result.readScope, { kind: READ_CAPABILITY, origin: 'https://example.com' });
});

test('closing an owned tab updates session ownership without touching unrelated tabs', async () => {
  const { engine, calls, data } = setup();
  await engine.execute({ sessionId: 'our-session', tool: 'tabs', args: { action: 'close', tabId: 7 } });
  assert.deepEqual(calls, [['remove', 7]]);
  assert.deepEqual(data.owned.tabIds, []);
});
