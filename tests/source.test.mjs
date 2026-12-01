import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { auditSource } from '../scripts/check-source.mjs';

function copySource(t) {
  const original = fileURLToPath(new URL('../', import.meta.url));
  const temp = mkdtempSync(join(tmpdir(), 'pi-browser-source-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  for (const file of auditSource(original)) {
    mkdirSync(dirname(join(temp, file)), { recursive: true });
    copyFileSync(join(original, file), join(temp, file));
  }
  return temp;
}

test('clean source export includes runtime instructions and rejects private artifacts/keys', t => {
  const temp = copySource(t);
  assert.ok(auditSource(temp).includes('bridge/guidelines.mjs'));
  assert.ok(auditSource(temp).includes('BROWSING.md'));
  mkdirSync(join(temp, 'backups'));
  writeFileSync(join(temp, 'backups/original.zip'), 'not a release file');
  assert.throws(() => auditSource(temp), /Unexpected\/private/);
  rmSync(join(temp, 'backups'), { recursive: true });
  writeFileSync(join(temp, 'bridge/credentials.mjs'), '-----BEGIN ' + 'PRIVATE KEY-----');
  assert.throws(() => auditSource(temp), /Possible private credential/);
});

test('force-added ignored local data cannot pass the repository audit', t => {
  const temp = copySource(t);
  execFileSync('git', ['-c', 'init.templateDir=', 'init', '--initial-branch=main'], { cwd: temp, stdio: 'ignore' });
  mkdirSync(join(temp, '.local'));
  writeFileSync(join(temp, '.local/secret.json'), '{}\n');
  execFileSync('git', ['add', '-f', '.local/secret.json'], { cwd: temp, stdio: 'ignore' });
  assert.throws(() => auditSource(temp), /Unexpected\/private/);
});
