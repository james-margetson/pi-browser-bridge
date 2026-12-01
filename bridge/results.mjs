import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function toPiResult(result, { tool, outputDir }) {
  const raw = typeof result.content === 'string' ? [{ type: 'text', text: result.content }] : result.content;
  const content = [];
  let remaining = 50000;
  let lines = 2000;
  let saved;
  for (const block of Array.isArray(raw) ? raw : []) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      const byLines = block.text.split('\n').slice(0, Math.max(0, lines)).join('\n');
      const bytes = Buffer.from(byLines);
      const slice = bytes.subarray(0, remaining);
      // Avoid leaving a replacement character at a truncated UTF-8 boundary.
      const text = new TextDecoder('utf-8', { fatal: false }).decode(slice).replace(/\uFFFD$/, '');
      content.push({ type: 'text', text });
      remaining = Math.max(0, remaining - Buffer.byteLength(text));
      lines = Math.max(0, lines - (text.match(/\n/g)?.length ?? 0) - 1);
      if (text !== block.text && !saved) {
        mkdirSync(outputDir, { recursive: true });
        saved = join(outputDir, `${randomUUID()}.txt`);
        writeFileSync(saved, (Array.isArray(raw) ? raw : []).filter(b => b.type === 'text').map(b => b.text).join('\n'), { mode: 0o600 });
      }
    } else if (block?.type === 'image') {
      const data = block.source?.data ?? block.data;
      const mimeType = block.source?.media_type ?? block.source?.mimeType ?? block.mimeType;
      if (typeof data === 'string' && data.length <= 12 * 1024 * 1024 &&
          ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) {
        content.push({ type: 'image', data, mimeType });
      }
    }
  }
  if (saved) content.push({ type: 'text', text: `\n[Text output truncated to 50 KB / 2000 lines. Full text: ${saved}]` });
  if (!content.length) content.push({ type: 'text', text: JSON.stringify(result).slice(0, 50000) });
  if (result.is_error) {
    throw new Error(content.filter(c => c.type === 'text').map(c => c.text).join('\n') || `Browser tool failed: ${tool}`);
  }
  return { content, details: { tool, outputFile: saved, notices: result.notices, errorCode: result.error_code } };
}
