import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, lstatSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT_FILES = new Set(['package.json', 'package-lock.json', 'README.md', 'BROWSING.md', 'SECURITY.md', 'RELEASING.md', 'CHANGELOG.md', 'LICENSE', '.gitignore', '.gitattributes']);
const ROOT_DIRS = new Set(['bridge', 'companion', 'pi-extension', 'assets', 'scripts', 'tests', '.github']);
const LOCAL_ONLY = new Set(['.git', 'node_modules', 'dist', 'coverage', '.local', '.pi']);
const LEGACY_RUNTIME = /claude-in-chrome-mcp|CLAUDE_CHROME_PERMISSION_MODE|piExecuteTool|SavedPromptsService|api\.anthropic\.com|bridge\.claudeusercontent\.com/;
const PRIVATE_DATA = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|"token"\s*:\s*"[a-f0-9]{64}"|Bearer [a-f0-9]{64}|[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9_.-]+[\\/]/;

export function auditSource(directory) {
  const root = resolve(directory);
  const files = [];
  function checkPath(relative) {
    const top = relative.split('/')[0];
    assert.ok(/^[a-zA-Z0-9_./-]+$/.test(relative) && !relative.split('/').includes('..'), `Unsafe source path: ${relative}`);
    assert.ok(ROOT_FILES.has(relative) || ROOT_DIRS.has(top), `Unexpected/private file in repository: ${relative}`);
    assert.ok(!/(^|\/)(backups|research|extension|\.env[^/]*|\.local|\.pi|node_modules|dist)(\/|$)|\.(zip|tgz|log|pem|key)$/.test(relative), `Private/generated artifact in repository: ${relative}`);
  }
  function walk(relative) {
    checkPath(relative);
    const absolute = join(root, relative);
    const stat = lstatSync(absolute);
    assert.ok(!stat.isSymbolicLink(), `Refusing source symlink: ${relative}`);
    if (stat.isDirectory()) {
      for (const name of readdirSync(absolute).sort()) walk(relative + '/' + name);
      return;
    }
    assert.ok(stat.size < 1024 * 1024, `Unexpectedly large source file: ${relative}`);
    assert.ok(ROOT_FILES.has(relative) || /\.(mjs|js|ts|json|html|css|svg|png|md|yml|yaml)$/.test(relative), `Unexpected source format: ${relative}`);
    if (!relative.endsWith('.png')) {
      const contents = readFileSync(absolute, 'utf8');
      assert.ok(!PRIVATE_DATA.test(contents), `Possible private credential/key or personal path: ${relative}`);
      if (/^(bridge|companion|pi-extension)\//.test(relative)) assert.ok(!LEGACY_RUNTIME.test(contents), `Legacy/proprietary backend marker in runtime: ${relative}`);
    }
    files.push(relative);
  }
  for (const name of readdirSync(root).sort()) if (!LOCAL_ONLY.has(name)) walk(name);
  if (existsSync(join(root, '.git'))) {
    // Catch accidentally force-added ignored files too. Never stage or publish.
    const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' });
    for (const relative of listed.split('\0').filter(Boolean)) checkPath(relative.replaceAll('\\', '/'));
  }
  for (const required of ['package.json', 'README.md', 'BROWSING.md', 'SECURITY.md', 'LICENSE', 'pi-extension/index.ts', 'bridge/server.mjs', 'bridge/guidelines.mjs', 'companion/manifest.json', 'companion/worker.js']) assert.ok(files.includes(required), `Missing standalone source: ${required}`);
  return files.sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = auditSource(process.cwd());
  console.log(`Audited ${files.length} standalone source files. No unexpected private/legacy artifacts found by selected checks.`);
  console.log('No staging, commit, upload or publication performed. This is not a comprehensive secret/security audit.');
}
