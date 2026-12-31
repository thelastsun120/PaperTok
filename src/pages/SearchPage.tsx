import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { call, errMsg, fmtDate, track, cacheBadgeText, authorSearchQuery, keywordSearchQuery } from '../api';
import { AbstractBlock, AuthorList, MathText, PaperMeta } from '../components/PaperDetail';
import FolderPicker from '../components/FolderPicker';
import Icon from '../components/Icon';
import type { Favorite, Paper, SearchRequest, SearchResult, ToastFn } from '../types';

interface Props {
  toast: ToastFn;
  onLibraryChanged: () => void;
  /** 由其他页面（点击作者 / 关键词）注入的检索请求：自动填充并检索 */
  request?: SearchRequest | null;
  onPickVenue?: (venueId: string, venueName: string) => void;
}

const FIELDS: [string, string][] = [
  ['all', '全部'],
  ['title', '标题'],
  ['abstract', '摘要'],
  ['author', '作者'],
  ['category', '分类（如 cs.AI）'],
];
const SORTS: [string, string][] = [
  ['relevance', '相关度'],
  ['submittedDate', '最新提交'],
  ['lastUpdatedDate', '最近更新'],
];
const MAXES = [10, 20, 30, 50, 80, 100];
const RANGES = [
  { v: 0, l: '不限时间' },
  { v: 7, l: '近 7 天' },
  { v: 30, l: '近 30 天' },
  { v: 90, l: '近 90 天' },
  { v: 365, l: '近 1 年' },
];

function readPref(key: string, def: string): string {
  try {
    return window.localStorage.getItem(key) ?? def;
  } catch {
    return def;
  }
}
function writePref(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export default function SearchPage({ toast, onLibraryChanged, request, onPickVenue }: Props) {
  const [q, setQ] = useState('');
  const [field, setField] = useState('all');
  const [sortBy, setSortBy] = useState('relevance');
  const [loading, setLoading] = useState(false);
  const [meta, setMeta] = useState('');
  const [items, setItems] = useState<Paper[]>([]);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [favTarget, setFavTarget] = useState<Paper | null>(null);
  const [favSaving, setFavSaving] = useState(false);
  const lastRequestTs = useRef(0);
  const [max, setMax] = useState<number>(() => {
    const v = Number(readPref('pt.searchMax', '30'));
    return MAXES.includes(v) ? v : 30;
  });
  const [rangeDays, setRangeDays] = useState<number>(() => {
    const v = Number(readPref('pt.searchRange', '0'));
    return RANGES.some((r) => r.v === v) ? v : 0;
  });

  useEffect(() => {
    call<{ items: Favorite[] }>('getLibrary')
      .then((r) => setSavedIds(new Set(r.items.map((f) => f.paper.arxiv_id))))
      .catch(() => {});
  }, []);

  async function execute(query: string, fieldValue: string, force = false) {
    const queryText = String(query || '').trim();
    if (!queryText) {
      toast('请输入检索词', 'warn');
      return;
    }
    setLoading(true);
    setMeta('正在检索…');
    track('search', { query: queryText });
    try {
      const res = await call<SearchResult>('search', { query: queryText, field: fieldValue, sortBy, fuzzy: true, max, rangeDays, force });
      setItems(res.items);
      const badge = cacheBadgeText(res.cache);
      setMeta(`共命中 ${res.total} 条 · 返回 ${res.items.length} 条${badge ? ` · ${badge}` : ''}`);
      if (force) toast(`已从 arXiv 更新检索结果（${res.items.length} 条）`);
    } catch (err) {
      setMeta('');
      toast(`检索失败：${errMsg(err)}`, 'err');
    } finally {
      setLoading(false);
    }
  }

  function doSearch(e?: FormEvent) {
    e?.preventDefault();
    execute(q, field, false);
  }

  // 点击作者 / 关键词：在当前检索页直接改写检索词并检索
  function jumpQuery(query: string) {
    setQ(query);
    setField('all');
    execute(query, 'all', false);
  }

  // 外部（发现页 / 收藏页）点击作者、关键词：自动填充并检索
  useEffect(() => {
    if (!request || request.ts === lastRequestTs.current) return;
    lastRequestTs.current = request.ts;
    const f = request.field || 'all';
    setQ(request.query);
    setField(f);
    execute(request.query, f, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  function save(p: Paper) {
    if (savedIds.has(p.arxiv_id)) {
      toast('已经在收藏里了', 'warn');
      return;
    }
    // 先选择收藏夹，确认后再写入收藏
    setFavTarget(p);
  }

  async function confirmFavorite(folderId: string, folderName: string) {
    const p = favTarget;
    if (!p) return;
    setFavSaving(true);
    track('save', { paper: p });
    try {
      await call('saveFavorite', { paper: p, folderId });
      setSavedIds((s) => new Set(s).add(p.arxiv_id));
      setFavTarget(null);
      toast(folderId ? `已收藏到「${folderName}」` : '已收藏（未分类）');
      onLibraryChanged();
    } catch (e) {
      toast(`收藏失败：${errMsg(e)}`, 'err');
    } finally {
      setFavSaving(false);
    }
  }

  function download(p: Paper) {
    track('download', { paper: p });
    call<{ queued: boolean }>('startDownload', { arxivId: p.arxiv_id, pdfUrl: p.pdf_url, title: p.title })
      .then((r) => toast(r.queued ? '已加入下载队列，右下角可看进度' : '已在队列或已下载', r.queued ? 'ok' : 'warn'))
      .catch((e) => toast(`下载失败：${errMsg(e)}`, 'err'));
  }

  return (
    <main className="page search-page">
      <header className="page-header">
        <div>
          <div className="page-eyebrow">arXiv 检索与本地缓存</div>
          <h1>检索论文</h1>
          <p>优先读取本地检索缓存；未命中或点击「在线更新」时从 arXiv 拉取最新结果。</p>
        </div>
      </header>

      <form className="search-bar" onSubmit={doSearch}>
        <div className="search-query-row">
          <div className="search-input-wrap">
            <Icon name="search" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="输入关键词、论文标题或作者，支持 au: / cat: 检索式"
              aria-label="检索关键词、作者或主题"
              autoFocus
            />
            {q && <button type="button" className="search-clear" onClick={() => setQ('')} aria-label="清空检索词"><Icon name="close" /></button>}
          </div>
          <button className="btn primary search-submit" type="submit" disabled={loading}>
            <Icon name="search" />{loading ? '检索中…' : '检索'}
          </button>
          <button
            className="btn search-online-btn"
            type="button"
            onClick={() => execute(q, field, true)}
            disabled={loading || !q.trim()}
            title="跳过本地缓存，从 arXiv 拉取最新结果（会联网，较慢）"
          >
            <Icon name="refresh" />在线更新
          </button>
        </div>
        <div className="search-filter-grid">
          <label className="search-filter"><span>检索范围</span><select value={field} aria-label="检索范围" onChange={(e) => setField(e.target.value)}>
            {FIELDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
          <label className="search-filter"><span>排序方式</span><select value={sortBy} aria-label="排序方式" onChange={(e) => setSortBy(e.target.value)}>
            {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
          <label className="search-filter"><span>返回数量</span><select
            value={max}
            aria-label="返回数量"
            onChange={(e) => {
              const v = Number(e.target.value);
              setMax(v);
              writePref('pt.searchMax', String(v));
            }}
          >
            {MAXES.map((m) => <option key={m} value={m}>最多 {m} 条</option>)}
          </select></label>
          <label className="search-filter"><span>时间范围</span><select
            value={rangeDays}
            aria-label="时间范围"
            onChange={(e) => {
              const v = Number(e.target.value);
              setRangeDays(v);
              writePref('pt.searchRange', String(v));
            }}
          >
            {RANGES.map((r) => <option key={r.v} value={r.v}>{r.l}</option>)}
          </select></label>
        </div>
      </form>
      <div className="search-meta">
        <span>{meta || (items.length ? `当前显示 ${items.length} 条结果` : '')}</span>
        <span className="search-meta-tip">优先读取缓存 · 修改筛选后点击「检索」生效</span>
      </div>

      {loading && <div className="skeleton search-skeleton"><span className="spinner" />正在检索论文，请稍候…</div>}

      {!loading && items.length === 0 && meta === '' && (
        <div className="empty search-empty">
          <span className="empty-icon"><Icon name="search" /></span>
          <strong>从关键词、作者或主题开始</strong>
          <p>检索结果会写入本地检索缓存与论文库，再次检索或离线时可复看与收藏。</p>
          <div className="search-examples" aria-label="示例检索">
            {[
              { label: '多模态智能体', query: 'multimodal agent' },
              { label: '强化学习后训练', query: 'reinforcement learning post-training' },
              { label: 'cs.RO 机器人', query: 'cat:cs.RO' },
            ].map((example) => (
              <button key={example.query} type="button" className="search-example-chip" onClick={() => { setQ(example.query); setField('all'); void execute(example.query, 'all'); }}>
                {example.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {!loading && items.length === 0 && meta !== '' && (
        <div className="empty search-empty">
          <span className="empty-icon"><Icon name="search" /></span>
          <strong>没有找到匹配的论文</strong>
          <p>可以尝试放宽时间范围、减少限定词，或直接从 arXiv 在线拉取最新结果。</p>
          <button className="btn small primary" type="button" onClick={() => execute(q, field, true)} disabled={!q.trim()}>
            <Icon name="refresh" />从 arXiv 在线拉取
          </button>
        </div>
      )}

      {items.map((p) => {
        const saved = savedIds.has(p.arxiv_id);
        return (
          <article key={p.arxiv_id} className="result-card">
            <div className="r-title">
              <a href={p.abs_url} target="_blank" rel="noreferrer" onClick={() => track('search_click', { paper: p })}>
                <MathText text={p.title} />
              </a>
            </div>
            <AuthorList authors={p.authors} max={5} onAuthor={(name) => jumpQuery(authorSearchQuery(name))} />
            <PaperMeta
              paper={p}
              compact
              onKeyword={(kw) => jumpQuery(keywordSearchQuery(kw))}
              onVenue={onPickVenue}
            />
            <div className="r-meta">
              {p.published && <span>{fmtDate(p.published)}</span>}
              {(p.categories || []).slice(0, 3).map((c) => (
                <span key={c} className="chip">
                  {c}
                </span>
              ))}
              {typeof p.score === 'number' && <span className="score-pill">相关度 {Math.round(p.score * 100)}%</span>}
              <span className="id-mono">{p.arxiv_id}</span>
            </div>
            <AbstractBlock text={p.abstract} onExpand={() => track('expand', { paper: p })} />
            <div className="r-actions">
              <button className={`btn small ${saved ? 'saved' : ''}`} onClick={() => save(p)}>
                <Icon name="star" />{saved ? '已收藏' : '收藏'}
              </button>
              <button className="btn small" onClick={() => download(p)}>
                <Icon name="download" />下载 PDF
              </button>
              <a className="btn small" href={p.abs_url} target="_blank" rel="noreferrer">
                <Icon name="external" />打开 arXiv
              </a>
            </div>
          </article>
        );
      })}

      {favTarget && (
        <FolderPicker
          paperTitle={favTarget.title}
          busy={favSaving}
          toast={toast}
          onCancel={() => {
            if (!favSaving) setFavTarget(null);
          }}
          onConfirm={confirmFavorite}
        />
      )}
    </main>
  );
}
