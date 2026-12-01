// Allowlist npm contents; never publish automatically. Run via npm so its CLI
// path is known and no platform shell or user-provided command is executed.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const cli = process.env.npm_execpath;
if (!cli) throw new Error('Run this script with npm run check:package');
const report = JSON.parse(execFileSync(process.execPath, [cli, 'pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }))[0];
assert.equal(report.name, JSON.parse(readFileSync('package.json', 'utf8')).name);
const paths = report.files.map(f => f.path.replaceAll('\\', '/'));
const allowed = /^(package\.json|README\.md|BROWSING\.md|SECURITY\.md|LICENSE|CHANGELOG\.md|RELEASING\.md|pi-extension\/index\.ts|bridge\/[a-z-]+\.mjs|companion\/[a-zA-Z0-9.-]+|assets\/[a-zA-Z0-9.-]+)$/;
const forbiddenContent = /claude-in-chrome-mcp|CLAUDE_CHROME_PERMISSION_MODE|piExecuteTool|SavedPromptsService|api\.anthropic\.com|bridge\.claudeusercontent\.com|[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9_.-]+[\\/]/;
for (const path of paths) {
  assert.ok(allowed.test(path), `Unexpected package file: ${path}`);
  assert.ok(!/(^|\/)(backups|research|node_modules|\.local|\.pi|extension)(\/|$)|\.(zip|tgz|log)$/.test(path), `Private/legacy artifact in package: ${path}`);
  assert.ok(statSync(resolve(path)).size < 1024 * 1024, `Unexpectedly large source/artwork file: ${path}`);
  if (/\.(mjs|js|json|ts|html|css|svg|md)$/.test(path)) {
    const contents = readFileSync(path, 'utf8');
    assert.ok(!forbiddenContent.test(contents), `Legacy backend, proprietary code marker, or personal path found in ${path}`);
    assert.ok(!/"token"\s*:\s*"[a-f0-9]{64}"/.test(contents), `Pairing credential found in ${path}`);
  }
}
for (const required of ['pi-extension/index.ts', 'bridge/server.mjs', 'bridge/identity.mjs', 'companion/manifest.json', 'companion/worker.js', 'companion/engine.js', 'companion/dom.js', 'companion/pair.html', 'companion/icon128.png', 'README.md', 'BROWSING.md', 'SECURITY.md', 'LICENSE']) assert.ok(paths.includes(required), `Missing package file: ${required}`);
console.log(`Audited ${paths.length} npm files (${report.unpackedSize} unpacked bytes): standalone runtime/docs/artwork only.`);
console.log('No copied Claude engine, backups, local pairing credentials, research dumps or personal paths found by these selected checks.');
console.log('This content check is not a comprehensive secret scan or security audit. Nothing was published.');
