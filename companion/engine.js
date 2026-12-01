import { READ_CAPABILITY, readGuard, assertReadOrigin, scopeError } from './scopes.js';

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
        if (scope && !scope.origins.includes(location.origin)) return { ok: false, error_code: 'READ_SCOPE_MISMATCH', error: 'Tab changed site before the scoped read. No page content was returned.' };
        try { return { ok: true, value: globalThis.__piBrowserDom.run(operation, input), origin: location.origin }; }
        catch (error) { return { ok: false, error: String(error.message || error) }; }
      },
      args: [action, args, guard ?? null],
    });
    const envelope = results.find(result => result.frameId === 0)?.result ?? results[0]?.result;
    if (envelope?.ok !== true) {
      if (envelope?.error_code === 'READ_SCOPE_MISMATCH') throw scopeError(envelope.error);
      throw new Error(envelope?.error || 'DOM execution failed; the page may have navigated. Read/find again.');
    }
    if (guard) {
      assertReadOrigin(guard, envelope.origin);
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
    const guard = job.guard === undefined ? undefined : readGuard(tool, job.guard);
    if (tool === 'tabs') {
      if (args.action === 'new') return text(await this.newTab(sessionId));
      if (args.action === 'close') {
        await this.ownedTab(sessionId, args.tabId);
        await this.api.tabs.remove(args.tabId);
        const state = await this.state(sessionId);
        state.tabIds = state.tabIds.filter(id => id !== args.tabId);
        await this.save(state);
        return text({ closed: args.tabId });
      }
      if (args.action !== 'list') throw new Error('Unknown tab action');
      const state = await this.state(sessionId);
      const tabs = [];
      for (const id of state.tabIds) {
        try {
          const tab = await this.ownedTab(sessionId, id);
          tabs.push({ tabId: id, title: tab.title, url: tab.url, windowId: tab.windowId });
        } catch {}
      }
      return text({ tabs, groupId: state.groupId });
    }
    if (tool === 'navigate') {
      const url = validUrl(args.url);
      const id = args.tabId === undefined ? (await this.newTab(sessionId)).tabId : args.tabId;
      const tab = await this.ownedTab(sessionId, id);
      await this.api.tabs.update(id, { url, active: true });
      await this.api.windows.update(tab.windowId, { focused: true });
      return text({ tabId: id, ...await this.waitForLoad(id) });
    }
    const tab = await this.ownedTab(sessionId, args.tabId, { page: true, guard });
    const id = tab.id;
    if (tool === 'read' || tool === 'find') {
      if (tool === 'find' && (typeof args.query !== 'string' || !args.query.trim())) throw new Error('Nonempty query required');
      const value = await this.dom(id, tool, tool === 'read' ? {} : args, guard);
      if (!guard) return text(value);
      await this.ownedTab(sessionId, id, { page: true, guard });
      return { ...text(value.value), readScope: { kind: READ_CAPABILITY, origin: value.origin } };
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
      return { content: [{ type: 'image', mimeType: 'image/jpeg', data: result.data }], ...(guard && { readScope: { kind: READ_CAPABILITY, origin } }) };
    });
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
