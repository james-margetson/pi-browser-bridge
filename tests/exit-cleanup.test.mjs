import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { cleanupOnExit } from '../bridge/exit-cleanup.mjs';
import { cleanupOwnedTabs } from '../bridge/cleanup.mjs';
import { BrowserEngine } from '../companion/engine.js';
import { SAFE_CLEANUP_CAPABILITY } from '../companion/scopes.js';

const result = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
function fixture() {
  const data = { owned: { sessionId: 'ours', groupId: 5, tabIds: [7] } }, removed = [];
  const tab = { id: 7, groupId: 5, url: 'https://example.com/', status: 'complete' };
  const api = {
    storage: { session: { get: async () => data, set: async patch => Object.assign(data, patch) } },
    tabs: { get: async id => ({ ...tab, id }), remove: async id => removed.push(id) },
    scripting: { executeScript: async () => [{ frameId: 0, result: { safe: true, documentId: 'doc', url: tab.url } }] },
  };
  const engine = new BrowserEngine(api);
  return { engine, api, data, tab, removed, cleanup: () => engine.execute({ tool: 'cleanup_safe', args: {}, sessionId: 'ours' }) };
}

test('exit cleanup is off by default, fails closed without capability/connection, and never becomes a model tool', async () => {
  let calls = 0;
  const bridge = { status: { connected: true, capabilities: [] }, call: async () => { calls++; } };
  assert.equal((await cleanupOnExit(bridge)).attempted, false);
  assert.match((await cleanupOnExit(bridge, { enabled: true })).error, /unavailable/);
  bridge.status.capabilities = [SAFE_CLEANUP_CAPABILITY]; bridge.status.connected = false;
  assert.equal((await cleanupOnExit(bridge, { enabled: true })).attempted, false);
  assert.equal(calls, 0);
});

test('opted-in host cleanup uses one bounded host-only call and never replays uncertainty', async () => {
  const calls = [];
  const bridge = { status: { connected: true, capabilities: [SAFE_CLEANUP_CAPABILITY] }, call: async (...args) => { calls.push(args); return result({ closed: [7], skipped: [8] }); } };
  assert.deepEqual(await cleanupOnExit(bridge, { enabled: true }), { attempted: true, closed: [7], skipped: [8] });
  assert.deepEqual(calls[0], ['cleanup_safe', {}, { hostOnly: true, timeoutMs: 4000 }]);
  bridge.call = async () => { calls.push('timeout'); throw new Error('Timed out after dispatch'); };
  const failed = await cleanupOnExit(bridge, { enabled: true });
  assert.equal(failed.uncertain, true); assert.match(failed.error, /Timed out/); assert.equal(calls.length, 2);
});

test('safe cleanup closes only proven-clean current-owned tabs, never kept/touched/loading/pending/moved/old-pair tabs', async () => {
  const clean = fixture();
  assert.deepEqual(JSON.parse((await clean.cleanup()).content[0].text).closed, [7]);
  assert.deepEqual(clean.removed, [7]); assert.deepEqual(clean.data.owned.tabIds, []);
  for (const reason of ['kept', 'touched', 'loading', 'pending', 'moved', 'old', 'unmonitored']) {
    const f = fixture();
    if (reason === 'kept') f.data.owned.keptTabIds = [7];
    if (reason === 'touched') f.data.owned.touchedTabIds = [7];
    if (reason === 'loading') f.tab.status = 'loading';
    if (reason === 'pending') f.tab.pendingUrl = 'https://elsewhere.example';
    if (reason === 'moved') f.tab.groupId = 99;
    if (reason === 'old') f.data.owned.sessionId = 'older';
    if (reason === 'unmonitored') f.api.scripting.executeScript = async () => [];
    await f.cleanup(); assert.deepEqual(f.removed, [], reason);
  }
});

test('document changes between probes, scripting failures, and late protection fail closed', async () => {
  for (const reason of ['document-change', 'probe-failure', 'late-keep']) {
    const f = fixture(); let probes = 0;
    f.api.scripting.executeScript = async () => {
      probes++;
      if (reason === 'probe-failure') throw new Error('Cannot inspect');
      if (reason === 'late-keep' && probes === 2) f.data.owned.keptTabIds = [7];
      return [{ frameId: 0, result: { safe: true, documentId: reason === 'document-change' ? 'doc' + probes : 'doc', url: f.tab.url } }];
    };
    await f.cleanup(); assert.deepEqual(f.removed, [], reason);
  }
});

test('safety probe skips all forms for automatic closure, permits empty forms for scoped navigation, and returns no field data', async () => {
  const f = fixture(); let hasForm = false, life = { dirty: false, documentId: 'doc' }, value = '', docOrigin = 'https://example.com';
  f.api.scripting.executeScript = async request => [{ frameId: 0, result: runInNewContext(`(${request.func.toString()})(...args)`, {
    args: request.args, __piBrowserLife: life, location: { href: f.tab.url, origin: docOrigin },
    document: { readyState: 'complete', querySelector: query => query.startsWith('form,') && hasForm ? {} : null, querySelectorAll: () => hasForm ? [{ tagName: 'INPUT', type: 'text', value }] : [] },
  }) }];
  assert.equal((await f.engine.safety('ours', 7)).safe, true);
  hasForm = true;
  assert.equal((await f.engine.safety('ours', 7)).safe, false);
  assert.equal((await f.engine.safety('ours', 7, { navigation: true })).safe, true);
  value = 'PRIVATE_DRAFT';
  const probe = await f.engine.safety('ours', 7, { navigation: true });
  assert.equal(probe.safe, false); assert.equal(JSON.stringify(probe).includes(value), false);
  value = ''; life.dirty = true;
  assert.equal((await f.engine.safety('ours', 7, { navigation: true })).safe, false);
  life.dirty = false; docOrigin = 'https://outside.example';
  assert.equal((await f.engine.safety('ours', 7, { navigation: true, guard: { origins: ['https://example.com'] } })).safe, false);
});

test('isolated lifecycle observer ignores synthetic events, records trusted interactions, and never resets dirty state on reinjection', () => {
  const listeners = {};
  const context = { crypto: { randomUUID: () => 'doc' }, document: { addEventListener: (type, fn) => { listeners[type] = fn; } } };
  const source = readFileSync(new URL('../companion/lifecycle.js', import.meta.url), 'utf8');
  runInNewContext(source, context);
  listeners.input({ isTrusted: false }); assert.equal(context.__piBrowserLife.dirty, false);
  listeners.pointerdown({ isTrusted: true }); assert.equal(context.__piBrowserLife.dirty, true);
  runInNewContext(source, context); assert.equal(context.__piBrowserLife.dirty, true);
});

test('manual reviewed cleanup excludes kept tabs, including tabs protected while confirmation is open', async () => {
  let lists = 0; const closed = [];
  const bridge = { sessionId: 'ours', status: { connected: true }, call: async (_tool, args) => {
    if (args.action === 'list') return result({ tabs: [{ tabId: 7, title: 'Kept', url: 'https://example.com', kept: true }, { tabId: 8, title: 'Now kept', url: 'https://example.com', kept: ++lists > 1 }] });
    closed.push(args.tabId); return result({});
  } };
  await cleanupOwnedTabs(bridge, { confirm: async preview => { assert.doesNotMatch(preview, /7: Kept/); return true; } });
  assert.deepEqual(closed, []);
});

test('tab protection is current-owned only and cannot be removed by keepOpen=false or by a different session', async () => {
  const f = fixture();
  await f.engine.execute({ tool: 'tabs', args: { action: 'keep', tabId: 7 }, sessionId: 'ours' });
  assert.deepEqual(f.data.owned.keptTabIds, [7]);
  await assert.rejects(f.engine.execute({ tool: 'tabs', args: { action: 'release', tabId: 7 }, sessionId: 'older' }), /not created/);
  await f.cleanup(); assert.deepEqual(f.removed, []);
  await f.engine.execute({ tool: 'tabs', args: { action: 'release', tabId: 7 }, sessionId: 'ours' });
  await f.cleanup(); assert.deepEqual(f.removed, [7]);
});
