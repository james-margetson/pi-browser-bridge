// Real pi loader + standalone extension + simulated companion. Never controls
// a real browser and never auto-approves an action against a real profile.
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXTENSION_ID } from '../bridge/identity.mjs';
import { READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY } from '../companion/scopes.js';
import { BROWSER_GUIDELINES } from '../bridge/guidelines.mjs';
import { VERSION } from '../bridge/build-info.mjs';
const installation = process.env.PI_INSTALL_DIR ?? join(homedir(), '.npm-global/node_modules/@earendil-works/pi-coding-agent');
const { loadExtensions } = await import(pathToFileURL(join(installation, 'dist/core/extensions/loader.js')).href);
const loaded = await loadExtensions([resolve('pi-extension/index.ts')], process.cwd());
assert.deepEqual(loaded.errors, []);
const extension = loaded.extensions[0];
let invitation;
const ctx = { hasUI: true, ui: { notify: () => {}, setStatus: () => {}, confirm: async () => false, editor: async (_title, initial) => { invitation = JSON.parse(initial); return initial; } } };
const bootstrap = extension.tools.get('browser').definition;
const status = async () => JSON.parse((await bootstrap.execute('status', {}, undefined, undefined, ctx)).content[0].text);
try {
  assert.equal(extension.tools.size, 11);
  assert.deepEqual(bootstrap.promptGuidelines, [...BROWSER_GUIDELINES]);
  assert.equal(extension.tools.has('browser_cleanup'), false, 'Cleanup must remain a human-only command');
  for (const handler of extension.handlers.get('session_start')) await handler({ reason: 'startup' }, ctx);
  await extension.commands.get('browser').handler('pair', ctx);
  assert.match(invitation.token, /^[a-f0-9]{64}$/);
  assert.equal((await status()).version, VERSION);
  assert.equal(JSON.stringify(await status()).includes(invitation.token), false);
  const headers = { Origin: `chrome-extension://${EXTENSION_ID}`, Authorization: `Bearer ${invitation.token}`, 'Content-Type': 'application/json', 'X-Pi-Client': 'simulated-companion' };
  const request = (path, body) => fetch(invitation.url + path, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await request('/hello', { version: 1, sessionId: invitation.sessionId, clientId: 'simulated-companion', name: 'Simulated companion' })).status, 200);
  const poll = request('/poll', {});
  for (let n = 0; !(await status()).connected; n++) { if (n > 100) throw new Error('Simulated companion did not connect'); await new Promise(resolve => setTimeout(resolve, 10)); }
  const navigate = extension.tools.get('browser_navigate').definition;
  await assert.rejects(navigate.execute('headless', { url: 'https://example.com' }, undefined, undefined, { ...ctx, hasUI: false }), /interactive pi approval/);
  await assert.rejects(navigate.execute('denied', { url: 'https://example.com' }, undefined, undefined, ctx), /denied/);
  const evalTool = extension.tools.get('browser_eval').definition;
  await assert.rejects(evalTool.execute('scripts-disabled', { tabId: 1, expression: '1+1' }, undefined, undefined, ctx), /disabled/);
  const permitted = { ...ctx, ui: { ...ctx.ui, confirm: async (_title, preview) => { assert.match(preview, /example\.com/); return true; } } };
  const pending = navigate.execute('simulated-only', { url: 'https://example.com' }, undefined, undefined, permitted);
  const { job } = await (await poll).json();
  assert.equal(job.tool, 'navigate');
  assert.deepEqual(job.args, { url: 'https://example.com' });
  await request('/result', { id: job.id, result: { content: [{ type: 'text', text: 'Simulated navigation passed' }] } });
  assert.match((await pending).content[0].text, /passed/);
  // Session permissions can only be granted through a human command/dialog.
  const command = extension.commands.get('browser');
  await request('/hello', { version: 1, sessionId: invitation.sessionId, clientId: 'simulated-companion', name: 'Simulated companion', capabilities: [READ_CAPABILITY] });
  const scopedPoll = request('/poll', {});
  for (let n = 0; !(await status()).connected; n++) { if (n > 100) throw new Error('Capability-upgraded companion did not poll'); await new Promise(resolve => setTimeout(resolve, 10)); }
  await command.handler('allow-read https://example.com', ctx); // UI denies.
  assert.deepEqual((await status()).readOrigins, []);
  await command.handler('allow-read https://example.com', permitted); // Simulated UI only.
  assert.deepEqual((await status()).readOrigins, ['https://example.com']);
  const read = extension.tools.get('browser_read').definition;
  const noExtraPrompt = { ...ctx, ui: { ...ctx.ui, confirm: async () => { throw new Error('A covered read must not prompt'); } } };
  const scoped = read.execute('simulated-scoped-read', { tabId: 7 }, undefined, undefined, noExtraPrompt);
  const { job: scopedJob } = await (await scopedPoll).json();
  assert.deepEqual(scopedJob.guard, { kind: READ_CAPABILITY, origins: ['https://example.com'] });
  await request('/result', { id: scopedJob.id, result: { content: [{ type: 'text', text: 'Scoped simulated read passed' }], readScope: { kind: READ_CAPABILITY, origin: 'https://example.com' } } });
  assert.match((await scoped).content[0].text, /Scoped simulated/);
  await command.handler('revoke-read https://example.com', ctx);
  assert.deepEqual((await status()).readOrigins, []);
  await assert.rejects(read.execute('revoked-read', { tabId: 7 }, undefined, undefined, ctx), /denied/);
  // New browsing/exit policies are also human-command-only and session-scoped.
  const allCapabilities = [READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY];
  await request('/hello', { version: 1, sessionId: invitation.sessionId, clientId: 'simulated-companion', capabilities: allCapabilities });
  const browsePoll = request('/poll', {});
  while (!(await status()).connected) await new Promise(resolve => setTimeout(resolve, 10));
  await command.handler('allow-browse https://example.com', ctx);
  assert.deepEqual((await status()).browseOrigins, []);
  await command.handler('allow-browse https://example.com', permitted);
  assert.deepEqual((await status()).browseOrigins, ['https://example.com']);
  assert.equal((await status()).autoClose, false);
  await command.handler('auto-close on', ctx);
  assert.equal((await status()).autoClose, false);
  const policyConsent = { ...ctx, ui: { ...ctx.ui, confirm: async () => true } };
  await command.handler('auto-close on', policyConsent);
  assert.equal((await status()).autoClose, true);
  await command.handler('auto-close off', ctx);
  assert.equal((await status()).autoClose, false);
  const sameSite = navigate.execute('browse-navigation', { tabId: 7, url: 'https://example.com/next' }, undefined, undefined, noExtraPrompt);
  const { job: browseJob } = await (await browsePoll).json();
  assert.deepEqual(browseJob.guard, { kind: BROWSE_CAPABILITY, origins: ['https://example.com'] });
  await request('/result', { id: browseJob.id, result: { content: [{ type: 'text', text: 'Scoped navigation passed' }], browseScope: { kind: BROWSE_CAPABILITY, origin: 'https://example.com' } } });
  await sameSite;
  const keep = command.handler('keep 7', ctx);
  const { job: keepJob } = await (await request('/poll', {})).json();
  assert.deepEqual(keepJob.args, { action: 'keep', tabId: 7 });
  await request('/result', { id: keepJob.id, result: { content: [] } }); await keep;
  await command.handler('release 7', ctx); // Denied: no release dispatched.
  assert.equal((await status()).pending, 0);
  await command.handler('revoke-browse all', ctx);
  assert.deepEqual((await status()).browseOrigins, []);
  // Simulate the human-only cleanup command. These are fixture IDs, not Chrome.
  const cleanupTabs = [{ tabId: 7, title: 'Example', url: 'https://example.com' }];
  const deniedCleanup = command.handler('cleanup', ctx);
  const denyPoll = await (await request('/poll', {})).json();
  assert.equal(denyPoll.job.args.action, 'list');
  await request('/result', { id: denyPoll.job.id, result: { content: [{ type: 'text', text: JSON.stringify({ tabs: cleanupTabs }) }] } });
  await deniedCleanup;
  assert.equal((await status()).pending, 0);
  const confirmedCleanup = command.handler('cleanup', permitted);
  for (const action of ['list', 'list', 'close']) {
    const { job: cleanupJob } = await (await request('/poll', {})).json();
    assert.equal(cleanupJob.tool, 'tabs');
    assert.equal(cleanupJob.args.action, action);
    if (action === 'close') assert.equal(cleanupJob.args.tabId, 7);
    await request('/result', { id: cleanupJob.id, result: { content: [{ type: 'text', text: action === 'list' ? JSON.stringify({ tabs: cleanupTabs }) : 'closed fixture tab' }] } });
  }
  await confirmedCleanup;
  await command.handler('allow-read https://example.com', permitted);
  await command.handler('auto-close on', policyConsent);
  const forget = command.handler('forget', ctx);
  const { job: forgetCleanup } = await (await request('/poll', {})).json();
  assert.equal(forgetCleanup.tool, 'cleanup_safe');
  assert.deepEqual(forgetCleanup.args, {});
  await request('/result', { id: forgetCleanup.id, result: { content: [{ type: 'text', text: JSON.stringify({ closed: [7], skipped: [8] }) }] } });
  await forget;
  assert.deepEqual((await status()).readOrigins, []);
  assert.deepEqual((await status()).browseOrigins, []);
  assert.equal((await status()).autoClose, false);
  await extension.commands.get('browser').handler('stop', ctx);
  await assert.rejects(navigate.execute('stopped', {}, undefined, undefined, permitted), /stopped/);
  // Exercise the actual shutdown hook with consent, not merely the helper.
  await command.handler('pair', ctx);
  headers.Authorization = `Bearer ${invitation.token}`;
  await request('/hello', { version: 1, sessionId: invitation.sessionId, clientId: 'simulated-companion', capabilities: allCapabilities });
  const exitPoll = request('/poll', {});
  while (!(await status()).connected) await new Promise(resolve => setTimeout(resolve, 10));
  await command.handler('auto-close on', policyConsent);
  const shutdown = Promise.all(extension.handlers.get('session_shutdown').map(handler => handler({ reason: 'quit' }, { ...ctx, ui: { notify: () => { throw new Error('Shutdown must not render UI'); } } })));
  const { job: exitJob } = await (await exitPoll).json();
  assert.equal(exitJob.tool, 'cleanup_safe');
  await request('/result', { id: exitJob.id, result: { content: [{ type: 'text', text: JSON.stringify({ closed: [], skipped: [8] }) }] } });
  await shutdown;
  assert.equal((await status()).running, false);
  assert.equal((await status()).autoClose, false);
  assert.equal(extension.tools.has('browser_cleanup_safe'), false);
  assert.equal(extension.tools.has('browser_allow_browse'), false);
  console.log('Real pi loader: 11 tools, private pairing, denial/headless/script guards, per-call/read/browse round trips, human-only grant/auto-close consent, keep protection, revocation/reset, reviewed cleanup, opted-in forget/shutdown cleanup without UI, and stop guard: passed.');
} finally {
  for (const handler of extension.handlers.get('session_shutdown')) await handler({ reason: 'quit' }, ctx);
}
console.log('No Claude helper/account or real Chrome profile was used.');
