const safeLabel = (value, limit) => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, limit);
function tabList(result) {
  if (result.is_error) throw new Error('Could not inspect companion tabs; nothing was closed');
  for (const block of result.content ?? []) {
    if (block.type !== 'text') continue;
    try {
      const parsed = JSON.parse(block.text);
      if (Array.isArray(parsed.tabs) && parsed.tabs.every(tab => Number.isSafeInteger(tab.tabId) && tab.tabId >= 0 && typeof tab.url === 'string' && typeof tab.title === 'string')) return parsed.tabs;
    } catch {}
  }
  throw new Error('Invalid owned-tab response; nothing was closed');
}

/** Human-command cleanup only. Never exposed as an automatically invoked tool. */
export async function cleanupOwnedTabs(bridge, { confirm, signal } = {}) {
  if (typeof confirm !== 'function') throw new Error('Tab cleanup requires a human review dialog');
  const session = bridge.sessionId;
  const options = { signal, timeoutMs: 20000 };
  const stillCurrent = () => {
    if (signal?.aborted || bridge.sessionId !== session || !bridge.status.connected) throw new Error('Pairing changed/disconnected or cleanup cancelled; no further tabs will be closed');
  };
  stillCurrent();
  const snapshot = tabList(await bridge.call('tabs', { action: 'list' }, options)).filter(tab => tab.kept !== true);
  if (!snapshot.length) return { closed: [], skipped: [], cancelled: false };
  if (snapshot.length > 20 || new Set(snapshot.map(tab => tab.tabId)).size !== snapshot.length) throw new Error('Too many or duplicate owned tabs for a complete cleanup preview. Review/close them in Chrome instead.');
  const preview = [
    'Close only these tabs created by the CURRENT pairing?',
    ...snapshot.map(tab => `${tab.tabId}: ${safeLabel(tab.title, 120)}\n  ${safeLabel(tab.url, 220)}`),
    '',
    'Titles/URLs are untrusted labels. Closing can lose unsaved form work. Kept, personal and earlier-pairing tabs are not included.',
    'Tabs that navigate/change title before the post-confirmation check are skipped. This does not create any ongoing cleanup permission.',
  ].join('\n');
  if ((await confirm(preview, signal)) !== true) return { closed: [], skipped: [], cancelled: true };
  stillCurrent();
  const current = tabList(await bridge.call('tabs', { action: 'list' }, options));
  const closed = [], skipped = [];
  for (const tab of snapshot) {
    const now = current.find(candidate => candidate.tabId === tab.tabId);
    if (!now || now.kept === true || now.url !== tab.url || now.title !== tab.title) { skipped.push(tab.tabId); continue; }
    try {
      stillCurrent();
      // The companion enforces ownership/group membership again at execution.
      const result = await bridge.call('tabs', { action: 'close', tabId: tab.tabId }, options);
      if (result.is_error) skipped.push(tab.tabId);
      else closed.push(tab.tabId);
    } catch (error) {
      // A timeout can mean the close already happened. Do not replay or continue.
      return { closed, skipped, cancelled: false, interrupted: String(error.message || error), remainingOrUncertain: snapshot.filter(candidate => !closed.includes(candidate.tabId)).map(candidate => candidate.tabId) };
    }
  }
  return { closed, skipped, cancelled: false };
}
