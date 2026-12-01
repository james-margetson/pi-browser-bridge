import test from 'node:test';
import assert from 'node:assert/strict';
import { siteOrigin, readGuard, assertReadOrigin, READ_CAPABILITY } from '../companion/scopes.js';

const guard = { kind: READ_CAPABILITY, origins: ['https://example.com'] };

test('site permission syntax is exact HTTP(S) origin, never a path or wildcard', () => {
  assert.equal(siteOrigin('https://EXAMPLE.com:443'), 'https://example.com');
  assert.equal(siteOrigin('http://localhost:8123/'), 'http://localhost:8123');
  for (const input of ['https://example.com/private', 'https://example.com/?token=x', 'https://example.com/#anchor', 'https://*.example.com', 'https://user:secret@example.com', 'file:///etc/passwd', 'chrome://settings', 'https://example.com/\u202e', '*']) assert.throws(() => siteOrigin(input), undefined, input);
});

test('read guard cannot authorize writes, scripts, malformed scopes or unknown fields', () => {
  assert.deepEqual(readGuard('read', guard), guard);
  for (const tool of ['navigate', 'click', 'type', 'scroll', 'key', 'eval', 'tabs']) assert.throws(() => readGuard(tool, guard), { code: 'READ_GUARD_INVALID' });
  for (const invalid of [null, {}, { ...guard, kind: 'allow-all' }, { ...guard, origins: [] }, { ...guard, origins: ['https://example.com/'] }, { ...guard, origins: ['*'] }, { ...guard, extra: true }]) assert.throws(() => readGuard('read', invalid), { code: 'READ_GUARD_INVALID' });
});

test('scope matches scheme, hostname and port, with no subdomain or lookalike expansion', () => {
  assert.equal(assertReadOrigin(guard, 'https://example.com/path?x=1'), 'https://example.com');
  for (const input of ['http://example.com', 'https://www.example.com', 'https://example.com:444', 'https://example.com.evil.test', 'https://example.com@evil.test', 'about:blank']) assert.throws(() => assertReadOrigin(guard, input), { code: 'READ_SCOPE_MISMATCH' });
});
