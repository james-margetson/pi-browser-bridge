import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { EXTENSION_ID } from './identity.mjs';
import { TOOL_NAMES } from './catalog.mjs';
import { READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY, policyGuard } from '../companion/scopes.js';

const MAX_BODY = 10 * 1024 * 1024;
const POLL_MS = 20000;
const secretEqual = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cleanName = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 80) : 'Chrome';

export class LocalBridge {
  constructor({ extensionId = EXTENSION_ID, pollMs = POLL_MS } = {}) {
    if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('Invalid extension identity');
    this.origin = `chrome-extension://${extensionId}`;
    this.extensionId = extensionId;
    this.pollMs = pollMs;
    this.server = null;
    this.pending = new Map();
    this.queue = [];
    this.completed = new Set();
    this.waiter = null;
    this.resetPairing();
  }

  resetPairing() {
    this.failAll('Browser pairing replaced. Already-dispatched actions may still finish; inspect before retrying.');
    this.waiter?.(null);
    this.token = randomBytes(32).toString('hex');
    this.sessionId = randomUUID();
    this.client = null;
    this.completed.clear();
  }

  get status() {
    const connected = !!this.client && Date.now() - this.client.lastPoll < 45000;
    return { running: !!this.server, connected, browser: this.client ? { name: this.client.name, lastSeen: this.client.lastSeen, version: this.client.version } : null, pending: this.pending.size, capabilities: [...(this.client?.capabilities ?? [])], transport: 'authenticated IPv4 loopback HTTP; no cloud relay', accountRequired: false };
  }

  invitation() {
    if (!this.server) throw new Error('Bridge is not running');
    // UI-only: never include this invitation in tool results or model messages.
    return { version: 1, url: this.url, token: this.token, sessionId: this.sessionId, extensionId: this.extensionId };
  }

  async start() {
    if (this.server) return;
    const server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) this.reply(res, 400, { error: 'Invalid bridge request' });
        else res.destroy();
      });
    });
    server.requestTimeout = 30000;
    server.headersTimeout = 10000;
    server.maxHeadersCount = 30;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
    });
    this.server = server;
    this.url = `http://127.0.0.1:${server.address().port}`;
  }

  reply(res, code, body) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  }

  async body(req) {
    if (req.headers['content-type'] !== 'application/json') throw new Error('JSON required');
    if (Number(req.headers['content-length']) > MAX_BODY) throw new Error('Body too large');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new Error('Body too large');
      chunks.push(chunk);
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Object required');
    return parsed;
  }

  async handle(req, res) {
    // Exact Host + Origin checks prevent ordinary websites and DNS rebinding.
    // Origin is not authentication against local programs: the random token is.
    if (!this.server || req.headers.host !== new URL(this.url).host || req.headers.origin !== this.origin) return this.reply(res, 403, { error: 'Origin or host not allowed' });
    res.setHeader('Access-Control-Allow-Origin', this.origin);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      const headers = String(req.headers['access-control-request-headers'] ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
      if (req.headers['access-control-request-method'] !== 'POST' || headers.some(h => !['authorization', 'content-type', 'x-pi-client'].includes(h))) return this.reply(res, 403, { error: 'Preflight denied' });
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Pi-Client');
      return this.reply(res, 200, {});
    }
    if (!secretEqual(req.headers.authorization, `Bearer ${this.token}`)) return this.reply(res, 401, { error: 'Pairing expired; pair again in pi' });
    if (req.url === '/hello' && req.method === 'POST') {
      const body = await this.body(req);
      if (body.version !== 1 || typeof body.clientId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(body.clientId) || body.sessionId !== this.sessionId) return this.reply(res, 400, { error: 'Invalid handshake' });
      if (this.client && this.client.id !== body.clientId) return this.reply(res, 409, { error: 'A different browser already holds this pairing; generate a new invitation in pi' });
      const capabilities = [READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY].filter(capability => Array.isArray(body.capabilities) && body.capabilities.includes(capability));
      const version = typeof body.companionVersion === 'string' && /^\d+\.\d+\.\d+$/.test(body.companionVersion) && body.companionVersion.length < 32 ? body.companionVersion : 'unknown';
      this.client = { id: body.clientId, name: cleanName(body.name), lastSeen: Date.now(), lastPoll: 0, capabilities, version };
      return this.reply(res, 200, { version: 1, sessionId: this.sessionId });
    }
    if (!this.client || req.headers['x-pi-client'] !== this.client.id) return this.reply(res, 403, { error: 'Browser handshake required' });
    this.client.lastSeen = Date.now();
    if (req.url === '/poll' && req.method === 'POST') {
      await this.body(req);
      this.client.lastPoll = Date.now();
      if (this.waiter) return this.reply(res, 409, { error: 'Only one browser poll is permitted' });
      let timer;
      const finish = job => {
        clearTimeout(timer);
        if (this.waiter === finish) this.waiter = null;
        this.reply(res, 200, { job });
      };
      const job = this.takeJob();
      if (job) return finish(job);
      this.waiter = finish;
      timer = setTimeout(() => finish(null), this.pollMs);
      res.once('close', () => { clearTimeout(timer); if (this.waiter === finish) this.waiter = null; });
      return;
    }
    if (req.url === '/result' && req.method === 'POST') {
      const { id, result } = await this.body(req);
      if (this.completed.has(id)) return this.reply(res, 200, { acknowledged: true });
      const pending = this.pending.get(id);
      if (!pending?.dispatched || !result || !Array.isArray(result.content) || result.content.length > 50) return this.reply(res, 409, { error: 'No matching dispatched request' });
      this.completed.add(id);
      if (this.completed.size > 128) this.completed.delete(this.completed.values().next().value);
      pending.finish(null, result);
      return this.reply(res, 200, { acknowledged: true });
    }
    return this.reply(res, 404, { error: 'Unknown route' });
  }

  takeJob() {
    while (this.queue.length) {
      const id = this.queue.shift();
      const item = this.pending.get(id);
      if (!item) continue;
      const required = item.job.guard?.kind ?? (item.job.tool === 'cleanup_safe' ? SAFE_CLEANUP_CAPABILITY : undefined);
      if (required && !this.client?.capabilities.includes(required)) {
        item.finish(new Error('Companion lost scoped-read support or another required capability before dispatch. Nothing was sent; reload the companion.'));
        continue;
      }
      item.dispatched = true;
      return item.job;
    }
    return null;
  }

  call(tool, args, { signal, timeoutMs = 45000, guard, hostOnly = false } = {}) {
    const internalCleanup = tool === 'cleanup_safe' && hostOnly === true && args && Object.keys(args).length === 0;
    if (!TOOL_NAMES.has(tool) && !internalCleanup) return Promise.reject(new Error('Unknown browser tool'));
    if (!this.status.connected) return Promise.reject(new Error('Browser not paired/connected. Run /browser pair and connect the companion on the same computer as pi.'));
    if (signal?.aborted) return Promise.reject(new Error('Browser call cancelled before dispatch'));
    if (this.pending.size >= 16) return Promise.reject(new Error('Browser queue is full'));
    if (internalCleanup && !this.client.capabilities.includes(SAFE_CLEANUP_CAPABILITY)) return Promise.reject(new Error('Companion does not support safe exit cleanup; reload and re-pair.'));
    let guarded;
    if (guard !== undefined) {
      try { guarded = policyGuard(tool, guard); } catch (error) { return Promise.reject(error); }
      if (!this.client.capabilities.includes(guarded.kind)) return Promise.reject(new Error('Companion does not support scoped reads/browsing. Reload the extension and re-pair.'));
    }
    const snapshot = structuredClone(args);
    if (JSON.stringify(snapshot).length > 12000) return Promise.reject(new Error('Browser invocation exceeds 12,000 characters'));
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      let timer;
      const finish = (error, result) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.pending.delete(id);
        this.queue = this.queue.filter(queued => queued !== id);
        error ? reject(error) : resolve(result);
      };
      const abort = () => {
        const sent = this.pending.get(id)?.dispatched;
        finish(new Error(sent ? 'Browser call cancelled after dispatch; it may still finish. Inspect before retrying.' : 'Browser call cancelled before dispatch'));
      };
      this.pending.set(id, { job: { id, tool, args: snapshot, sessionId: this.sessionId, ...(guarded && { guard: guarded }) }, dispatched: false, finish });
      this.queue.push(id);
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => finish(new Error('Browser call timed out; it was not retried. An already-dispatched action may still finish. Inspect before retrying.')), timeoutMs);
      if (signal?.aborted) return abort();
      if (this.waiter) this.waiter(this.takeJob());
    });
  }

  failAll(message) {
    for (const pending of this.pending.values()) pending.finish(new Error(message));
    this.queue.length = 0;
  }

  async stop() {
    this.failAll('Bridge stopped; already-dispatched actions may still finish');
    this.waiter?.(null);
    this.token = randomBytes(32).toString('hex');
    this.client = null;
    const server = this.server;
    this.server = null;
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
}
