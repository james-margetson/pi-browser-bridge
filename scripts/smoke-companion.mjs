// Uses ONLY a fresh isolated Chromium profile and our local fixture. No real
// Chrome profile, account, Claude helper, OAuth session, or public website.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { LocalBridge } from '../bridge/server.mjs';
import { EXTENSION_ID } from '../bridge/identity.mjs';
import { READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY } from '../companion/scopes.js';
import { VERSION } from '../bridge/build-info.mjs';

const executable = process.env.PI_TEST_CHROME;
if (!executable || !existsSync(executable)) throw new Error('Set PI_TEST_CHROME to an installed Chromium/Chrome for Testing executable supporting --load-extension. This test never downloads a browser.');
const profile = mkdtempSync(join(tmpdir(), 'pi-browser-standalone-test-'));
const bridge = new LocalBridge();
const outside = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<h1>PRIVATE_OUT_OF_SCOPE_FIXTURE</h1>'); });
const fixture = createServer((req, res) => {
  if (req.url === '/redirect-out') { res.writeHead(302, { Location: `http://127.0.0.1:${outside.address().port}/` }); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  if (req.url.startsWith('/clean')) return res.end('<!doctype html><title>Clean fixture</title><h1>Clean task page</h1><div style="height:3000px"></div>');
  res.end('<!doctype html><title>Standalone pi test</title><h1>No Claude account needed</h1><label>Name <input id="name"></label><button id="hello" onclick="this.textContent=\'Clicked successfully\'">Click me</button><div style="height:2000px"></div>');
});
let child, socket;
const pending = new Map();
let nextId = 1;
const errors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, timeout = 20000) {
  const end = Date.now() + timeout;
  while (!(await predicate())) { if (Date.now() > end) throw new Error('Timed out waiting for isolated companion; ' + errors.join('; ')); await delay(100); }
}
function cdp(method, params = {}, sessionId) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
    pending.set(id, { resolve: r => { clearTimeout(timer); resolve(r); }, reject: e => { clearTimeout(timer); reject(e); } });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
  });
}
async function call(tool, args, options = {}) {
  console.log(`Testing browser_${tool}${args.action ? ':' + args.action : ''}…`);
  const result = await bridge.call(tool, args, { ...options, timeoutMs: 20000 });
  if (result.is_error) throw new Error(result.content.map(b => b.text ?? '').join('\n'));
  return result;
}
const value = result => JSON.parse(result.content[0].text);
try {
  await bridge.start();
  if (process.env.PI_TEST_TRACE) bridge.server.on('request', (req, res) => res.on('finish', () => console.log('bridge', req.method, req.url, req.headers.origin ?? '(no Origin)', res.statusCode)));
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  await new Promise(resolve => outside.listen(0, '127.0.0.1', resolve));
  const companion = resolve('companion');
  child = spawn(executable, [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', `--disable-extensions-except=${companion}`, `--load-extension=${companion}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  child.on('error', error => errors.push(error.message));
  await until(() => existsSync(join(profile, 'DevToolsActivePort')));
  const [port, wsPath] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
  socket = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (entry) { pending.delete(message.id); message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result); }
    } else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  });
  const { targetId } = await cdp('Target.createTarget', { url: `chrome-extension://${EXTENSION_ID}/pair.html` });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Runtime.enable', {}, sessionId);
  await until(async () => (await cdp('Runtime.evaluate', { expression: '!!document.getElementById("invitation")', returnByValue: true }, sessionId)).result.value);
  await delay(500);
  await cdp('Runtime.evaluate', { expression: `document.getElementById('invitation').value = ${JSON.stringify(JSON.stringify(bridge.invitation()))}; document.getElementById('pair-form').requestSubmit();`, returnByValue: true }, sessionId);
  await until(() => bridge.status.connected);
  console.log('Standalone companion paired over authenticated loopback in a fresh, unsigned-in profile.');
  for (const capability of [READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY]) assert.ok(bridge.status.capabilities.includes(capability));
  assert.equal(bridge.status.browser.version, VERSION);
  const initial = value(await call('tabs', { action: 'list' }));
  assert.deepEqual(initial.tabs, []);
  const created = value(await call('navigate', { url: `http://127.0.0.1:${fixture.address().port}/` }));
  const tabId = created.tabId;
  assert.ok(Number.isInteger(tabId));
  const read = value(await call('read', { tabId }));
  assert.match(read.text, /No Claude account needed/);
  const origin = `http://127.0.0.1:${fixture.address().port}`;
  const guard = { kind: READ_CAPABILITY, origins: [origin] };
  for (const [tool, args] of [['read', { tabId }], ['find', { tabId, query: 'Click me' }], ['screenshot', { tabId }]]) {
    const scoped = await call(tool, args, { guard });
    assert.deepEqual(scoped.readScope, { kind: READ_CAPABILITY, origin });
  }
  const button = value(await call('find', { tabId, query: 'Click me' }))[0];
  assert.ok(button.ref);
  await call('click', { tabId, ref: button.ref });
  assert.match(value(await call('read', { tabId })).text, /Clicked successfully/);
  await call('type', { tabId, selector: '#name', text: 'Pi models work here', clear: true });
  const script = value(await call('eval', { tabId, expression: 'document.getElementById("name").value' }));
  assert.equal(script.result, 'Pi models work here');
  await call('key', { tabId, key: 'Ctrl+A' });
  await call('key', { tabId, key: 'Backspace' });
  assert.equal(value(await call('eval', { tabId, expression: 'document.getElementById("name").value' })).result, '');
  await call('scroll', { tabId, deltaY: 400 });
  await delay(150);
  assert.ok(value(await call('eval', { tabId, expression: 'window.scrollY' })).result > 0);
  const screenshot = await call('screenshot', { tabId });
  assert.ok(screenshot.content.some(b => b.type === 'image' && b.data.length > 100));
  console.log('Real companion: navigate/read/find/trusted click/type/key/eval/scroll/targeted screenshot passed.');
  const unrelated = await bridge.call('read', { tabId: 99999999 });
  assert.equal(unrelated.is_error, true);
  const invalid = await bridge.call('navigate', { url: 'file:///etc/passwd' });
  assert.equal(invalid.is_error, true);
  await call('navigate', { tabId, url: `${origin}/redirect-out` });
  for (const tool of ['read', 'find', 'screenshot']) {
    const denied = await bridge.call(tool, { tabId, ...(tool === 'find' && { query: 'PRIVATE' }) }, { guard });
    assert.equal(denied.is_error, true);
    assert.equal(denied.error_code, 'READ_SCOPE_MISMATCH');
    assert.equal(JSON.stringify(denied).includes('PRIVATE_OUT_OF_SCOPE_FIXTURE'), false);
    assert.ok(!denied.content.some(block => block.type === 'image'));
  }
  console.log('Negotiated scoped reads/find/screenshots passed; cross-origin redirects returned no out-of-scope text/image.');
  await call('navigate', { tabId, url: `${origin}/again` });
  const stale = await bridge.call('click', { tabId, ref: button.ref });
  assert.equal(stale.is_error, true);
  assert.match(stale.content[0].text, /stale/);
  // Browsing grants never create tabs silently and never replay a redirect.
  const browseGuard = { kind: BROWSE_CAPABILITY, origins: [origin] };
  const working = value(await call('navigate', { url: `${origin}/clean/start` })).tabId;
  const moved = await call('navigate', { tabId: working, url: `${origin}/clean/next` }, { guard: browseGuard });
  assert.deepEqual(moved.browseScope, { kind: BROWSE_CAPABILITY, origin });
  const scrolled = await call('scroll', { tabId: working, deltaY: 350 }, { guard: browseGuard });
  assert.deepEqual(scrolled.browseScope, { kind: BROWSE_CAPABILITY, origin });
  const outsideNavigation = await bridge.call('navigate', { tabId: working, url: `http://127.0.0.1:${outside.address().port}/` }, { guard: browseGuard });
  assert.equal(outsideNavigation.error_code, 'BROWSE_SCOPE_MISMATCH');
  const redirected = await bridge.call('navigate', { tabId: working, url: `${origin}/redirect-out` }, { guard: browseGuard });
  assert.equal(redirected.is_error, true); assert.equal(redirected.error_code, 'BROWSE_STATE_CHANGED');
  assert.equal(JSON.stringify(redirected).includes('PRIVATE_OUT_OF_SCOPE_FIXTURE'), false);
  await call('tabs', { action: 'close', tabId: working });
  // Real safe cleanup: preserve kept tabs, forms/interactions and personal tabs.
  const kept = value(await call('navigate', { url: `${origin}/clean/kept`, keepOpen: true })).tabId;
  const blockedReuse = await bridge.call('navigate', { tabId: kept, url: `${origin}/clean/reuse`, keepOpen: false }, { guard: browseGuard });
  assert.equal(blockedReuse.error_code, 'BROWSE_SCOPE_MISMATCH');
  const clean = value(await call('navigate', { url: `${origin}/clean/close-me` })).tabId;
  const manual = value(await call('navigate', { url: `${origin}/clean/manual-interaction` })).tabId;
  const targets = (await cdp('Target.getTargets')).targetInfos;
  const manualTarget = targets.find(target => target.url === `${origin}/clean/manual-interaction`);
  const { sessionId: manualSession } = await cdp('Target.attachToTarget', { targetId: manualTarget.targetId, flatten: true });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 100, button: 'left', clickCount: 1 }, manualSession);
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 100, y: 100, button: 'left', clickCount: 1 }, manualSession);
  const observed = await cdp('Runtime.evaluate', { expression: `chrome.scripting.executeScript({target:{tabId:${manual}},world:'ISOLATED',func:()=>globalThis.__piBrowserLife?.dirty}).then(results=>results[0].result)`, awaitPromise: true, returnByValue: true }, sessionId);
  assert.equal(observed.result.value, true, 'The document observer must detect an actual trusted user-style interaction, not only model calls.');
  const personal = await cdp('Target.createTarget', { url: `${origin}/clean/personal-not-owned` });
  const autoCleanup = value(await call('cleanup_safe', {}, { hostOnly: true }));
  assert.deepEqual(autoCleanup.closed, [clean]);
  assert.ok(autoCleanup.skipped.includes(kept)); assert.ok(autoCleanup.skipped.includes(tabId)); assert.ok(autoCleanup.skipped.includes(manual));
  assert.ok((await cdp('Target.getTargets')).targetInfos.some(target => target.targetId === personal.targetId));
  const remaining = value(await call('tabs', { action: 'list' })).tabs;
  assert.equal(remaining.find(tab => tab.tabId === kept).kept, true);
  for (const tab of remaining) await call('tabs', { action: 'close', tabId: tab.tabId });
  assert.equal(value(await call('tabs', { action: 'list' })).tabs.length, 0);
  console.log('Scoped navigation/DOM scroll, redirect no-replay classification, real keep protection, trusted-interaction detection and conservative safe cleanup preserving personal/kept/edited tabs: passed.');
  assert.deepEqual(errors, []);
  console.log('Owned-tab restriction, URL guard, close/cleanup, and no runtime exceptions: passed.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally {
  await bridge.stop();
  await new Promise(resolve => { fixture.close(resolve); fixture.closeAllConnections(); });
  await new Promise(resolve => { outside.close(resolve); outside.closeAllConnections(); });
  if (socket?.readyState === WebSocket.OPEN) { await cdp('Browser.close').catch(() => {}); socket.close(); }
  if (child && child.exitCode === null) {
    await delay(800);
    if (child.exitCode === null) {
      if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); } catch {} }
      else child.kill('SIGKILL');
    }
  }
  for (const entry of pending.values()) entry.reject(new Error('Isolated test finished'));
  for (let n = 0; n < 10; n++) { try { rmSync(profile, { recursive: true, force: true }); break; } catch { await delay(300); } }
}
