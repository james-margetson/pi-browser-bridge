// Shared, dependency-free policy helpers used by the host and companion.
export const READ_CAPABILITY = 'scoped-reads-v1';
export const READ_TOOLS = Object.freeze(['read', 'find', 'screenshot']);
export const BROWSE_CAPABILITY = 'scoped-browse-v1';
export const SAFE_CLEANUP_CAPABILITY = 'safe-cleanup-v1';
export const BROWSE_TOOLS = Object.freeze([...READ_TOOLS, 'navigate', 'scroll']);

export function siteOrigin(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('Supply an HTTP(S) origin, for example https://www.bbc.co.uk');
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== url.origin + '/' || url.hostname.includes('*') || url.origin.length > 300) throw new Error('Grant an exact HTTP(S) origin only: no path, credentials, query, fragment or wildcard');
  return url.origin;
}

export function scopeError(message, code = 'READ_SCOPE_MISMATCH') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validateGuard(tool, value, kind, tools) {
  if (!tools.includes(tool) || !value || typeof value !== 'object' || Array.isArray(value) || value.kind !== kind || Object.keys(value).some(key => !['kind', 'origins'].includes(key)) || !Array.isArray(value.origins) || !value.origins.length || value.origins.length > 32) throw scopeError('Invalid read-scope guard', 'READ_GUARD_INVALID');
  let origins;
  try {
    origins = value.origins.map(origin => {
      if (siteOrigin(origin) !== origin) throw new Error('Noncanonical origin');
      return origin;
    });
  } catch { throw scopeError('Invalid read-scope origin', 'READ_GUARD_INVALID'); }
  return { kind, origins: [...new Set(origins)].sort() };
}

export const readGuard = (tool, value) => validateGuard(tool, value, READ_CAPABILITY, READ_TOOLS);
export const policyGuard = (tool, value) => value?.kind === BROWSE_CAPABILITY
  ? validateGuard(tool, value, BROWSE_CAPABILITY, BROWSE_TOOLS)
  : readGuard(tool, value);

export const scopeAttestation = (guard, origin) => ({ [guard.kind === BROWSE_CAPABILITY ? 'browseScope' : 'readScope']: { kind: guard.kind, origin } });

export function assertReadOrigin(guard, input, afterAction = false) {
  let url;
  try { url = new URL(input); } catch {}
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !guard.origins.includes(url.origin)) throw scopeError('Session permission does not cover this tab’s current or pending site. No page content was returned.', guard.kind === BROWSE_CAPABILITY ? (afterAction ? 'BROWSE_STATE_CHANGED' : 'BROWSE_SCOPE_MISMATCH') : 'READ_SCOPE_MISMATCH');
  return url.origin;
}
