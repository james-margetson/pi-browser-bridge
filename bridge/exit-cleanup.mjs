import { SAFE_CLEANUP_CAPABILITY } from '../companion/scopes.js';

// Called only by extension lifecycle code AFTER a human opt-in. Not a model tool.
export async function cleanupOnExit(bridge, { enabled = false, timeoutMs = 4000 } = {}) {
  if (enabled !== true) return { attempted: false };
  if (!bridge?.status.connected || !bridge.status.capabilities?.includes(SAFE_CLEANUP_CAPABILITY)) return { attempted: false, error: 'Browser disconnected or safe-cleanup support unavailable; tabs left open.' };
  try {
    const result = await bridge.call('cleanup_safe', {}, { hostOnly: true, timeoutMs });
    if (result.is_error) throw new Error('Companion rejected safe cleanup');
    const block = result.content?.find(item => item.type === 'text');
    const report = JSON.parse(block?.text ?? 'null');
    if (!report || !['closed', 'skipped'].every(key => Array.isArray(report[key]) && report[key].every(id => Number.isSafeInteger(id) && id >= 0))) throw new Error('Invalid cleanup report');
    return { attempted: true, closed: report.closed, skipped: report.skipped };
  } catch (error) {
    // A dispatched close may still finish. Never replay cleanup after a timeout.
    return { attempted: true, error: String(error.message || error), uncertain: true };
  }
}
