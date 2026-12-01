import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toPiResult } from '../bridge/results.mjs';

function context(t) {
  const outputDir = mkdtempSync(join(tmpdir(), 'pi-chrome-test-'));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  return { tool: 'computer', outputDir };
}

test('screenshots use pi image blocks, not Anthropic source blocks', t => {
  const result = toPiResult({ content: [
    { type: 'text', text: 'screenshot' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
  ] }, context(t));
  assert.deepEqual(result.content[1], { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' });
});

test('browser failures throw so pi marks the tool as an error', t => {
  assert.throws(() => toPiResult({ is_error: true, content: 'Sign in required' }, context(t)), /Sign in required/);
});

test('long text is truncated with full text saved locally', t => {
  const ctx = context(t);
  const text = 'x'.repeat(80000);
  const result = toPiResult({ content: [{ type: 'text', text }] }, ctx);
  assert.equal(result.content[0].text.length, 50000);
  assert.match(result.content[1].text, /truncated/);
  assert.equal(readFileSync(result.details.outputFile, 'utf8'), text);
});

test('line limits and multi-block budgets are enforced', t => {
  const result = toPiResult({ content: [
    { type: 'text', text: Array.from({ length: 3000 }, () => 'line').join('\n') },
    { type: 'text', text: 'hidden' },
  ] }, context(t));
  assert.equal(result.content[0].text.split('\n').length, 2000);
  assert.equal(result.content[1].text, '');
});
