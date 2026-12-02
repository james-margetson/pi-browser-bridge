import { BrowserEngine } from './engine.js';
import { READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY } from './scopes.js';

const engine = new BrowserEngine();
let controller;
let running;
let generation = 0;
let status = { connected: false, message: 'Not paired. Run /browser pair in pi.' };
const processed = new Set();

function validateInvitation(value) {
  if (!value || value.version !== 1 || value.extensionId !== chrome.runtime.id || !/^[a-f0-9]{64}$/.test(value.token) || !/^[a-f0-9-]{36}$/.test(value.sessionId)) throw new Error('Invalid invitation or companion identity');
  const url = new URL(value.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || Number(url.port) > 65535 || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Pairing must use an IPv4 loopback URL, never a remote server');
  return { version: 1, url: url.origin, token: value.token, sessionId: value.sessionId, extensionId: value.extensionId, clientId: crypto.randomUUID() };
}

async function run(config, signal, epoch) {
  const request = async (path, body) => {
    const response = await fetch(config.url + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'X-Pi-Client': config.clientId, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal,
      credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) {
      // A result arriving after host cancellation is stale, not a reason to replay.
      if (path === '/result' && response.status === 409) return { acknowledged: false };
      const error = new Error(`Bridge rejected request (${response.status}). Generate a new invitation in pi if pairing expired.`);
      error.fatal = [401, 403, 409].includes(response.status);
      throw error;
    }
    return response.json();
  };
  let delay = 500;
  while (!signal.aborted) {
    try {
      await request('/hello', { version: 1, clientId: config.clientId, sessionId: config.sessionId, capabilities: [READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY], companionVersion: chrome.runtime.getManifest().version, name: 'Pi Browser Companion — ' + (navigator.platform || 'Chrome') });
      if (epoch !== generation) return;
      status = { connected: true, message: 'Paired to pi on this computer. Actions need approval unless covered by a human-granted site/session read or browsing permission. Safe exit cleanup is a separate human opt-in.' };
      delay = 500;
      while (!signal.aborted) {
        // POST deliberately supplies Origin in Chromium; cross-origin extension GETs
        // can omit it, and the loopback server must never relax its origin check.
        const { job } = await request('/poll', {});
        // A real extension API call keeps the worker alive during idle polling.
        await chrome.runtime.getPlatformInfo();
        if (!job) continue;
        if (job.sessionId !== config.sessionId || typeof job.id !== 'string') throw new Error('Invalid job identity');
        if (processed.has(job.id)) continue; // Never replay an action, even after a failed result POST.
        processed.add(job.id);
        if (processed.size > 256) processed.delete(processed.values().next().value);
        let result;
        try { result = await engine.execute(job); }
        catch (error) {
          result = {
            is_error: true,
            ...( ['READ_SCOPE_MISMATCH', 'READ_GUARD_INVALID', 'BROWSE_SCOPE_MISMATCH', 'BROWSE_STATE_CHANGED'].includes(error.code) && { error_code: error.code }),
            content: [{ type: 'text', text: String(error.message || error).slice(0, 2000) }],
          };
        }
        // A failure here may lose a result, but MUST NOT replay the browser action.
        await request('/result', { id: job.id, result });
      }
    } catch (error) {
      if (signal.aborted || epoch !== generation) return;
      status = { connected: false, message: error.fatal ? error.message : 'pi is unavailable. Waiting for its session bridge; run /browser pair if pi restarted.' };
      if (error.fatal) {
        await chrome.storage.session.remove('pairing');
        return;
      }
      await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
        const timer = setTimeout(finish, delay);
        signal.addEventListener('abort', finish, { once: true });
      });
      delay = Math.min(delay * 2, 10000);
    }
  }
}

async function connect() {
  if (running) return;
  const { pairing } = await chrome.storage.session.get('pairing');
  if (!pairing) return;
  controller = new AbortController();
  const epoch = ++generation;
  running = run(pairing, controller.signal, epoch).finally(() => { if (epoch === generation) running = null; });
}

async function disconnect() {
  ++generation;
  controller?.abort();
  // A browser action already in progress may still finish. Do not auto-close tabs.
  await running?.catch(() => {});
  running = null;
  await chrome.storage.session.remove('pairing');
  status = { connected: false, message: 'Disconnected. Already-dispatched actions may still finish.' };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`)) return;
  (async () => {
    if (message.action === 'status') return status;
    if (message.action === 'disconnect') { await disconnect(); return status; }
    if (message.action === 'pair') {
      const config = validateInvitation(message.invitation);
      await disconnect();
      processed.clear();
      await chrome.storage.session.set({ pairing: config });
      await connect();
      return { connected: false, message: 'Pairing started. Connection status updates below.' };
    }
    throw new Error('Unknown companion action');
  })().then(reply, error => reply({ error: String(error.message || error) }));
  return true;
});

chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status !== 'complete') return;
  chrome.storage.session.get('pairing').then(({ pairing }) => {
    if (pairing) return engine.armSafety(pairing.sessionId, id);
  }).catch(() => {}); // Unowned/moved/unsupported pages are deliberately ignored.
});

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'pi-browser-reconnect') connect().catch(() => {}); });
chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
chrome.alarms.create('pi-browser-reconnect', { periodInMinutes: 1 });
connect().catch(() => {});
