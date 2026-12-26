import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { call, errMsg } from '../api';
import Icon, { type IconName } from '../components/Icon';
import type { CatalogConference, CatalogData, FeedFilter, Taxonomy, ToastFn } from '../types';

interface Props {
  taxonomy: Taxonomy | null;
  toast: ToastFn;
  onChanged: () => void;
  onPick: (f: FeedFilter) => void;
  /** 页签是否可见：每次切回探索页刷新目录快照（本地读取） */
  active?: boolean;
}

interface LibItem {
  slug: string;
  name: string;
  full_name?: string;
  description?: string;
  year?: number | null;
  trend_score?: number;
  recent_paper_count?: number;
  paper_count?: number;
}

function fmtSync(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtConfDates(c: CatalogConference): string {
  const s = String(c.start_date || '').slice(0, 10);
  const e = String(c.end_date || '').slice(0, 10);
  if (s && e) return s.slice(5) === e.slice(5) ? s : `${s} ~ ${e.slice(5)}`;
  return s || e || '';
}

function SectionTitle({
  title,
  subtitle,
  count,
  open,
  onToggle,
}: {
  title: string;
  subtitle?: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="section-head">
      <h3>
        <button
          type="button"
          className="section-toggle"
          aria-expanded={open}
          title={open ? `收起${title}` : `展开${title}`}
          onClick={onToggle}
        >
          <span className="section-caret" aria-hidden="true" />
          <span className="section-title-text">{title}{subtitle && <small>{subtitle}</small>}</span>
          {count !== undefined && <span className="section-count">{count}</span>}
        </button>
        <span className="section-open-hint">{open ? '点击收起' : '点击展开'}</span>
      </h3>
    </div>
  );
}

function LibrarySection({
  title,
  placeholder,
  items,
  kind,
  recentDays,
  subtitle,
  defaultOpen = false,
  onPick,
  onSync,
  syncing,
}: {
  title: string;
  subtitle?: string;
  placeholder: string;
  items: LibItem[];
  kind: 'method' | 'task';
  recentDays?: number;
  defaultOpen?: boolean;
  onPick: (f: FeedFilter) => void;
  onSync: () => void;
  syncing: boolean;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const [open, setOpen] = useState(defaultOpen);
  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (items || []).filter((m) => {
      if (!q) return true;
      return `${m.name} ${m.full_name || ''} ${m.slug} ${m.description || ''}`.toLowerCase().includes(q);
    });
    return list.sort(
      (a, b) => (b.trend_score || 0) - (a.trend_score || 0) || (b.recent_paper_count || 0) - (a.recent_paper_count || 0) || a.name.localeCompare(b.name),
    );
  }, [items, query]);
  const shown = sorted.slice(0, limit);
  return (
    <section className={`explore-section${open ? '' : ' is-collapsed'}`}>
      <SectionTitle title={title} subtitle={subtitle} count={items.length} open={open} onToggle={() => setOpen((v) => !v)} />
      {open &&
        (items.length === 0 ? (
          <div className="lib-empty">
            <button className="btn small primary" onClick={onSync} disabled={syncing}>
              {syncing ? '同步中…' : '↻ 同步目录'}
            </button>
          </div>
        ) : (
          <>
            <div className="lib-search">
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(20);
                }}
                placeholder={placeholder}
                aria-label={placeholder}
              />
              {query && <button type="button" className="lib-search-clear" onClick={() => { setQuery(''); setLimit(20); }} aria-label="清空搜索"><Icon name="close" /></button>}
            </div>
            {shown.length === 0 && <div className="lib-filter-empty">没有匹配「{query}」的条目。<button type="button" onClick={() => setQuery('')}>清空筛选</button></div>}
            <div className="lib-grid">
              {shown.map((m) => (
                <button key={m.slug} type="button" className="lib-card" onClick={() => onPick({ kind, id: m.slug, name: m.name })}>
                  <b className="lib-card-title">{m.name}</b>
                  {m.description && <p className="lib-desc">{m.description}</p>}
                  {(!!m.recent_paper_count || !!m.paper_count || !!m.year) && (
                    <div className="lib-card-foot">
                      {!!m.recent_paper_count && <span className="lib-meta trend">近{recentDays || 30}天 {m.recent_paper_count}</span>}
                      {!!m.paper_count && <span className="lib-meta">{m.paper_count} 篇</span>}
                      {!!m.year && <span className="lib-meta year">{m.year}</span>}
                    </div>
                  )}
                </button>
              ))}
            </div>
            {sorted.length > limit && (
              <div className="lib-more">
                <button type="button" className="btn small ghost" onClick={() => setLimit((n) => n + 40)}>
                  显示更多（还有 {sorted.length - limit}）
                </button>
              </div>
            )}
          </>
        ))}
    </section>
  );
}

export default function ExplorePage({ taxonomy, toast, onChanged, onPick, active = true }: Props) {
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [areaName, setAreaName] = useState('');
  const [areaQuery, setAreaQuery] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [busy, setBusy] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({ trending: true });
  const isOpen = (key: string) => !!openSections[key];
  const toggleSection = (key: string) => setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const loadCatalog = useCallback(() => {
    call<CatalogData>('getCatalog')
      .then(setCatalog)
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);
  useEffect(() => {
    if (active) loadCatalog();
  }, [active, loadCatalog]);

  async function doSync() {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await call<{ ok?: boolean; counts?: CatalogData['counts']; warnings?: string[] }>('syncCatalog', { force: true });
      loadCatalog();
      const c = res?.counts;
      if (c) {
        toast(
          `目录已同步：方法 ${c.methods} · 任务 ${c.tasks} · 分区 ${c.taskAreas ?? 0} · 会议 ${c.conferences}${res.warnings?.length ? '（部分来源失败）' : ''}`,
        );
      } else {
        toast('目录已同步');
      }
    } catch (err) {
      toast(errMsg(err), 'err');
    } finally {
      setSyncing(false);
    }
  }

  if (!taxonomy) {
    return (
      <main className="page">
        <div className="skeleton"><span className="spinner" />加载目录…</div>
      </main>
    );
  }

  async function addArea(e: FormEvent) {
    e.preventDefault();
    const nm = areaName.trim();
    if (!nm) return toast('请输入领域名称', 'warn');
    setBusy(true);
    try {
      await call('addCustomArea', { name: nm, query: areaQuery });
      toast(`已添加自定义领域：${nm}`);
      setAreaName('');
      setAreaQuery('');
      onChanged();
    } catch (err) {
      toast(errMsg(err), 'err');
    } finally {
      setBusy(false);
    }
  }

  async function removeArea(id: string, name: string) {
    try {
      await call('removeCustomArea', id);
      toast(`已移除自定义领域：${name}`);
      onChanged();
    } catch (err) {
      toast(errMsg(err), 'err');
    }
  }

  async function addAuthor(e: FormEvent) {
    e.preventDefault();
    const nm = authorName.trim();
    if (!nm) return toast('请输入研究者姓名', 'warn');
    setBusy(true);
    try {
      await call('addCustomAuthor', { name: nm });
      toast(`已添加研究者：${nm}`);
      setAuthorName('');
      onChanged();
    } catch (err) {
      toast(errMsg(err), 'err');
    } finally {
      setBusy(false);
    }
  }

  async function removeAuthor(id: string, name: string) {
    try {
      await call('removeCustomAuthor', id);
      toast(`已移除研究者：${name}`);
      onChanged();
    } catch (err) {
      toast(errMsg(err), 'err');
    }
  }

  const topDomains = catalog?.topDomains || [];
  const trendingDomains = catalog?.trendingDomains || [];
  const recentDays = catalog?.recentDays || 30;
  const methods = (catalog?.methods || []) as LibItem[];
  const tasks = (catalog?.tasks || []) as LibItem[];
  const taskAreas = catalog?.taskAreas || [];
  const conferences = catalog?.conferences || [];

  function jumpToSection(key: string, id: string) {
    setOpenSections((prev) => ({ ...prev, [key]: true }));
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
  }

  const overviewCards: { key: string; id: string; label: string; en: string; value: number; icon: IconName }[] = [
    { key: 'trending', id: 'explore-trending', label: '热门研究方向', en: 'Trending', value: topDomains.length + trendingDomains.length, icon: 'compass' },
    { key: 'taskAreas', id: 'explore-domains', label: '领域与细分任务', en: 'Domains', value: taskAreas.length, icon: 'layers' },
    { key: 'conferences', id: 'explore-conferences', label: '学术会议目录', en: 'Conferences', value: conferences.length, icon: 'book' },
    { key: 'areas', id: 'explore-areas', label: '我的兴趣订阅', en: 'Subscriptions', value: taxonomy.areas.length, icon: 'star' },
  ];

  return (
    <main className="page explore-page">
      <div className="explore-hero">
        <div>
          <div className="page-eyebrow">论文地图 · Papers with Code 目录</div>
          <h1>探索研究方向</h1>
          <p>按趋势、方法、任务、领域或学者进入专属信息流；点击任意卡片即可开始浏览。</p>
        </div>
        <div className="explore-sync">
          {catalog?.syncedAt ? <span><i className="sync-dot" />目录同步于 {fmtSync(catalog.syncedAt)}</span> : null}
          <button className="btn small" onClick={doSync} disabled={syncing}>
            <Icon name="refresh" className={syncing ? 'spin' : ''} />{syncing ? '同步中…' : '同步目录'}
          </button>
        </div>
      </div>

      <div className="explore-overview" aria-label="目录概览">
        {overviewCards.map((card) => (
          <button key={card.key} type="button" className="explore-overview-card" onClick={() => jumpToSection(card.key, card.id)}>
            <span className="explore-overview-icon"><Icon name={card.icon} /></span>
            <span className="explore-overview-copy"><strong>{card.value.toLocaleString()}</strong><span>{card.label}</span></span>
            <small>{card.en}</small>
          </button>
        ))}
      </div>

      <section id="explore-trending" className={`explore-section${isOpen('trending') ? '' : ' is-collapsed'}`}>
        <SectionTitle title="热门研究方向" subtitle="Trending Research" open={isOpen('trending')} onToggle={() => toggleSection('trending')} />
        {isOpen('trending') &&
          (topDomains.length === 0 && trendingDomains.length === 0 ? (
            <div className="lib-empty">
              <button className="btn small primary" onClick={doSync} disabled={syncing}>
                {syncing ? '同步中…' : '↻ 同步目录'}
              </button>
            </div>
          ) : (
            <div className="domain-columns">
              <div className="domain-group">
                <h4>高热度方向 <small>Top Domains</small></h4>
                <div className="domain-list">
                  {topDomains.map((d, i) => (
                    <button
                      key={d.slug}
                      type="button"
                      className="domain-item"
                      title={d.description || d.name}
                      onClick={() => onPick({ kind: 'task', id: d.slug, name: d.name })}
                    >
                      <span className="domain-rank">{String(i + 1).padStart(2, '0')}</span>
                      <span className="domain-name">{d.name}</span>
                      {!!d.paper_count && <em className="domain-count">{d.paper_count}</em>}
                    </button>
                  ))}
                </div>
              </div>
              <div className="domain-group">
                <h4>近期上升方向 <small>Rising</small></h4>
                <div className="domain-list">
                  {trendingDomains.map((d, i) => (
                    <button
                      key={d.slug}
                      type="button"
                      className="domain-item"
                      title={d.description || d.name}
                      onClick={() => onPick({ kind: 'task', id: d.slug, name: d.name })}
                    >
                      <span className="domain-rank">{String(i + 1).padStart(2, '0')}</span>
                      <span className="domain-name">{d.name}</span>
                      {!!d.recent_paper_count && (
                        <em className="domain-count trend">
                          近{recentDays}天 {d.recent_paper_count}
                        </em>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))}
      </section>

      <div id="explore-methods">
        <LibrarySection
          title="方法库"
          subtitle="Method Library"
          placeholder="搜索方法名称或描述，如 Transformer、GRPO…"
          items={methods}
          kind="method"
          defaultOpen
          recentDays={catalog?.recentDays}
          onPick={onPick}
          onSync={doSync}
          syncing={syncing}
        />
      </div>

      <LibrarySection
        title="任务库"
        subtitle="Task Library"
        placeholder="搜索任务名称或描述，如 Question Answering…"
        items={tasks}
        kind="task"
        recentDays={catalog?.recentDays}
        onPick={onPick}
        onSync={doSync}
        syncing={syncing}
      />

      <section id="explore-domains" className={`explore-section${isOpen('taskAreas') ? '' : ' is-collapsed'}`}>
        <SectionTitle
          title="全部领域"
          subtitle="All Domains"
          count={taskAreas.length}
          open={isOpen('taskAreas')}
          onToggle={() => toggleSection('taskAreas')}
        />
        {isOpen('taskAreas') &&
          (taskAreas.length === 0 ? (
            <div className="lib-empty">
              <button className="btn small primary" onClick={doSync} disabled={syncing}>
                {syncing ? '同步中…' : '↻ 同步目录'}
              </button>
            </div>
          ) : (
            <>
              <p className="sub">Browse research by area. Click any task to see trending work.</p>
              <div className="area-grid">
                {taskAreas.map((area) => (
                  <div key={area.id} className="area-card">
                    <div className="area-card-head">
                      <h4>{area.name}</h4>
                      <span className="area-meta">
                        {area.task_count} tasks · {area.paper_count.toLocaleString()} papers
                      </span>
                    </div>
                    {area.description && <p className="area-desc">{area.description}</p>}
                    <div className="area-tasks">
                      {area.tasks.map((t) => (
                        <button
                          key={t.slug}
                          type="button"
                          className="area-task"
                          title={t.name}
                          onClick={() => onPick({ kind: 'task', id: t.slug, name: t.name })}
                        >
                          <span className="area-task-name">{t.name}</span>
                          {!!t.paper_count && <em>{t.paper_count.toLocaleString()}</em>}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ))}
      </section>

      <section id="explore-conferences" className={`explore-section${isOpen('conferences') ? '' : ' is-collapsed'}`}>
        <SectionTitle
          title="学术会议"
          subtitle="Conferences"
          count={conferences.length}
          open={isOpen('conferences')}
          onToggle={() => toggleSection('conferences')}
        />
        {isOpen('conferences') &&
          (conferences.length === 0 ? (
            <div className="lib-empty">
              <button className="btn small primary" onClick={doSync} disabled={syncing}>
                {syncing ? '同步中…' : '↻ 同步目录'}
              </button>
            </div>
          ) : (
            <div className="conf-grid">
              {conferences.map((c) => (
                <button
                  key={c.slug}
                  type="button"
                  className="conf-card"
                  title={c.description || c.name}
                  onClick={() => onPick({ kind: 'venue', id: `pwc:${c.slug}`, name: c.name })}
                >
                  <div className="conf-name">
                    {c.short_name || c.name}
                    {c.year ? <span>{c.year}</span> : null}
                  </div>
                  {(() => {
                    const meta = [fmtConfDates(c), c.location].filter(Boolean).join(' · ');
                    return meta ? <div className="conf-meta">{meta}</div> : null;
                  })()}
                </button>
              ))}
            </div>
          ))}
      </section>

      <section id="explore-areas" className={`explore-section${isOpen('areas') ? '' : ' is-collapsed'}`}>
        <SectionTitle title="研究领域订阅" subtitle="Research Areas" count={taxonomy.areas.length} open={isOpen('areas')} onToggle={() => toggleSection('areas')} />
        {isOpen('areas') && (
          <>
            <div className="chip-grid">
              {taxonomy.areas.map((a) => (
                <span key={a.id} className="chip-wrap">
                  <button className="area-chip" onClick={() => onPick({ kind: 'area', id: a.id, name: a.name })}>
                    {a.name}
                    {a.dynamic && <em className="badge-inline">关键词</em>}
                    {a.custom && <em className="badge-inline custom">自定义</em>}
                  </button>
                  {a.custom && (
                    <button className="chip-x" title="移除该自定义领域" onClick={() => removeArea(a.id, a.name)}>
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
            <form className="add-form" onSubmit={addArea}>
              <input
                type="text"
                value={areaName}
                onChange={(e) => setAreaName(e.target.value)}
                placeholder="领域名称"
                maxLength={40}
              />
              <input
                type="text"
                value={areaQuery}
                onChange={(e) => setAreaQuery(e.target.value)}
                placeholder="可选：arXiv 检索式（如 all:agent AND all:planning）"
              />
              <button className="btn small primary" type="submit" disabled={busy || !areaName.trim()}>
                ＋ 添加领域
              </button>
            </form>
          </>
        )}
      </section>

      <section className={`explore-section${isOpen('authors') ? '' : ' is-collapsed'}`}>
        <SectionTitle title="研究者订阅" subtitle="Authors" count={taxonomy.authors.length} open={isOpen('authors')} onToggle={() => toggleSection('authors')} />
        {isOpen('authors') && (
          <>
            <div className="chip-grid">
              {taxonomy.authors.map((a) => (
                <span key={a.id} className="chip-wrap">
                  <button className="author-chip" onClick={() => onPick({ kind: 'author', id: a.id, name: a.name })}>
                    <span className="avatar">{a.name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>
                    {a.name}
                    {a.dynamic && <em className="badge-inline">高频</em>}
                    {a.custom && <em className="badge-inline custom">自定义</em>}
                  </button>
                  {a.custom && (
                    <button className="chip-x" title="移除该研究者" onClick={() => removeAuthor(a.id, a.name)}>
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
            <form className="add-form" onSubmit={addAuthor}>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                placeholder="研究者英文姓名（如 Yann LeCun）"
                maxLength={60}
              />
              <button className="btn small primary" type="submit" disabled={busy || !authorName.trim()}>
                ＋ 添加研究者
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
