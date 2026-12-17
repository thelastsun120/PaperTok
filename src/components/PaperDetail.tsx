// 论文详情字段组件：KaTeX 标题/摘要渲染、可点击作者、来源/会议、报告类型（专场）、关键词、摘要展开
import { useMemo, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import type { Paper } from '../types';

interface Seg {
  math: boolean;
  display?: boolean;
  value: string;
}

// 把文本切成「普通文本 / 行内公式 / 行间公式」片段：
// 支持 $...$、$$...$$、\(...\)、\[...\]；像 "$5 and $10" 这类金额误判会保留为普通文本
function splitMath(text: string): Seg[] {
  const src = String(text || '');
  const segs: Seg[] = [];
  const re = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const pushText = (value: string) => {
    if (value) segs.push({ math: false, value });
  };
  while ((m = re.exec(src))) {
    if (m.index > last) pushText(src.slice(last, m.index));
    const whole = m[0];
    const dd = m[1];
    const br = m[2];
    const pr = m[3];
    const single = m[4];
    const value = dd ?? br ?? pr ?? single ?? '';
    const isDisplay = dd !== undefined || br !== undefined;
    const looksCurrency = !isDisplay && /^\s*\d+(?:\.\d+)?\s/.test(value) && !/[\\^_={}]/.test(value);
    if (looksCurrency || !value.trim()) {
      pushText(whole);
    } else {
      segs.push({ math: true, display: isDisplay, value: value.trim() });
    }
    last = m.index + whole.length;
  }
  if (last < src.length) pushText(src.slice(last));
  return segs;
}

/** 渲染含 LaTeX 数学符号的文本（KaTeX）；普通文本按 React 文本节点输出，不注入 HTML */
export function MathText({ text }: { text?: string }) {
  const segs = useMemo(() => splitMath(text || ''), [text]);
  return (
    <>
      {segs.map((s, i) => {
        if (!s.math) return <span key={i}>{s.value}</span>;
        let html = '';
        try {
          html = katex.renderToString(s.value, { throwOnError: false, strict: 'ignore', displayMode: !!s.display, output: 'html' });
        } catch {
          html = '';
        }
        if (!html) {
          return <span key={i}>{s.display ? `$$${s.value}$$` : `$${s.value}$`}</span>;
        }
        return (
          <span
            key={i}
            className={s.display ? 'math-block' : 'math-inline'}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      })}
    </>
  );
}

/** 可点击作者列表：点作者名 -> 检索该作者更多论文；超过 max 位可展开全部 */
export function AuthorList({
  authors,
  onAuthor,
  max = 5,
  className = '',
}: {
  authors?: string[];
  onAuthor?: (name: string) => void;
  max?: number;
  className?: string;
}) {
  const [all, setAll] = useState(false);
  const list = authors || [];
  if (!list.length) {
    return (
      <div className={`authors-list ${className}`}>
        <span className="meta-none">作者未知</span>
      </div>
    );
  }
  const shown = all ? list : list.slice(0, max);
  return (
    <div className={`authors-list ${className}`}>
      {shown.map((name, i) => (
        <span key={`${name}-${i}`} className="author-item">
          {onAuthor ? (
            <button
              type="button"
              className="auth-link"
              title={`检索 ${name} 的更多论文`}
              onClick={() => onAuthor(name)}
            >
              {name}
            </button>
          ) : (
            <span>{name}</span>
          )}
          {i < shown.length - 1 && <span className="author-sep">,</span>}
        </span>
      ))}
      {!all && list.length > max && (
        <button type="button" className="auth-more" onClick={() => setAll(true)}>
          等 {list.length} 人 · 展开全部
        </button>
      )}
    </div>
  );
}

export function venueLabel(p: Paper): string {
  const venue = p.venue || 'arXiv';
  if (venue.toLowerCase() === 'arxiv') {
    return p.primary_category ? `arXiv · ${p.primary_category}` : 'arXiv';
  }
  return p.venue_year ? `${venue} ${p.venue_year}` : venue;
}

/** 来源/会议、关键词两行详情；关键词点击检索，来源有明确会议/期刊时点击进入该来源信息流 */
export function PaperMeta({
  paper,
  onKeyword,
  onVenue,
  compact = false,
}: {
  paper: Paper;
  onKeyword?: (kw: string) => void;
  onVenue?: (venueId: string, venueName: string) => void;
  compact?: boolean;
}) {
  const keywords = (paper.keywords && paper.keywords.length ? paper.keywords : paper.tags) || [];
  const isPreprint = !paper.venue || paper.venue.toLowerCase() === 'arxiv';
  const venue = venueLabel(paper);
  const venueClickable = !!paper.venue_id && !isPreprint && !!onVenue;
  return (
    <div className={`meta-grid${compact ? ' compact' : ''}`}>
      {!isPreprint && (
        <div className="meta-row">
          <span className="meta-k">来源</span>
          <span className="meta-v">
            {venueClickable ? (
              <button
                type="button"
                className="meta-chip venue-btn"
                title={`查看 ${paper.venue} 的论文`}
                onClick={() => onVenue!(paper.venue_id!, paper.venue || '')}
              >
                {venue}
              </button>
            ) : (
              <span className="meta-chip venue">{venue}</span>
            )}
            {paper.venue_kind === 'journal' && <span className="meta-tag">期刊</span>}
            {paper.venue_kind === 'conference' && <span className="meta-tag">会议</span>}
          </span>
        </div>
      )}
      {(paper.tasks?.length || 0) > 0 && (
        <div className="meta-row">
          <span className="meta-k">任务</span>
          <span className="meta-v">
            {(paper.tasks || []).map((t) => (
              <span key={t} className="meta-chip task">
                {t}
              </span>
            ))}
          </span>
        </div>
      )}
      {(paper.methods?.length || 0) > 0 && (
        <div className="meta-row">
          <span className="meta-k">方法</span>
          <span className="meta-v">
            {(paper.methods || []).map((m) => (
              <span key={m} className="meta-chip method">
                {m}
              </span>
            ))}
          </span>
        </div>
      )}
      <div className="meta-row">
        <span className="meta-k">关键词</span>
        <span className="meta-v">
          {keywords.length ? (
            keywords.map((kw) => (
              <button
                key={kw}
                type="button"
                className="meta-chip kw"
                title={`检索相关关键词：${kw}`}
                onClick={() => onKeyword?.(kw)}
              >
                {kw}
              </button>
            ))
          ) : (
            <span className="meta-none">暂无</span>
          )}
        </span>
      </div>
    </div>
  );
}

/** Papers with Code 增强信息：引用数、GitHub 仓库（stars/官方）、HF 模型/数据集/Spaces、榜单排名 */
export function PwcResources({ paper }: { paper: Paper }) {
  const pw = paper.pwc;
  if (!pw) return null;
  const repos = pw.repositories || [];
  const ranks = pw.leaderboard_ranks || [];
  const cites = typeof pw.citation_count === 'number' ? pw.citation_count : 0;
  const hfParts: [string, number][] = [
    ['模型', (pw.hf_models || []).length],
    ['数据集', (pw.hf_datasets || []).length],
    ['Spaces', (pw.hf_spaces || []).length],
  ];
  const has = cites > 0 || repos.length > 0 || ranks.length > 0 || hfParts.some(([, n]) => n > 0);
  if (!has) return null;
  return (
    <div className="pwc-box">
      <div className="pwc-head">
        <span className="meta-k">Papers with Code</span>
        {pw.url && (
          <a className="pwc-link" href={pw.url} target="_blank" rel="noreferrer">
            查看 ↗
          </a>
        )}
      </div>
      <div className="pwc-badges">
        {cites > 0 && (
          <span className="pwc-badge cite" title="引用数（Papers with Code）">
            被引 {cites}
          </span>
        )}
        {repos.map((r) => (
          <a
            key={r.url || r.name}
            className="pwc-badge repo"
            href={r.url}
            target="_blank"
            rel="noreferrer"
            title={`${r.is_official ? '官方代码' : '相关代码'}${r.stars ? ` · ★ ${r.stars}` : ''}`}
          >
            ⌘ {r.name || 'GitHub'}
            {r.stars ? ` ★ ${r.stars}` : ''}
          </a>
        ))}
        {hfParts
          .filter(([, n]) => n > 0)
          .map(([label, n]) => (
            <span key={label} className="pwc-badge hf">
              HF {label} {n}
            </span>
          ))}
        {ranks.map((r) => (
          <span
            key={`${r.dataset}-${r.task}-${r.rank}`}
            className={`pwc-badge rank${r.rank === 1 ? ' sota' : ''}`}
            title={r.metric ? `指标 ${r.metric}` : ''}
          >
            {r.rank === 1 ? 'SOTA' : `#${r.rank}`} on {r.dataset}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 摘要：默认折叠 3 行，提供「展开阅读更多 / 收起」；展开时上报 expand 推荐信号 */
export function AbstractBlock({ text, onExpand }: { text?: string; onExpand?: () => void }) {
  const [open, setOpen] = useState(false);
  const content = String(text || '').trim();
  if (!content) return null;
  const long = content.length > 220;
  return (
    <div className="abstract-box">
      <div className="meta-k abstract-k">摘要</div>
      <p className={`abstract-text${!open && long ? ' clamped' : ''}`}>
        <MathText text={content} />
      </p>
      {long && (
        <button
          type="button"
          className="abstract-toggle"
          onClick={() => {
            if (!open) onExpand?.();
            setOpen((v) => !v);
          }}
        >
          {open ? '收起 ↑' : '展开阅读更多 ↓'}
        </button>
      )}
    </div>
  );
}
