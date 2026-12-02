import { policyGuard, assertReadOrigin, scopeError, scopeAttestation } from './scopes.js';

const text = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const validId = id => Number.isInteger(id) && id >= 0;
export function validUrl(input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only HTTP(S) URLs without embedded credentials are supported');
  return url.href;
}

export class BrowserEngine {
  constructor(api = chrome) { this.api = api; }

  async state(sessionId) {
    const { owned } = await this.api.storage.session.get('owned');
    return owned?.sessionId === sessionId ? owned : { sessionId, tabIds: [], groupId: null };
  }

  async save(state) { await this.api.storage.session.set({ owned: state }); }

  async ownedTab(sessionId, id, { page = false, guard } = {}) {
    if (!validId(id)) throw new Error('A companion-owned tabId is required');
    const state = await this.state(sessionId);
    if (!state.tabIds.includes(id)) throw new Error('Refusing access to a tab not created by this pi session');
    const tab = await this.api.tabs.get(id);
    if (tab.groupId !== state.groupId) throw new Error('Tab was moved out of its Pi Browser group; refusing access');
    if (guard) {
      assertReadOrigin(guard, tab.url || tab.pendingUrl);
      if (tab.pendingUrl) assertReadOrigin(guard, tab.pendingUrl);
    }
    if (page) validUrl(tab.url || tab.pendingUrl);
    return tab;
  }

  async protect(sessionId, id, keep) {
    await this.ownedTab(sessionId, id);
    const state = await this.state(sessionId);
    state.keptTabIds = (state.keptTabIds ?? []).filter(tabId => tabId !== id);
    if (keep) state.keptTabIds.push(id);
    await this.save(state);
  }

  async touch(sessionId, id) {
    const state = await this.state(sessionId);
    state.touchedTabIds = [...new Set([...(state.touchedTabIds ?? []), id])];
    await this.save(state);
  }

  async armSafety(sessionId, id) {
    await this.ownedTab(sessionId, id, { page: true });
    await this.api.scripting.executeScript({ target: { tabId: id }, world: 'ISOLATED', files: ['lifecycle.js'] });
  }

  async safety(sessionId, id, { navigation = false, guard } = {}) {
    const tab = await this.ownedTab(sessionId, id, { guard });
    const state = await this.state(sessionId);
    if (state.keptTabIds?.includes(id) || state.touchedTabIds?.includes(id) || tab.status !== 'complete' || tab.pendingUrl) return { safe: false };
    if (tab.url === 'about:blank') return { safe: true, documentId: 'blank', url: tab.url };
    validUrl(tab.url);
    const result = await this.api.scripting.executeScript({ target: { tabId: id }, world: 'ISOLATED', args: [navigation, guard?.origins ?? null], func: (allowEmptyForms, origins) => {
      if (origins && !origins.includes(location.origin)) return { safe: false };
      const life = globalThis.__piBrowserLife;
      const editable = !!document.querySelector('form,input:not([type="hidden"]),textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"]');
      const filled = allowEmptyForms && [...document.querySelectorAll('input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]),textarea,select')].some(el =>
        el.tagName === 'SELECT' ? [...el.options].some(option => option.selected !== option.defaultSelected)
          : ['checkbox', 'radio'].includes(el.type) ? el.checked !== el.defaultChecked
            : !!el.value);
      const editor = !!document.querySelector('[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"]');
      return { safe: !!life && !life.dirty && (!editable || (allowEmptyForms && !filled && !editor)) && document.readyState === 'complete', documentId: life?.documentId, url: location.href };
    } });
    return result[0]?.result ?? { safe: false };
  }

  async safeCleanup(sessionId) {
    const snapshot = await this.state(sessionId);
    const closed = [], skipped = [];
    const deadline = Date.now() + 2500;
    for (const id of snapshot.tabIds.slice(0, 20)) {
      if (Date.now() > deadline) { skipped.push(id); continue; }
      try {
        const first = await this.safety(sessionId, id);
        const second = await this.safety(sessionId, id);
        if (Date.now() > deadline || !first.safe || !second.safe || !first.documentId || first.documentId !== second.documentId || first.url !== second.url) { skipped.push(id); continue; }
        await this.ownedTab(sessionId, id); // Re-check group/session membership immediately before closing.
        const current = await this.state(sessionId);
        if (Date.now() > deadline || !current.tabIds.includes(id) || current.keptTabIds?.includes(id) || current.touchedTabIds?.includes(id)) { skipped.push(id); continue; }
        await this.api.tabs.remove(id);
        closed.push(id);
      } catch { skipped.push(id); }
    }
    skipped.push(...snapshot.tabIds.slice(20));
    const { owned } = await this.api.storage.session.get('owned');
    if (owned?.sessionId === sessionId) {
      owned.tabIds = owned.tabIds.filter(id => !closed.includes(id));
      await this.save(owned);
    }
    return text({ closed, skipped, bestEffort: true });
  }

  async newTab(sessionId) {
    const state = await this.state(sessionId);
    const tab = await this.api.tabs.create({ url: 'about:blank', active: true });
    try {
      let existingGroup;
      if (state.groupId !== null) {
        try { await this.api.tabGroups.get(state.groupId); existingGroup = state.groupId; } catch {}
      }
      const groupId = await this.api.tabs.group({ tabIds: [tab.id], ...(existingGroup !== undefined && { groupId: existingGroup }) });
      await this.api.tabGroups.update(groupId, { title: 'Pi Browser', color: 'cyan', collapsed: false });
      state.groupId = groupId;
      state.tabIds.push(tab.id);
      await this.save(state);
      await this.api.windows.update(tab.windowId, { focused: true });
      return { tabId: tab.id, groupId, windowId: tab.windowId };
    } catch (error) {
      // This tab was created by us, so cleanup cannot close a pre-existing tab.
      await this.api.tabs.remove(tab.id).catch(() => {});
      throw error;
    }
  }

  async withDebugger(id, callback) {
    const target = { tabId: id };
    await this.api.debugger.attach(target, '1.3');
    try { return await callback((method, params = {}) => this.api.debugger.sendCommand(target, method, params)); }
    finally { await this.api.debugger.detach(target).catch(() => {}); }
  }

  async dom(id, action, args, guard) {
    await this.api.scripting.executeScript({ target: { tabId: id }, world: 'ISOLATED', files: ['dom.js'] });
    const results = await this.api.scripting.executeScript({
      target: { tabId: id }, world: 'ISOLATED',
      func: (operation, input, scope) => {
        // Verify inside the actual document, not only against an earlier tabs.get.
        if (scope && !scope.origins.includes(location.origin)) return { ok: false, error_code: scope.kind === 'scoped-browse-v1' ? 'BROWSE_SCOPE_MISMATCH' : 'READ_SCOPE_MISMATCH', error: 'Tab changed site before the scoped read. No page content was returned.' };
        try { return { ok: true, value: globalThis.__piBrowserDom.run(operation, input), origin: location.origin }; }
        catch (error) { return { ok: false, error: String(error.message || error) }; }
      },
      args: [action, args, guard ?? null],
    });
    const envelope = results.find(result => result.frameId === 0)?.result ?? results[0]?.result;
    if (envelope?.ok !== true) {
      if (['READ_SCOPE_MISMATCH', 'BROWSE_SCOPE_MISMATCH'].includes(envelope?.error_code)) throw scopeError(envelope.error, envelope.error_code);
      throw new Error(envelope?.error || 'DOM execution failed; the page may have navigated. Read/find again.');
    }
    if (guard) {
      assertReadOrigin(guard, envelope.origin, action === 'scroll');
      return { value: envelope.value, origin: envelope.origin };
    }
    return envelope.value;
  }

  async waitForLoad(id) {
    // A load timeout is a state report, never a reason to replay navigation.
    const start = Date.now();
    while (Date.now() - start < 10000) {
      const tab = await this.api.tabs.get(id);
      if (tab.status === 'complete') return { loading: false, url: tab.url };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const tab = await this.api.tabs.get(id);
    return { loading: true, url: tab.url, note: 'Navigation is still loading. Inspect/read this tab later; do not navigate again just because of this timeout.' };
  }

  async execute(job) {
    const { tool, args = {}, sessionId } = job;
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('Missing pi session identity');
    // Validate before ANY operation; a guard can never authorize a write/tool switch.
    const guard = job.guard === undefined ? undefined : policyGuard(tool, job.guard);
    if (tool === 'cleanup_safe') {
      if (Object.keys(args).length) throw new Error('Safe cleanup takes no model arguments');
      return this.safeCleanup(sessionId);
    }
    if (tool === 'tabs') {
      if (args.action === 'keep' || args.action === 'release') {
        await this.protect(sessionId, args.tabId, args.action === 'keep');
        return text({ tabId: args.tabId, kept: args.action === 'keep' });
      }
      if (args.action === 'new') return text(await this.newTab(sessionId));
      if (args.action === 'close') {
        await this.ownedTab(sessionId, args.tabId);
        await this.api.tabs.remove(args.tabId);
        const state = await this.state(sessionId);
        state.tabIds = state.tabIds.filter(id => id !== args.tabId);
        state.keptTabIds = (state.keptTabIds ?? []).filter(id => id !== args.tabId);
        await this.save(state);
        return text({ closed: args.tabId });
      }
      if (args.action !== 'list') throw new Error('Unknown tab action');
      const state = await this.state(sessionId);
      const tabs = [];
      for (const id of state.tabIds) {
        try {
          const tab = await this.ownedTab(sessionId, id);
          tabs.push({ tabId: id, title: tab.title, url: tab.url, windowId: tab.windowId, kept: state.keptTabIds?.includes(id) ?? false });
        } catch {}
      }
      return text({ tabs, groupId: state.groupId });
    }
    if (tool === 'navigate') {
      const url = validUrl(args.url);
      if (guard) {
        assertReadOrigin(guard, url);
        if (args.tabId === undefined) throw scopeError('Creating a working tab needs its own approval', 'BROWSE_SCOPE_MISMATCH');
      }
      const id = args.tabId === undefined ? (await this.newTab(sessionId)).tabId : args.tabId;
      const tab = await this.ownedTab(sessionId, id, { guard });
      if (guard) {
        const state = await this.state(sessionId);
        const safety = await this.safety(sessionId, id, { navigation: true, guard });
        if (state.keptTabIds?.includes(id) || !safety.safe) throw scopeError('Kept, edited, unmonitored or filled/editor-bearing tabs require an individual navigation approval', 'BROWSE_SCOPE_MISMATCH');
        assertReadOrigin(guard, safety.url);
        await this.ownedTab(sessionId, id, { guard });
      }
      if (args.keepOpen === true) await this.protect(sessionId, id, true);
      await this.api.tabs.update(id, { url, active: true });
      await this.api.windows.update(tab.windowId, { focused: true });
      const loaded = await this.waitForLoad(id);
      if (!loaded.loading) await this.armSafety(sessionId, id).catch(() => {});
      if (guard) {
        // Navigation already occurred. A redirect MUST NOT fall back/replay it.
        const after = await this.ownedTab(sessionId, id);
        assertReadOrigin(guard, loaded.url, true);
        const origin = assertReadOrigin(guard, after.url, true);
        if (after.pendingUrl) assertReadOrigin(guard, after.pendingUrl, true);
        return { ...text({ tabId: id, ...loaded }), ...scopeAttestation(guard, origin) };
      }
      return text({ tabId: id, ...loaded });
    }
    const tab = await this.ownedTab(sessionId, args.tabId, { page: true, guard });
    const id = tab.id;
    if (tool === 'read' || tool === 'find') {
      if (tool === 'find' && (typeof args.query !== 'string' || !args.query.trim())) throw new Error('Nonempty query required');
      const value = await this.dom(id, tool, tool === 'read' ? {} : args, guard);
      if (!guard) return text(value);
      await this.ownedTab(sessionId, id, { page: true, guard });
      return { ...text(value.value), ...scopeAttestation(guard, value.origin) };
    }
    if (tool === 'screenshot') return this.withDebugger(id, async send => {
      let before, origin;
      if (guard) {
        before = (await send('Page.getFrameTree')).frameTree?.frame;
        origin = assertReadOrigin(guard, before?.url);
        if (!before.id || !before.loaderId) throw scopeError('Unable to pin the screenshot document. No image returned.');
      }
      const result = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: false, fromSurface: true });
      if (guard) {
        const after = (await send('Page.getFrameTree')).frameTree?.frame;
        assertReadOrigin(guard, after?.url);
        if (before.id !== after.id || before.loaderId !== after.loaderId) throw scopeError('Document changed during the screenshot. No image returned.');
        await this.ownedTab(sessionId, id, { page: true, guard });
      }
      return { content: [{ type: 'image', mimeType: 'image/jpeg', data: result.data }], ...(guard && scopeAttestation(guard, origin)) };
    });
    if (['click', 'type', 'key', 'eval'].includes(tool)) await this.touch(sessionId, id);
    if (tool === 'click') {
      const hasElement = !!args.ref || !!args.selector;
      const hasPoint = args.x !== undefined || args.y !== undefined;
      if (hasElement === hasPoint) throw new Error('Supply an element target OR x/y coordinates, never both');
      const point = hasElement ? await this.dom(id, 'point', args) : { x: args.x, y: args.y };
      if (![point?.x, point?.y].every(n => Number.isFinite(n) && n >= 0)) throw new Error('Invalid click coordinates');
      return this.withDebugger(id, async send => {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
        return text({ clicked: true, ...point });
      });
    }
    if (tool === 'type') {
      if (typeof args.text !== 'string' || args.text.length > 8000) throw new Error('Invalid text input');
      await this.dom(id, 'focus', args);
      return this.withDebugger(id, async send => { await send('Input.insertText', { text: args.text }); return text({ insertedCharacters: args.text.length }); });
    }
    if (tool === 'key') {
      const keys = { Enter: ['Enter', 13], Tab: ['Tab', 9], Escape: ['Escape', 27], Backspace: ['Backspace', 8], Delete: ['Delete', 46], ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], Home: ['Home', 36], End: ['End', 35], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34], 'Ctrl+A': ['a', 65, 2], 'Meta+A': ['a', 65, 4] };
      const key = keys[args.key];
      if (!key) throw new Error('Unsupported key; browser-wide shortcuts are intentionally excluded');
      return this.withDebugger(id, async send => {
        const params = { key: key[0], windowsVirtualKeyCode: key[1], modifiers: key[2] ?? 0, ...(args.key === 'Enter' && { text: '\r' }) };
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
        return text({ pressed: args.key });
      });
    }
    if (tool === 'scroll') {
      const deltaX = args.deltaX ?? 0;
      if (![deltaX, args.deltaY].every(n => Number.isFinite(n) && Math.abs(n) <= 10000)) throw new Error('Invalid scroll delta');
      if (guard) {
        // Check and scroll synchronously inside the SAME isolated document task.
        // A tabs.get/CDP-frame check followed by a wheel event could race a
        // navigation and deliver that event to a different site's document.
        const value = await this.dom(id, 'scroll', { deltaX, deltaY: args.deltaY }, guard);
        const finalTab = await this.ownedTab(sessionId, id, { page: true });
        assertReadOrigin(guard, finalTab.url, true);
        if (finalTab.pendingUrl) assertReadOrigin(guard, finalTab.pendingUrl, true);
        return { ...text(value.value), ...scopeAttestation(guard, value.origin) };
      }
      return this.withDebugger(id, async send => {
        const layout = await send('Page.getLayoutMetrics');
        const view = layout.cssVisualViewport ?? layout.visualViewport;
        await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: view.clientWidth / 2, y: view.clientHeight / 2, deltaX, deltaY: args.deltaY });
        return text({ scrolled: true });
      });
    }
    if (tool === 'eval') {
      if (typeof args.expression !== 'string' || args.expression.length > 8000) throw new Error('Invalid JavaScript expression');
      return this.withDebugger(id, async send => {
        const value = await send('Runtime.evaluate', { expression: args.expression, awaitPromise: true, returnByValue: true, timeout: 5000 });
        if (value.exceptionDetails) throw new Error(value.exceptionDetails.text || 'Page JavaScript failed');
        return text({ result: value.result?.value ?? value.result?.description ?? null });
      });
    }
    throw new Error('Unknown browser tool');
  }
}
