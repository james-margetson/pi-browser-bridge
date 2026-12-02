import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupOwnedTabs } from '../bridge/cleanup.mjs';
import { BROWSER_GUIDELINES } from '../bridge/guidelines.mjs';
import { CATALOG } from '../bridge/catalog.mjs';

const tabs = [{ tabId: 7, title: 'Example', url: 'https://example.com' }, { tabId: 8, title: 'Second', url: 'https://example.org' }];
function fixture() {
  const calls = [];
  let lists = 0;
  const state = { after: structuredClone(tabs), closeError: false, timeout: false };
  const bridge = { sessionId: 'current', status: { connected: true }, call: async (_tool, args) => {
    calls.push(args);
    if (args.action === 'list') return { content: [{ type: 'text', text: JSON.stringify({ tabs: lists++ === 0 ? tabs : state.after }) }] };
    if (state.timeout) throw new Error('Timed out after dispatch; may still finish');
    return { content: [], is_error: state.closeError };
  } };
  return { bridge, calls, state };
}

test('runtime instructions and always-visible tool descriptions explicitly cover tab reuse and cleanup', () => {
  const guidance = BROWSER_GUIDELINES.join('\n');
  assert.match(guidance, /reuse that returned tabId/);
  assert.match(guidance, /Before finishing, close/);
  assert.match(guidance, /OFF by default/);
  assert.match(guidance, /Only the human can enable \/browser auto-close/);
  assert.match(guidance, /keepOpen=true/);
  assert.match(guidance, /Never bypass a denied cleanup/);
  assert.match(CATALOG.find(tool => tool.name === 'navigate').description, /reuse the returned tabId/);
  assert.match(CATALOG.find(tool => tool.name === 'tabs').description, /Close unneeded task-created tabs/);
});

test('cleanup requires human review and denial cannot close anything', async () => {
  const { bridge, calls } = fixture();
  await assert.rejects(cleanupOwnedTabs(bridge), /human review/);
  assert.deepEqual(calls, []);
  const report = await cleanupOwnedTabs(bridge, { confirm: async preview => { assert.match(preview, /7: Example/); assert.match(preview, /unsaved/); return false; } });
  assert.equal(report.cancelled, true);
  assert.deepEqual(calls, [{ action: 'list' }]);
});

test('cleanup closes only the explicit owned snapshot after one review', async () => {
  const { bridge, calls, state } = fixture();
  state.after.push({ tabId: 99, title: 'Added later', url: 'https://example.net' });
  let decisions = 0;
  const result = await cleanupOwnedTabs(bridge, { confirm: async () => { decisions++; return true; } });
  assert.equal(decisions, 1);
  assert.deepEqual(result.closed, [7, 8]);
  assert.deepEqual(calls.filter(call => call.action === 'close').map(call => call.tabId), [7, 8]);
});

test('changed, unavailable or moved-out tabs are skipped rather than adopted', async () => {
  const { bridge, state, calls } = fixture();
  state.after = [{ ...tabs[0], url: 'https://different.example' }];
  const result = await cleanupOwnedTabs(bridge, { confirm: async () => true });
  assert.deepEqual(result.closed, []);
  assert.deepEqual(result.skipped, [7, 8]);
  assert.equal(calls.some(call => call.action === 'close'), false);
});

test('pairing changes during a review prevent all closes', async () => {
  const { bridge, calls } = fixture();
  await assert.rejects(cleanupOwnedTabs(bridge, { confirm: async () => { bridge.sessionId = 'new'; return true; } }), /Pairing changed/);
  assert.equal(calls.some(call => call.action === 'close'), false);
});

test('uncertain close failures stop cleanup and are never retried', async () => {
  const { bridge, state, calls } = fixture();
  state.timeout = true;
  const result = await cleanupOwnedTabs(bridge, { confirm: async () => true });
  assert.match(result.interrupted, /Timed out/);
  assert.deepEqual(result.remainingOrUncertain, [7, 8]);
  assert.equal(calls.filter(call => call.action === 'close').length, 1);
});
