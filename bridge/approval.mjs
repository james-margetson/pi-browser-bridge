import { READ_CAPABILITY, READ_TOOLS, BROWSE_CAPABILITY, BROWSE_TOOLS, siteOrigin } from '../companion/scopes.js';

export function approvalText(tool, args, browserName = 'Paired Chrome') {
  const input = JSON.stringify(args, null, 2).replace(/[\p{Cf}\u007f-\u009f]/gu, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  if (input.length > 12000) throw new Error('Invocation too long to show completely; split it into smaller actions');
  const safeName = String(browserName).replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 80);
  return [`Browser: ${safeName}`, 'Target: the companion paired on the same computer as pi (which may be a remote desktop).', `Tool: browser_${tool}`, '', input, '',
    ...(tool === 'eval' ? ['WARNING: JavaScript can perform many operations using the page’s signed-in session. A timeout does not reliably undo side effects.'] : []),
    'Allow this invocation only? This does not create or expand any session permission.'].join('\n');
}

export class ApprovedActions {
  constructor(bridge) {
    this.bridge = bridge; this.tail = Promise.resolve(); this.closed = false;
    this.abort = new AbortController(); this.readAbort = new AbortController();
    this.origins = new Set(); this.browsing = new Set();
  }
  get readOrigins() { return [...this.origins].sort(); }
  get browseOrigins() { return [...this.browsing].sort(); }
  grant(input, kind) {
    if (this.closed) throw new Error('Browser approval controller stopped');
    if (!this.bridge.status.capabilities?.includes(kind)) throw new Error(`Reload Pi Browser Companion and fully restart pi/re-pair: it must support ${kind}.`);
    const origin = siteOrigin(input), collection = kind === BROWSE_CAPABILITY ? this.browsing : this.origins;
    const all = new Set([...this.origins, ...this.browsing]);
    if (!all.has(origin) && all.size >= 32) throw new Error('At most 32 distinct site permissions are supported per session');
    collection.add(origin);
    return origin;
  }
  grantRead(input) { return this.grant(input, READ_CAPABILITY); }
  grantBrowse(input) { return this.grant(input, BROWSE_CAPABILITY); }
  revoke(input, kind) {
    const origin = input === undefined ? undefined : siteOrigin(input);
    const collection = kind === BROWSE_CAPABILITY ? this.browsing : this.origins;
    if (origin === undefined) collection.clear(); else collection.delete(origin);
    this.readAbort.abort(); this.readAbort = new AbortController();
  }
  revokeRead(input) { this.revoke(input, READ_CAPABILITY); }
  revokeBrowse(input) { this.revoke(input, BROWSE_CAPABILITY); }
  call(tool, input, { confirm, signal } = {}) {
    const args = structuredClone(input);
    const combined = signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal;
    const execute = async () => {
      if (this.closed || combined.aborted) throw new Error('Browser action cancelled before dispatch');
      if (!this.bridge.status.connected) throw new Error('Browser not connected. Run /browser pair.');
      if (!confirm) throw new Error('Browser actions require interactive pi approval. Headless calls are not auto-approved.');
      let preview = approvalText(tool, args, this.bridge.status.browser?.name);
      let kind, origins;
      const readable = [...new Set([...this.readOrigins, ...(this.bridge.status.capabilities?.includes(BROWSE_CAPABILITY) ? this.browseOrigins : [])])].sort();
      if (READ_TOOLS.includes(tool) && readable.length && this.bridge.status.capabilities?.includes(READ_CAPABILITY)) { kind = READ_CAPABILITY; origins = readable; }
      else if (BROWSE_TOOLS.includes(tool) && this.browsing.size && this.bridge.status.capabilities?.includes(BROWSE_CAPABILITY)) { kind = BROWSE_CAPABILITY; origins = this.browseOrigins; }
      if (tool === 'navigate') {
        // Creating the first working tab always asks. A target outside an approved
        // origin is never dispatched automatically, even if the current site is allowed.
        let target;
        try { const url = new URL(args.url); if (!url.username && !url.password) target = url.origin; } catch {}
        if (!Number.isSafeInteger(args.tabId) || !origins?.includes(target)) kind = undefined;
      }
      if (kind) {
        const guard = { kind, origins };
        const readSignal = AbortSignal.any([combined, this.readAbort.signal]);
        const result = await this.bridge.call(tool, args, { signal: readSignal, guard });
        if (readSignal.aborted || this.closed) throw new Error('Session permission revoked/cancelled; result discarded');
        if (!result.is_error) {
          const scope = kind === BROWSE_CAPABILITY ? result.browseScope : result.readScope;
          const active = kind === BROWSE_CAPABILITY ? this.browsing : new Set([...this.origins, ...this.browsing]);
          if (scope?.kind !== kind || !origins.includes(scope?.origin) || !active.has(scope.origin)) throw new Error('Companion did not attest an active site scope. Result withheld; reload the companion before retrying.');
          return result;
        }
        // Only an explicit rejection BEFORE an operation may lead to a separate
        // human decision. Redirects/state changes after navigation/scroll, missing
        // attestations, timeouts and transport errors MUST NOT replay an action.
        if (result.error_code !== 'BROWSE_SCOPE_MISMATCH' && !(READ_TOOLS.includes(tool) && result.error_code === 'READ_SCOPE_MISMATCH')) return result;
        preview += '\nThe session guard rejected this tab/document before execution. Check the current browser tab before approving this separate invocation.';
      }
      if (combined.aborted || this.closed) throw new Error('Browser action cancelled before approval');
      const accepted = await new Promise((resolve, reject) => {
        const abort = () => reject(new Error('Browser approval cancelled before dispatch'));
        combined.addEventListener('abort', abort, { once: true });
        Promise.resolve().then(() => combined.aborted ? false : confirm(preview, combined)).then(resolve, reject).finally(() => combined.removeEventListener('abort', abort));
        if (combined.aborted) abort();
      });
      if (accepted !== true) throw new Error('Browser action denied; nothing was dispatched');
      if (this.closed || combined.aborted) throw new Error('Browser action cancelled before dispatch');
      return this.bridge.call(tool, args, { signal: combined });
    };
    const result = this.tail.catch(() => {}).then(execute); this.tail = result; return result;
  }
  stop() { this.closed = true; this.origins.clear(); this.browsing.clear(); this.readAbort.abort(); this.abort.abort(); }
}
