import { READ_CAPABILITY, READ_TOOLS, siteOrigin } from '../companion/scopes.js';

export function approvalText(tool, args, browserName = 'Paired Chrome') {
  const input = JSON.stringify(args, null, 2).replace(/[\p{Cf}\u007f-\u009f]/gu, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  if (input.length > 12000) throw new Error('Invocation too long to show completely; split it into smaller actions');
  const safeName = String(browserName).replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 80);
  return [
    `Browser: ${safeName}`,
    'Target: the companion paired on the same computer as pi (which may be a remote desktop).',
    `Tool: browser_${tool}`,
    '', input, '',
    ...(tool === 'eval' ? ['WARNING: JavaScript can perform many operations using the page’s signed-in session. A timeout does not reliably undo side effects.'] : []),
    'Allow this invocation only? This does not create or expand any session permission.',
  ].join('\n');
}

export class ApprovedActions {
  constructor(bridge) {
    this.bridge = bridge;
    this.tail = Promise.resolve();
    this.closed = false;
    this.abort = new AbortController();
    this.readAbort = new AbortController();
    this.origins = new Set();
  }
  get readOrigins() { return [...this.origins].sort(); }
  grantRead(input) {
    if (this.closed) throw new Error('Browser approval controller stopped');
    if (!this.bridge.status.capabilities?.includes(READ_CAPABILITY)) throw new Error('Reload Pi Browser Companion in chrome://extensions and re-pair: it must support scoped-reads-v1 before session reads can be enabled.');
    const origin = siteOrigin(input);
    if (!this.origins.has(origin) && this.origins.size >= 32) throw new Error('At most 32 site read permissions are supported per session');
    this.origins.add(origin);
    return origin;
  }
  revokeRead(input) {
    const origin = input === undefined ? undefined : siteOrigin(input);
    if (origin === undefined) this.origins.clear();
    else this.origins.delete(origin);
    // Cancel in-flight grant-backed reads, without revoking separate one-call approvals.
    this.readAbort.abort();
    this.readAbort = new AbortController();
  }
  call(tool, input, { confirm, signal } = {}) {
    const args = structuredClone(input);
    const combined = signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal;
    const execute = async () => {
      if (this.closed || combined.aborted) throw new Error('Browser action cancelled before dispatch');
      if (!this.bridge.status.connected) throw new Error('Browser not connected. Run /browser pair.');
      if (!confirm) throw new Error('Browser actions require interactive pi approval. Headless calls are not auto-approved.');
      let preview = approvalText(tool, args, this.bridge.status.browser?.name);
      if (READ_TOOLS.includes(tool) && this.origins.size && this.bridge.status.capabilities?.includes(READ_CAPABILITY)) {
        const guard = { kind: READ_CAPABILITY, origins: this.readOrigins };
        const readSignal = AbortSignal.any([combined, this.readAbort.signal]);
        const result = await this.bridge.call(tool, args, { signal: readSignal, guard });
        if (readSignal.aborted || this.closed) throw new Error('Read-only session permission revoked/cancelled; result discarded');
        if (!result.is_error) {
          if (result.readScope?.kind !== READ_CAPABILITY || !guard.origins.includes(result.readScope?.origin) || !this.origins.has(result.readScope.origin)) throw new Error('Companion did not attest an active read-only site scope. Result withheld; reload the companion before retrying.');
          return result;
        }
        // Only this explicit pre/post scope rejection can fall through to a human
        // approval. Timeouts, transport errors, stale refs and unknown errors are
        // never retried. The rejected read returned no page text/image content.
        if (result.error_code !== 'READ_SCOPE_MISMATCH') return result;
        preview += '\nThe session read guard rejected this tab/document. Check the current browser tab before approving this separate one-call read.';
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
    const result = this.tail.catch(() => {}).then(execute);
    this.tail = result;
    return result;
  }
  stop() { this.closed = true; this.origins.clear(); this.readAbort.abort(); this.abort.abort(); }
}
