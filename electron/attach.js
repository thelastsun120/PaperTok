// 研究任务引用的本地文件：读取文本/代码/Markdown/LaTeX/BibTeX，并对 PDF 做尽力而为的文本层提取。
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_CHARS = 40000;
const MAX_TEXT_READ_BYTES = 1024 * 1024;
const MAX_PDF_BYTES = 40 * 1024 * 1024;
const MAX_PDF_STREAMS = 600;
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.tex', '.sty', '.cls', '.bib', '.csv', '.tsv', '.json', '.yaml', '.yml',
  '.log', '.rst', '.org', '.html', '.htm', '.xml', '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.c', '.h', '.cpp', '.hpp', '.cc', '.java', '.go', '.rs', '.rb', '.sh', '.sql', '.ini', '.toml', '.cfg', '.conf',
]);

function decodePdfLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') { out += ch; continue; }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next === '\r' || next === '\n') { if (next === '\r' && raw[++i] !== '\n') i--; }
    else if (next >= '0' && next <= '7') {
      let oct = next;
      while (oct.length < 3 && raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else out += next;
  }
  return out;
}

function decodePdfHex(hex) {
  const clean = hex.replace(/\s+/g, '');
  const padded = clean.length % 2 ? `${clean}0` : clean;
  const bytes = [];
  for (let i = 0; i < padded.length; i += 2) bytes.push(parseInt(padded.slice(i, i + 2), 16));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: false }).decode(Uint8Array.from(bytes.slice(2)));
  return bytes.map((byte) => String.fromCharCode(byte)).join('');
}

function extractFromTextBlock(block) {
  let out = '';
  let operands = [];
  let index = 0;
  while (index < block.length) {
    const ch = block[index];
    if (ch === '(') {
      let depth = 1;
      let raw = '';
      let cursor = index + 1;
      while (cursor < block.length && depth > 0) {
        const current = block[cursor];
        if (current === '\\') {
          raw += current;
          if (cursor + 1 < block.length) raw += block[cursor + 1];
          cursor += 2;
          continue;
        }
        if (current === '(') { depth++; raw += current; cursor++; continue; }
        if (current === ')') { depth--; if (depth === 0) { cursor++; break; } raw += current; cursor++; continue; }
        raw += current; cursor++;
      }
      operands.push(decodePdfLiteral(raw));
      index = cursor;
      continue;
    }
    if (ch === '<' && block[index + 1] !== '<') {
      const close = block.indexOf('>', index + 1);
      if (close > 0) {
        const hex = block.slice(index + 1, close);
        if (/^[0-9A-Fa-f\s]+$/.test(hex)) operands.push(decodePdfHex(hex));
        index = close + 1;
        continue;
      }
    }
    if (block.startsWith('TJ', index) || block.startsWith('Tj', index)) {
      out += operands.join('');
      operands = [];
      index += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      out += `\n${operands.join('')}`;
      operands = [];
      index++;
      continue;
    }
    if (block.startsWith('Td', index) || block.startsWith('TD', index) || block.startsWith('T*', index) || block.startsWith('Tm', index)) {
      out += '\n';
      operands = [];
      index += 2;
      continue;
    }
    if (ch === '[' || ch === ']') { index++; continue; }
    // 数字、名称、其它操作符不参与文本拼接；遇到换行清空悬挂操作数，避免跨指令拼接
    if (ch === '\n' || ch === '\r') { operands = []; index++; continue; }
    index++;
  }
  return out;
}

export function extractPdfText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') return '';
  const latin = buffer.toString('latin1');
  const pieces = [];
  let cursor = 0;
  let streams = 0;
  while (streams < MAX_PDF_STREAMS) {
    const start = latin.indexOf('stream', cursor);
    if (start < 0) break;
    if (start >= 3 && latin.slice(start - 3, start) === 'end') { cursor = start + 6; continue; }
    let contentStart = start + 6;
    if (latin[contentStart] === '\r') contentStart++;
    if (latin[contentStart] === '\n') contentStart++;
    const end = latin.indexOf('endstream', contentStart);
    if (end < 0) break;
    cursor = end + 9;
    streams++;
    const dict = latin.slice(Math.max(0, start - 800), start);
    if (/\/Subtype\s*\/(Image|XML|JS|JavaScript|Type1C|CIDFontType0C|OpenType)/.test(dict) && !/\/FlateDecode/.test(dict)) continue;
    let raw = buffer.subarray(contentStart, end);
    if (/\/FlateDecode/.test(dict)) {
      try { raw = zlib.inflateSync(raw, { maxOutputLength: 12 * 1024 * 1024 }); }
      catch {
        try { raw = zlib.inflateRawSync(raw, { maxOutputLength: 12 * 1024 * 1024 }); }
        catch { continue; }
      }
    } else if (/\/Filter\s*(\[|\/)/.test(dict) && !/\/Filter\s*\/FlateDecode/.test(dict)) {
      // 其它编码（DCT/CCITT/LZW 等）多为图片，跳过
      if (!/\/Filter\s*\/FlateDecode/.test(dict)) continue;
    }
    const content = raw.toString('latin1');
    if (!/(?:Tj|TJ)/.test(content)) continue;
    const blocks = content.match(/BT[\s\S]*?ET/g);
    if (!blocks) continue;
    for (const block of blocks) pieces.push(extractFromTextBlock(block));
  }
  let text = pieces.join('\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return '';
  const sample = text.slice(0, 6000);
  const letters = (sample.match(/\p{L}/gu) || []).length;
  const readable = (sample.match(/[\p{L}\p{N}\s.,;:!?()[\]{}'"“”‘’\-–—/%&+=<>@#*_|~$^`\\]/gu) || []).length;
  // 提取结果以乱码/二进制为主时拒绝使用，避免把不可读内容交给模型
  if (letters / sample.length < 0.3 || readable / sample.length < 0.85) return '';
  return text;
}

export async function readAttachments(paths) {
  const list = (Array.isArray(paths) ? paths : []).map((item) => String(item ?? '').trim()).filter(Boolean);
  if (!list.length) throw new Error('未选择文件');
  if (list.length > MAX_ATTACHMENTS) throw new Error(`每次最多引用 ${MAX_ATTACHMENTS} 个文件`);
  const items = [];
  const errors = [];
  for (const input of list) {
    const file = path.resolve(input);
    const name = path.basename(file);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) { errors.push(`${name}：不是普通文件`); continue; }
      const ext = path.extname(file).toLowerCase();
      let text = '';
      let kind = 'text';
      let truncated = false;
      if (ext === '.pdf') {
        if (stat.size > MAX_PDF_BYTES) { errors.push(`${name}：PDF 超过 40MB 限制`); continue; }
        const buffer = await fs.readFile(file);
        text = extractPdfText(buffer);
        kind = 'pdf';
        if (!text) { errors.push(`${name}：未能从 PDF 提取可读文本（可能是扫描件或特殊字体编码）`); continue; }
      } else if (TEXT_EXTENSIONS.has(ext)) {
        const handle = await fs.open(file, 'r');
        try {
          const length = Math.min(stat.size, MAX_TEXT_READ_BYTES);
          const buffer = Buffer.alloc(length);
          await handle.read(buffer, 0, length, 0);
          text = new TextDecoder('utf-8', { fatal: false }).decode(buffer).replace(/^\uFEFF/, '');
        } finally { await handle.close(); }
      } else {
        errors.push(`${name}：暂不支持该文件类型${ext ? `（${ext}）` : ''}，支持文本/Markdown/LaTeX/BibTeX/代码/PDF 等`);
        continue;
      }
      text = text.trim();
      if (!text) { errors.push(`${name}：文件内容为空`); continue; }
      if (text.length > MAX_ATTACHMENT_CHARS) {
        text = text.slice(0, MAX_ATTACHMENT_CHARS);
        truncated = true;
      }
      items.push({
        id: randomUUID(), name, path: file, size: stat.size, kind,
        chars: text.length, truncated, text,
      });
    } catch (error) {
      errors.push(`${name}：${error?.code === 'ENOENT' ? '文件不存在' : String(error?.message || error)}`);
    }
  }
  return { items, errors };
}
