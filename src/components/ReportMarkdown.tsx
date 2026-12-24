// 研究报告 Markdown 渲染：标题 / 段落 / 列表 / 引用 / 代码块 / 表格 / 分隔线
// 行内支持粗斜体、行内代码、链接、LaTeX 公式（KaTeX via MathText）与 [E#] / [E#.#] 引用胶囊。
// 全程使用 React 节点渲染，不注入未转义的 HTML。
import type { CSSProperties, ReactNode } from 'react';
import { MathText } from './PaperDetail';

const CITATION_RE = /\[E(\d+(?:\.\d+)?)\](?!\()/g;

function renderPlain(text: string, keyPrefix: string): ReactNode[] {
  // 粗体 → 斜体 → 删除线 → 链接（不使用 _ 作斜体/粗体标记，避免破坏 snake_case 变量名）
  const nodes: ReactNode[] = [];
  const re = /(\*\*[^*\n]+?\*\*)|(\*[^*\n]+?\*)|(~~[^~\n]+?~~)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(<MathText key={`${keyPrefix}-t${i++}`} text={text.slice(last, m.index)} />);
    const [whole, bold, italic, strike, , linkLabel, linkUrl] = m;
    if (bold) {
      nodes.push(<strong key={`${keyPrefix}-b${i++}`}>{bold.slice(2, -2)}</strong>);
    } else if (italic) {
      const inner = italic.slice(1, -1);
      nodes.push(<em key={`${keyPrefix}-i${i++}`}>{renderPlain(inner, `${keyPrefix}-i${i}`)}</em>);
    } else if (strike) {
      nodes.push(<del key={`${keyPrefix}-s${i++}`}>{strike.slice(2, -2)}</del>);
    } else if (linkUrl && linkLabel) {
      nodes.push(<a key={`${keyPrefix}-a${i++}`} href={linkUrl} target="_blank" rel="noreferrer">{renderPlain(linkLabel, `${keyPrefix}-a${i}`)}</a>);
    } else {
      nodes.push(<MathText key={`${keyPrefix}-m${i++}`} text={whole} />);
    }
    last = m.index + whole.length;
  }
  if (last < text.length) nodes.push(<MathText key={`${keyPrefix}-t${i++}`} text={text.slice(last)} />);
  return nodes;
}

function renderInline(text: string, onCitation?: (citation: string) => void, keyPrefix = 'k'): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let seg = 0;
  const pushFormatted = (chunk: string, segKey: string) => {
    if (!chunk) return;
    let cLast = 0;
    let idx = 0;
    CITATION_RE.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = CITATION_RE.exec(chunk))) {
      if (cm.index > cLast) out.push(...renderPlain(chunk.slice(cLast, cm.index), `${segKey}-c${idx++}`));
      const label = cm[0];
      const value = `E${cm[1]}`;
      out.push(
        <button
          type="button"
          className="research-citation"
          key={`${segKey}-cite${idx++}`}
          title={`定位证据 ${label}`}
          onClick={() => onCitation?.(value)}
        >
          E{cm[1]}
        </button>,
      );
      cLast = cm.index + label.length;
    }
    if (cLast < chunk.length) out.push(...renderPlain(chunk.slice(cLast), `${segKey}-c${idx++}`));
  };
  // 行内代码与 LaTeX 公式优先级最高：先切出，内部不再参与粗斜体/引用匹配，避免 _ 下标被误解析
  const codeOrMathRe = /`([^`\n]+)`|(\$\$[\s\S]+?\$\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$)/g;
  while ((m = codeOrMathRe.exec(text))) {
    pushFormatted(text.slice(last, m.index), `${keyPrefix}-s${seg++}`);
    if (m[1] !== undefined) {
      out.push(<code className="md-inline-code" key={`${keyPrefix}-code${seg++}`}>{m[1]}</code>);
    } else {
      out.push(<MathText key={`${keyPrefix}-math${seg++}`} text={m[2]} />);
    }
    last = m.index + m[0].length;
  }
  pushFormatted(text.slice(last), `${keyPrefix}-s${seg++}`);
  return out;
}

type ListItem = { text: string; depth: number };
type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'para'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; ordered: boolean; items: ListItem[] }
  | { type: 'table'; header: string[]; aligns: ('left' | 'center' | 'right')[]; rows: string[][] }
  | { type: 'hr' };

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!t.includes('-') || !t.includes('|')) return false;
  return splitTableRow(t).every((cell) => /^:?-{2,}:?$/.test(cell));
}

function isSpecialStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const t = line.trim();
  if (!t) return true;
  if (/^```/.test(t) || /^#{1,6}\s+/.test(t) || /^>\s?/.test(t) || /^([-*_])(\s*\1){2,}$/.test(t)) return true;
  if (/^(\s*)([-*+]|\d+\.)\s+/.test(line)) return true;
  if (t.includes('|') && idx + 1 < lines.length && isTableSeparator(lines[idx + 1])) return true;
  return false;
}

function parseBlocks(markdown: string): Block[] {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { i++; continue; }

    if (t.startsWith('```')) {
      const lang = t.slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { buf.push(lines[i]); i++; }
      i++; // skip closing fence
      blocks.push({ type: 'code', lang, code: buf.join('\n') });
      continue;
    }

    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) {
      blocks.push({ type: 'heading', level: Math.min(4, h[1].length), text: h[2].replace(/\s+#+\s*$/, '').trim() });
      i++;
      continue;
    }

    if (/^([-*_])(\s*\1){2,}$/.test(t)) { blocks.push({ type: 'hr' }); i++; continue; }

    if (t.startsWith('>')) {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: buf.join(' ') });
      continue;
    }

    if (t.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(t);
      const aligns = splitTableRow(lines[i + 1]).map((cell): 'left' | 'center' | 'right' => {
        const start = cell.startsWith(':');
        const end = cell.endsWith(':');
        return start && end ? 'center' : end ? 'right' : 'left';
      });
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) {
        const cells = splitTableRow(lines[i]);
        rows.push(header.map((_, col) => cells[col] ?? ''));
        i++;
      }
      blocks.push({ type: 'table', header, aligns, rows });
      continue;
    }

    const li = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (li) {
      const ordered = /^\d+\.$/.test(li[2]);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const m2 = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (m2 && /^\d+\.$/.test(m2[2]) === ordered) {
          items.push({ text: m2[3].trim(), depth: Math.min(3, Math.floor(m2[1].length / 2)) });
          i++;
          continue;
        }
        // 列表项的续行（缩进的普通文本）合并到上一项
        if (items.length && lines[i].trim() && /^\s{2,}/.test(lines[i]) && !isSpecialStart(lines, i)) {
          items[items.length - 1].text += ` ${lines[i].trim()}`;
          i++;
          continue;
        }
        break;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    const buf: string[] = [t];
    i++;
    while (i < lines.length && !isSpecialStart(lines, i)) {
      buf.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: 'para', text: buf.join(' ') });
  }
  return blocks;
}

export function ReportMarkdown({ text, onCitation }: { text: string; onCitation?: (citation: string) => void }) {
  const blocks = parseBlocks(text);
  return (
    <div className="md-body">
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        if (block.type === 'heading') {
          const Tag = (`h${block.level}`) as 'h1' | 'h2' | 'h3' | 'h4';
          return <Tag key={key} className={`md-heading md-h${block.level}`}>{renderInline(block.text, onCitation, key)}</Tag>;
        }
        if (block.type === 'para') {
          return <p key={key} className="md-p">{renderInline(block.text, onCitation, key)}</p>;
        }
        if (block.type === 'quote') {
          return <blockquote key={key} className="md-quote">{renderInline(block.text, onCitation, key)}</blockquote>;
        }
        if (block.type === 'code') {
          return (
            <pre key={key} className="md-pre" data-lang={block.lang || undefined}>
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.type === 'hr') return <hr key={key} className="md-hr" />;
        if (block.type === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <Tag key={key} className="md-list">
              {block.items.map((item, j) => (
                <li key={j} style={{ '--depth': item.depth } as CSSProperties}>
                  {renderInline(item.text, onCitation, `${key}-${j}`)}
                </li>
              ))}
            </Tag>
          );
        }
        return (
          <div key={key} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>{block.header.map((cell, col) => <th key={col} style={{ textAlign: block.aligns[col] }}>{renderInline(cell, onCitation, `${key}-h${col}`)}</th>)}</tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, col) => <td key={col} style={{ textAlign: block.aligns[col] }}>{renderInline(cell, onCitation, `${key}-r${r}c${col}`)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
