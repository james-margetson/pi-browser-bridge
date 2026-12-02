import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { LocalBridge } from '../bridge/server.mjs';
import { CATALOG } from '../bridge/catalog.mjs';
import { ApprovedActions } from '../bridge/approval.mjs';
import { toPiResult } from '../bridge/results.mjs';
import { READ_CAPABILITY, BROWSE_CAPABILITY, SAFE_CLEANUP_CAPABILITY, siteOrigin } from '../companion/scopes.js';
import { BROWSER_GUIDELINES } from '../bridge/guidelines.mjs';
import { cleanupOwnedTabs } from '../bridge/cleanup.mjs';
import { cleanupOnExit } from '../bridge/exit-cleanup.mjs';
import { VERSION } from '../bridge/build-info.mjs';

const companionPath = join(dirname(dirname(fileURLToPath(import.meta.url))), 'companion');
const outputDir = join(homedir(), '.pi', 'agent', 'browser-bridge', 'outputs');
const usage = 'status|path|pair|test|cleanup|auto-close on|off|keep TABID|release TABID|forget|permissions|allow-read ORIGIN|allow-browse ORIGIN|revoke-read [ORIGIN|all]|revoke-browse [ORIGIN|all]|scripts|stop|start';

export default function (pi: ExtensionAPI) {
  let bridge: LocalBridge | undefined;
  let approvals: ApprovedActions | undefined;
  let starting: Promise<void> | undefined;
  let disabled = false;
  let scriptsEnabled = false;
  let autoClose = false;

  async function exitCleanup(ctx?: ExtensionContext) {
    const enabled = autoClose;
    autoClose = false; // Consent is for this pairing/session only.
    const report = await cleanupOnExit(bridge, { enabled });
    if (enabled && ctx?.hasUI) {
      try {
        ctx.ui.notify(report.error
          ? `Automatic cleanup: ${report.error} Inspect Chrome; no retry was made.`
          : `Automatic cleanup: closed ${report.closed?.length ?? 0}; left ${report.skipped?.length ?? 0} kept/edited/form-bearing/uncertain tab(s) open.`, report.error ? 'warning' : 'info');
      } catch { /* UI teardown must never prevent bridge/token cleanup. */ }
    }
  }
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
  async function stop(ctx?: ExtensionContext) {
    approvals?.stop();
    if (starting) await starting.catch(() => {});
    approvals?.stop();
    await exitCleanup(ctx);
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
  // pi may already have stopped its TUI. Never render notifications here.
  pi.on('session_shutdown', async () => { disabled = true; scriptsEnabled = false; await stop(); });

  pi.registerCommand('browser', {
    description: 'Pi Browser Bridge: pair, status, cleanup, auto-close on|off, keep/release TABID, permissions, allow-read/allow-browse ORIGIN, revoke-read/revoke-browse [ORIGIN|all], scripts, stop',
    handler: async (input, ctx) => {
      const [verb, ...words] = input.trim().split(/\s+/);
      const action = verb || 'status', argument = words.join(' ');
      try {
        if (action === 'path') { ctx.ui.notify(`Load this folder unpacked in Chrome:\n${companionPath}`, 'info'); return; }
        if (action === 'stop') {
          disabled = true; scriptsEnabled = false;
          await stop(ctx);
          ctx.ui.setStatus('pi-browser-bridge', 'Pi Browser: stopped');
          ctx.ui.notify('Bridge stopped and invitation invalidated. Already-dispatched actions may still finish. Tabs not closed by enabled safe cleanup were left open.', 'info');
          return;
        }
        if (action === 'start' || action === 'pair') disabled = false;
        await ensureStarted();
        if (action === 'pair' || action === 'forget') {
          requireUI(ctx);
          // Human commands only: no model tool returns credentials or enables cleanup.
          approvals!.stop();
          await exitCleanup(ctx);
          bridge!.resetPairing();
          approvals = new ApprovedActions(bridge);
          scriptsEnabled = false;
          if (action === 'forget') {
            ctx.ui.notify('Pairing revoked. Use /browser pair to reconnect. Tabs not closed by enabled safe cleanup were left open.', 'info');
            return;
          }
          await ctx.ui.editor('PRIVATE: copy JSON into Pi Browser Companion; never paste into chat. Close this editor when done.', JSON.stringify(bridge!.invitation(), null, 2));
          ctx.ui.setStatus('pi-browser-bridge', 'Pi Browser: pairing issued');
          return;
        }
        if (action === 'auto-close') {
          requireUI(ctx);
          if (argument === 'off') { autoClose = false; ctx.ui.notify('Automatic cleanup disabled. Already-dispatched closes cannot be undone.', 'info'); return; }
          if (argument !== 'on') { ctx.ui.notify(`Automatic cleanup: ${autoClose ? 'on for this pairing/session' : 'off'}. Use /browser auto-close on|off.`, 'info'); return; }
          if (!bridge!.status.connected || !bridge!.status.capabilities?.includes(SAFE_CLEANUP_CAPABILITY)) throw new Error('Safe cleanup requires an updated, paired companion. Fully restart pi, reload the companion and re-pair.');
          const gate = approvals!, pairing = bridge!.sessionId;
          if (await ctx.ui.confirm('Enable safe tab cleanup for this pairing/session?', [
            'On graceful pi/session exit (including reload, new/resume/fork), /browser stop, forget or re-pair, close only unkept tabs created by this pairing.',
            'Personal/older-pairing tabs, kept tabs, and detected edits, forms/editors, loading or unmonitored pages are left open.',
            'Conservative and best effort: custom unsaved state or last-moment edits cannot always be detected. Mark important tabs with /browser keep TABID or browser_tabs action=keep.',
            'No guarantee after crashes, force-kills or disconnection. A dispatched close may finish after a timeout; it is never replayed.',
            'Off by default. Consent expires when this pairing/session ends. Disable with /browser auto-close off.',
          ].join('\n')) !== true) return;
          if (gate !== approvals || gate.closed || pairing !== bridge!.sessionId) throw new Error('Pairing changed; automatic cleanup was not enabled.');
          autoClose = true;
          ctx.ui.notify('Safe automatic cleanup enabled for this pairing/session. Kept and uncertain tabs stay open.', 'info');
          return;
        }
        if (action === 'keep' || action === 'release') {
          requireUI(ctx);
          if (!/^\d+$/.test(argument) || !Number.isSafeInteger(Number(argument))) throw new Error(`Usage: /browser ${action} TABID`);
          if (action === 'release' && await ctx.ui.confirm('Remove this tab’s keep-open protection?', `Tab ${argument} may then be closed by enabled automatic cleanup or reused by approved browsing. Unsaved/uncertain tabs are still skipped by automatic cleanup.`) !== true) return;
          const result = await bridge!.call('tabs', { action, tabId: Number(argument) });
          if (result.is_error) throw new Error('Could not change tab protection; inspect the tab/pairing.');
          ctx.ui.notify(`Tab ${argument}: ${action === 'keep' ? 'kept open (protected from automatic cleanup/reuse)' : 'keep-open protection removed'}.`, 'info');
          return;
        }
        if (action === 'allow-read' || action === 'allow-browse') {
          requireUI(ctx);
          const browsing = action === 'allow-browse';
          if (!bridge!.status.connected) throw new Error('Pair the intended browser before granting a site permission.');
          if (!bridge!.status.capabilities?.includes(browsing ? BROWSE_CAPABILITY : READ_CAPABILITY)) throw new Error('Scoped reads/browsing unavailable. Fully restart pi (not only /reload), reload the companion at chrome://extensions and pair again.');
          const requested = argument || await ctx.ui.input('Allow access for which exact HTTP(S) origin?', 'https://www.bbc.co.uk');
          if (!requested) return;
          const origin = siteOrigin(requested), gate = approvals!, pairing = bridge!.sessionId;
          if (await ctx.ui.confirm(`Allow ${browsing ? 'navigation/scrolling/reads' : 'read-only access'} on ${origin} for this session?`, [
            `Exact origin: ${origin}`,
            'Allows browser_read, browser_find and browser_screenshot without separate prompts on companion-owned tabs at this exact top-level origin.',
            'Covers all paths on this scheme/hostname/port, not other subdomains or sites. Screenshots can include embedded third-party content.',
            'Content can include signed-in/private page data and may enter pi/model history. Grant only sites you trust.',
            browsing
              ? 'Also allows navigation/scrolling on existing owned tabs at granted origins. New tabs, clicks, typing, keys, JavaScript and tab operations STILL ask. Kept, edited, filled/editor-bearing or unmonitored tabs require individual navigation approval.'
              : 'Navigation, clicks, typing, scrolling, keys, JavaScript and tab operations STILL ask unless separately covered by an explicit browsing grant.',
            ...(browsing ? ['Not a read-only sandbox: URL requests and scroll handlers may trigger site-side effects. Redirects may contact another origin, but outside-origin content is withheld and navigation is NOT replayed.'] : []),
            `Expires on session teardown (exit/reload/new/resume/fork), stop, forget or re-pair. Revoke with /browser ${browsing ? 'revoke-browse' : 'revoke-read'}.`,
          ].join('\n')) !== true) return;
          if (gate !== approvals || pairing !== bridge!.sessionId) throw new Error('Pairing changed while the dialog was open; no grant added.');
          if (browsing) gate.grantBrowse(origin); else gate.grantRead(origin);
          ctx.ui.setStatus('pi-browser-bridge', `Pi Browser: ${gate.readOrigins.length} read / ${gate.browseOrigins.length} browse site(s)`);
          ctx.ui.notify(`${browsing ? 'Navigation/scrolling/reads' : 'Read/find/screenshots'} allowed on ${origin} for this paired pi session. Other actions still ask.`, 'info');
          return;
        }
        if (action === 'revoke-read' || action === 'revoke-browse') {
          if (action === 'revoke-browse') approvals!.revokeBrowse(!argument || argument === 'all' ? undefined : argument);
          else approvals!.revokeRead(!argument || argument === 'all' ? undefined : argument);
          ctx.ui.notify(`${action === 'revoke-browse' ? 'Browsing' : 'Read-only'} permission revoked${argument && argument !== 'all' ? ': ' + siteOrigin(argument) : ' for all sites'}. Grant-backed calls cancelled; dispatched actions may still finish. Separate grants of the other kind remain active.`, 'info');
          return;
        }
        if (action === 'permissions') {
          ctx.ui.notify([
            'Read-only session permissions (read/find/screenshots):', ...(approvals!.readOrigins.length ? approvals!.readOrigins : ['None.']),
            'Browsing session permissions (navigation/scrolling/reads on existing tabs):', ...(approvals!.browseOrigins.length ? approvals!.browseOrigins : ['None.']),
            'New tabs, clicks, typing, keys, JavaScript and other tab operations require individual approval.',
            `Safe exit cleanup: ${autoClose ? 'on for this pairing/session' : 'off'}.`,
            'Use /browser allow-read|allow-browse ORIGIN; /browser revoke-read|revoke-browse [ORIGIN|all]. Revoking one kind does not revoke the other.',
          ].join('\n'), 'info');
          return;
        }
        if (action === 'scripts') {
          requireUI(ctx);
          if (scriptsEnabled) scriptsEnabled = false;
          else scriptsEnabled = await ctx.ui.confirm('Enable page JavaScript for this pi session?', 'This enables browser_eval. Approved expressions can act through logged-in web sessions, send network requests and perform many operations. Each expression still requires its own approval. Do not enable this for untrusted pages.');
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
            'Kept, personal and earlier-pairing tabs were not selected for cleanup.',
          ].join('\n'), report.interrupted ? 'warning' : 'info');
          return;
        }
        if (action === 'test') {
          requireUI(ctx);
          const converted = toPiResult(await bridge!.call('tabs', { action: 'list' }), { tool: 'tabs', outputDir });
          pi.sendMessage({ customType: 'pi-browser-connection-test', content: converted.content, display: true });
          ctx.ui.setStatus('pi-browser-bridge', 'Pi Browser: connected');
          return;
        }
        if (!['status', 'start'].includes(action)) throw new Error(`Usage: /browser ${usage}`);
        ctx.ui.notify([
          `Pi Browser Bridge ${VERSION} — independent local companion; no Claude account.`,
          `Companion version: ${bridge!.status.browser?.version ?? 'unknown (restart/re-pair after upgrade)'}.`,
          `Connection: ${bridge!.status.connected ? 'paired' : 'not paired'}. Browser: ${bridge!.status.browser?.name ?? 'none'}.`,
          'Chrome must be on the same computer as pi, even on a remote desktop.',
          `Read-only sites: ${approvals!.readOrigins.join(', ') || 'none'}. /browser allow-read ORIGIN reduces read/find/screenshot prompts.`,
          `Browsing sites: ${approvals!.browseOrigins.join(', ') || 'none'}. /browser allow-browse ORIGIN covers navigation/scrolling/reads on existing tabs.`,
          `Safe exit cleanup: ${autoClose ? 'on for this pairing/session' : 'off'}. /browser auto-close on|off; /browser keep TABID preserves an owned tab.`,
          'New tabs, clicks, typing, keys, scripts and other tab operations still ask. There is no skip-all mode.',
          `Page JavaScript: ${scriptsEnabled ? 'enabled' : 'disabled'}. Run /browser path and /browser pair to get started.`,
        ].join('\n'), 'info');
      } catch (error) { ctx.ui.notify(`Pi Browser Bridge: ${error instanceof Error ? error.message : String(error)}`, 'error'); }
    },
  });

  for (const tool of CATALOG) {
    pi.registerTool({
      name: `browser_${tool.name}`, label: `Pi Browser · ${tool.name}`,
      description: `${tool.description}\nIndependent local companion, not Claude’s Chrome integration. Requires pairing. Human-granted exact-site/session permissions may cover reads/find/screenshots, or navigation/scrolling/reads on existing tabs. New tabs, clicks, typing, keys, scripts and other tab operations still require individual pi approval. Text limited to 50 KB / 2000 lines.`,
      parameters: Type.Unsafe<Record<string, unknown>>(tool.inputSchema),
      async execute(_id, args, signal, _onUpdate, ctx) {
        await ensureStarted();
        if (tool.name === 'eval' && !scriptsEnabled) throw new Error('Page JavaScript is disabled. The user must explicitly enable /browser scripts; never enable it through shell/config changes.');
        return toPiResult(await approvals!.call(tool.name, args, {
          signal,
          confirm: ctx.hasUI ? (preview: string, approvalSignal: AbortSignal) => ctx.ui.confirm(`Pi Browser: allow ${tool.name}?`, preview, { signal: approvalSignal }) : undefined,
        }), { tool: tool.name, outputDir });
      },
    });
  }
  pi.registerTool({
    name: 'browser', label: 'Pi Browser Bridge status',
    description: 'Show the standalone pi browser connection status. No Claude account needed. Does not reveal pairing secrets. Use /browser path and /browser pair in interactive pi to install/pair the companion. Real browser control uses browser_* tools.',
    promptSnippet: 'Control session-owned Chrome tabs through the local Pi Browser Companion',
    promptGuidelines: [...BROWSER_GUIDELINES], parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: 'text', text: JSON.stringify({ name: 'Pi Browser Bridge', version: VERSION, ...(bridge?.status ?? { running: false, connected: false }), scriptsEnabled, autoClose, readOrigins: approvals?.readOrigins ?? [], browseOrigins: approvals?.browseOrigins ?? [], setup: '/browser path, then /browser pair' }, null, 2) }], details: {} };
    },
  });
}
