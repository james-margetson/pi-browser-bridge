import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { LocalBridge } from '../bridge/server.mjs';
import { CATALOG } from '../bridge/catalog.mjs';
import { ApprovedActions } from '../bridge/approval.mjs';
import { toPiResult } from '../bridge/results.mjs';
import { READ_CAPABILITY, siteOrigin } from '../companion/scopes.js';
import { BROWSER_GUIDELINES } from '../bridge/guidelines.mjs';
import { cleanupOwnedTabs } from '../bridge/cleanup.mjs';
import { VERSION } from '../bridge/build-info.mjs';

const companionPath = join(dirname(dirname(fileURLToPath(import.meta.url))), 'companion');
const outputDir = join(homedir(), '.pi', 'agent', 'browser-bridge', 'outputs');

export default function (pi: ExtensionAPI) {
  let bridge: LocalBridge | undefined;
  let approvals: ApprovedActions | undefined;
  let starting: Promise<void> | undefined;
  let disabled = false;
  let scriptsEnabled = false;

  async function ensureStarted() {
    if (disabled) throw new Error('Pi Browser Bridge is stopped. Run /browser start or /browser pair to enable it.');
    if (bridge?.status.running) return;
    starting ??= (async () => {
      approvals?.stop();
      await bridge?.stop();
      bridge = new LocalBridge();
      await bridge.start();
      approvals = new ApprovedActions(bridge);
    })().finally(() => { starting = undefined; });
    await starting;
  }
  async function stop() {
    approvals?.stop();
    if (starting) await starting.catch(() => {});
    approvals?.stop();
    await bridge?.stop();
    bridge = undefined;
    approvals = undefined;
  }
  function requireUI(ctx: ExtensionContext) {
    if (!ctx.hasUI) throw new Error('Use interactive pi for pairing and browser approvals.');
  }

  pi.on('session_start', async (_event, ctx) => {
    try {
      await ensureStarted();
      ctx.ui.setStatus('pi-browser-bridge', 'Pi Browser: /browser pair');
    } catch (error) { ctx.ui.notify(`Pi Browser Bridge: ${error instanceof Error ? error.message : String(error)}`, 'warning'); }
  });
  pi.on('session_shutdown', async () => { disabled = true; scriptsEnabled = false; await stop(); });

  pi.registerCommand('browser', {
    description: 'Pi Browser Bridge: pair, status, cleanup, permissions, allow-read ORIGIN, revoke-read [ORIGIN|all], scripts, stop',
    handler: async (input, ctx) => {
      const [verb, ...words] = input.trim().split(/\s+/);
      const action = verb || 'status';
      const argument = words.join(' ');
      try {
        if (action === 'path') { ctx.ui.notify(`Load this folder unpacked in Chrome:\n${companionPath}`, 'info'); return; }
        if (action === 'stop') {
          disabled = true;
          scriptsEnabled = false;
          await stop();
          ctx.ui.setStatus('pi-browser-bridge', 'Pi Browser: stopped');
          ctx.ui.notify('Bridge stopped and invitation invalidated. Already-dispatched actions may still finish. Owned tabs were left open.', 'info');
          return;
        }
        if (action === 'start' || action === 'pair') disabled = false;
        await ensureStarted();
        if (action === 'pair') {
          requireUI(ctx);
          // Revoke any prior invitation/browser before showing a new secret.
          // This is a human command only; no model tool returns pairing credentials.
          approvals!.stop();
          bridge!.resetPairing();
          approvals = new ApprovedActions(bridge);
          scriptsEnabled = false;
          await ctx.ui.editor('PRIVATE: copy JSON into Pi Browser Companion; never paste into chat. Close this editor when done.', JSON.stringify(bridge!.invitation(), null, 2));
          ctx.ui.setStatus('pi-browser-bridge', 'Pi Browser: pairing issued');
          return;
        }
        if (action === 'forget') {
          approvals!.stop();
          bridge!.resetPairing();
          approvals = new ApprovedActions(bridge);
          scriptsEnabled = false;
          ctx.ui.notify('Pairing revoked. Use /browser pair to reconnect. Existing tabs are not automatically closed.', 'info');
          return;
        }
        if (action === 'allow-read') {
          requireUI(ctx);
          if (!bridge!.status.connected) throw new Error('Pair the intended browser before granting a site permission.');
          if (!bridge!.status.capabilities?.includes(READ_CAPABILITY)) throw new Error('Scoped reads are unavailable. Fully restart pi (not only /reload), reload Pi Browser Companion at chrome://extensions, and pair again.');
          const requested = argument || await ctx.ui.input('Allow read/find/screenshots for which exact HTTP(S) origin?', 'https://www.bbc.co.uk');
          if (!requested) return;
          const origin = siteOrigin(requested);
          const gate = approvals!;
          const pairing = bridge!.sessionId;
          const accepted = await ctx.ui.confirm(`Allow read-only access to ${origin} for this session?`, [
            `Exact origin: ${origin}`,
            'Allows browser_read, browser_find and browser_screenshot without a separate prompt on companion-owned tabs at this exact top-level origin.',
            'Covers all paths on this scheme/hostname/port, not other subdomains or sites. Screenshots can include embedded third-party content.',
            'Content can include signed-in/private page data and may enter pi/model history. Grant only sites you trust.',
            'Navigation, clicks, typing, scrolling, keys, JavaScript, and tab operations STILL require approval.',
            'The companion verifies the origin before returning data; redirects outside this scope still need a fresh approval.',
            'Expires on pi reload/exit, stop, forget, or re-pair. Revoke with /browser revoke-read.',
          ].join('\n'));
          if (accepted !== true) return;
          if (gate !== approvals || pairing !== bridge!.sessionId) throw new Error('Browser pairing changed while the permission dialog was open; no grant was added.');
          gate.grantRead(origin);
          ctx.ui.setStatus('pi-browser-bridge', `Pi Browser: reads allowed on ${gate.readOrigins.length} site(s)`);
          ctx.ui.notify(`Read/find/screenshots allowed on ${origin} for this paired pi session. Other actions still ask.`, 'info');
          return;
        }
        if (action === 'revoke-read') {
          approvals!.revokeRead(!argument || argument === 'all' ? undefined : argument);
          ctx.ui.notify(`Read-only permission revoked${argument && argument !== 'all' ? ': ' + siteOrigin(argument) : ' for all sites'}. Grant-backed reads in flight were cancelled; previously returned content is not erased.`, 'info');
          ctx.ui.setStatus('pi-browser-bridge', `Pi Browser: ${approvals!.readOrigins.length} read site(s)`);
          return;
        }
        if (action === 'permissions') {
          ctx.ui.notify([
            'Read-only session permissions (read/find/screenshots):',
            ...(approvals!.readOrigins.length ? approvals!.readOrigins : ['None — each invocation will ask.']),
            'All other browser actions still require individual approval.',
            'Use /browser allow-read https://example.com or /browser revoke-read [ORIGIN|all].',
          ].join('\n'), 'info');
          return;
        }
        if (action === 'scripts') {
          requireUI(ctx);
          if (scriptsEnabled) scriptsEnabled = false;
          else scriptsEnabled = await ctx.ui.confirm('Enable page JavaScript for this pi session?', 'This enables browser_eval. Approved expressions can act through logged-in web sessions, send network requests, and perform many operations. Each expression still requires its own approval. Do not enable this for untrusted pages.');
          ctx.ui.notify(`Page JavaScript: ${scriptsEnabled ? 'enabled for this session' : 'disabled'}`, scriptsEnabled ? 'warning' : 'info');
          return;
        }
        if (action === 'cleanup') {
          requireUI(ctx);
          const report = await cleanupOwnedTabs(bridge!, {
            signal: ctx.signal,
            confirm: (preview: string, signal?: AbortSignal) => ctx.ui.confirm('Close listed Pi Browser tabs?', preview, { signal }),
          });
          if (report.cancelled) { ctx.ui.notify('Cleanup cancelled. No tabs were closed.', 'info'); return; }
          ctx.ui.notify([
            `Closed ${report.closed.length} current-pairing tab(s). Skipped ${report.skipped.length} changed/unavailable tab(s).`,
            ...(report.interrupted ? [`Cleanup stopped: ${report.interrupted}`, `Remaining or uncertain tab IDs: ${report.remainingOrUncertain.join(', ')}. Inspect before retrying.`] : []),
            'Personal tabs and earlier-pairing tabs were not selected for cleanup.',
          ].join('\n'), report.interrupted ? 'warning' : 'info');
          return;
        }
        if (action === 'test') {
          // A command explicitly issued by the human, not a model-callable bypass.
          requireUI(ctx);
          const result = await bridge!.call('tabs', { action: 'list' });
          const converted = toPiResult(result, { tool: 'tabs', outputDir });
          pi.sendMessage({ customType: 'pi-browser-connection-test', content: converted.content, display: true });
          ctx.ui.setStatus('pi-browser-bridge', 'Pi Browser: connected');
          return;
        }
        if (!['status', 'start'].includes(action)) throw new Error('Usage: /browser status|path|pair|test|cleanup|forget|permissions|allow-read ORIGIN|revoke-read [ORIGIN|all]|scripts|stop|start');
        ctx.ui.notify([
          `Pi Browser Bridge ${VERSION} — independent local companion; no Claude account.`,
          `Companion version: ${bridge!.status.browser?.version ?? 'unknown (restart/re-pair after an upgrade)'}.`,
          `Connection: ${bridge!.status.connected ? 'paired' : 'not paired'}. Browser: ${bridge!.status.browser?.name ?? 'none'}.`,
          'Chrome must be on the same computer as pi, even if pi runs on a remote desktop.',
          `Read-only site permissions: ${approvals!.readOrigins.join(', ') || 'none'}. Use /browser allow-read ORIGIN to reduce read/find/screenshot prompts.`,
          'Other model browser actions still require explicit approval. Page JavaScript is off unless you enable it.',
          `Page JavaScript: ${scriptsEnabled ? 'enabled' : 'disabled'}. Run /browser path and /browser pair to get started.`,
        ].join('\n'), 'info');
      } catch (error) { ctx.ui.notify(`Pi Browser Bridge: ${error instanceof Error ? error.message : String(error)}`, 'error'); }
    },
  });

  for (const tool of CATALOG) {
    pi.registerTool({
      name: `browser_${tool.name}`,
      label: `Pi Browser · ${tool.name}`,
      description: `${tool.description}\nIndependent local companion, not Claude’s Chrome integration. Requires pairing. Read/find/screenshots may use a human-granted exact-site/session permission; all other invocations require individual approval in pi. Text limited to 50 KB / 2000 lines.`,
      parameters: Type.Unsafe<Record<string, unknown>>(tool.inputSchema),
      async execute(_id, args, signal, _onUpdate, ctx) {
        await ensureStarted();
        if (tool.name === 'eval' && !scriptsEnabled) throw new Error('Page JavaScript is disabled. The user must explicitly enable it with /browser scripts; never enable it through shell/config changes.');
        return toPiResult(await approvals!.call(tool.name, args, {
          signal,
          confirm: ctx.hasUI ? (preview: string, approvalSignal: AbortSignal) => ctx.ui.confirm(`Pi Browser: allow ${tool.name}?`, preview, { signal: approvalSignal }) : undefined,
        }), { tool: tool.name, outputDir });
      },
    });
  }

  pi.registerTool({
    name: 'browser', label: 'Pi Browser Bridge status',
    description: 'Show the standalone pi browser connection status. No Claude account is needed. Does not reveal the pairing secret. Use /browser path and /browser pair in interactive pi to install/pair the companion. Real browser control uses browser_* tools.',
    promptSnippet: 'Control session-owned Chrome tabs through the local Pi Browser Companion',
    promptGuidelines: [...BROWSER_GUIDELINES],
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: 'text', text: JSON.stringify({ name: 'Pi Browser Bridge', version: VERSION, ...(bridge?.status ?? { running: false, connected: false }), scriptsEnabled, readOrigins: approvals?.readOrigins ?? [], setup: '/browser path, then /browser pair' }, null, 2) }], details: {} };
    },
  });
}
