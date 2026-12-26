import { useCallback, useEffect, useRef, useState } from 'react';
import { call, errMsg, fmtDate, track, cacheBadgeText, authorSearchQuery, keywordSearchQuery } from '../api';
import { AbstractBlock, AuthorList, MathText, PaperMeta, PwcResources, venueLabel } from '../components/PaperDetail';
import FolderPicker from '../components/FolderPicker';
import Icon from '../components/Icon';
import type { CacheMeta, FeedFilter, FeedMode, FeedResult, Paper, ProfileSummary, Taxonomy, ToastFn } from '../types';

interface Props {
  filter: FeedFilter;
  setFilter: (f: FeedFilter) => void;
  toast: ToastFn;
  onLibraryChanged: () => void;
  onStatsChanged: () => void;
  taxonomy?: Taxonomy | null;
  /** 当前页签是否可见：不可见时暂停快捷键、停留计时与预取判断（页面本身保持挂载） */
  active?: boolean;
  /** 点击作者 / 关键词：跳到检索页并自动检索 */
  onSearch?: (query: string) => void;
  /** 点击来源会议/期刊：跳到该来源信息流 */
  onPickVenue?: (venueId: string, venueName: string) => void;
}

const MODES: { id: FeedMode; name: string }[] = [
  { id: 'trending', name: '热门' },
  { id: 'foryou', name: '为你推荐' },
  { id: 'random', name: '随机' },
];
// 每次「更新」从 arXiv 拉入本地库的数量；本地推荐流不设固定总数
const PULL_COUNTS = [20, 50, 100];
// 每次从本地库追加推荐的条数
const PAGE_SIZE = 20;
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

function fmtUpdated(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function poolArgsOf(filter: FeedFilter): Record<string, unknown> {
  if (filter.kind === 'mode') return { mode: filter.mode };
  if (filter.kind === 'area') return { areaId: filter.id };
  if (filter.kind === 'venue') return { venueId: filter.id };
  if (filter.kind === 'method') return { methodId: filter.id };
  if (filter.kind === 'task') return { taskId: filter.id };
  if (filter.kind === 'paper') return { paperId: filter.id };
  if (filter.kind === 'session') {
    return { session: { venueId: filter.venueId, venue: filter.venue, venueYear: filter.venueYear, type: filter.type } };
  }
  return { authorId: filter.id };
}

// 把 PwC 增强结果合并回当前卡片：只补 pwc/tasks/methods/会议/tldr，不覆盖当前已加载列表里的推荐字段
function mergeEnriched(old: Paper, fresh: Paper): Paper {
  const keepVenue = !!old.venue && old.venue.toLowerCase() !== 'arxiv';
  return {
    ...old,
    tasks: fresh.tasks?.length ? fresh.tasks : old.tasks,
    methods: fresh.methods?.length ? fresh.methods : old.methods,
    pwc: fresh.pwc || old.pwc,
    venue: keepVenue ? old.venue : fresh.venue || old.venue,
    venue_id: old.venue_id || fresh.venue_id || '',
    venue_kind: keepVenue ? old.venue_kind : fresh.venue_kind || old.venue_kind,
    venue_year: old.venue_year || fresh.venue_year || '',
    tldr: old.tldr && old.tldr.problem ? old.tldr : fresh.tldr || old.tldr,
    keywords: old.keywords?.length ? old.keywords : fresh.keywords,
  };
}

export default function FeedPage({ filter, setFilter, toast, onLibraryChanged, onStatsChanged, taxonomy, active = true, onSearch, onPickVenue }: Props) {
  const [label, setLabel] = useState('');
  const [items, setItems] = useState<Paper[]>([]);
  const itemsRef = useRef<Paper[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [streamBlocked, setStreamBlocked] = useState(false);
  const streamBlockedRef = useRef(false);
  const cycledNoticeRef = useRef(false);
  const [error, setError] = useState('');
  const [anim, setAnim] = useState<'next' | 'prev'>('next');
  const [reloadKey, setReloadKey] = useState(0);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [favTarget, setFavTarget] = useState<Paper | null>(null);
  const [favSaving, setFavSaving] = useState(false);
  const [profile, setProfile] = useState<ProfileSummary | null>(null);
  const [cacheMeta, setCacheMeta] = useState<CacheMeta | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<'detail' | 'list'>(() => (readPref('pt.feedView', 'detail') === 'list' ? 'list' : 'detail'));
  function changeView(v: 'detail' | 'list') {
    setViewMode(v);
    try {
      window.localStorage.setItem('pt.feedView', v);
    } catch {
      /* ignore */
    }
  }
  const [needsUpdate, setNeedsUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateSecs, setUpdateSecs] = useState(0);
  const [updateErr, setUpdateErr] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  // 更新耗时计时：按钮上显示已等待秒数，避免长时间无反馈像卡死
  useEffect(() => {
    if (!updating) return undefined;
    setUpdateSecs(0);
    const t = window.setInterval(() => setUpdateSecs((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [updating]);

  // 「更新拉取」数量：仅作用于连接 arXiv 的更新，不影响本地推荐流的无限加载
  const [pullSize, setPullSize] = useState<number>(() => {
    const v = Number(readPref('pt.feedCount', '20'));
    return PULL_COUNTS.includes(v) ? v : 20;
  });
  const [rangeDays, setRangeDays] = useState<number>(() => {
    const v = Number(readPref('pt.feedRange', '0'));
    return RANGES.some((r) => r.v === v) ? v : 0;
  });

  function changePullSize(v: number) {
    setPullSize(v);
    try {
      window.localStorage.setItem('pt.feedCount', String(v));
    } catch {
      /* ignore */
    }
  }
  function changeRange(v: number) {
    setRangeDays(v);
    try {
      window.localStorage.setItem('pt.feedRange', String(v));
    } catch {
      /* ignore */
    }
  }

  const current = items[index];
  const mode = filter.kind === 'mode' ? filter.mode : null;
  const filterName =
    filter.kind === 'mode'
      ? ''
      : filter.kind === 'session'
        ? `${filter.venue}${filter.venueYear ? ` ${filter.venueYear}` : ''} · ${filter.type}`
        : filter.kind === 'paper' && filter.name.length > 36
          ? `${filter.name.slice(0, 36)}…`
          : filter.name;

  function applyItems(next: Paper[]) {
    itemsRef.current = next;
    setItems(next);
  }

  // 首次进入 / 切换来源 / 改时间范围 / 重新加载：取本地库第一页
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    applyItems([]);
    setIndex(0);
    setProfile(null);
    setCacheMeta(null);
    setUpdatedAt(null);
    setNeedsUpdate(false);
    setUpdateErr('');
    setLoadingMore(false);
    loadingMoreRef.current = false;
    setStreamBlocked(false);
    streamBlockedRef.current = false;
    cycledNoticeRef.current = false;
    const args = { ...poolArgsOf(filter), limit: PAGE_SIZE, rangeDays, exclude: [], refresh: false };
    call<FeedResult>('getFeedPage', args)
      .then((res) => {
        if (cancelled) return;
        setLabel(res.label || '');
        applyItems(res.items || []);
        setProfile(res.profile || null);
        setCacheMeta(res.cache || null);
        setUpdatedAt(res.updatedAt ?? null);
        setNeedsUpdate(!!res.needsUpdate);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(errMsg(e));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, reloadKey, rangeDays]);

  // 已收藏集合
  useEffect(() => {
    call<{ items: { paper: Paper }[] }>('getLibrary')
      .then((r) => setSavedIds(new Set(r.items.map((f) => f.paper.arxiv_id))))
      .catch(() => {});
  }, []);

  // 拉取本地库下一页（append=true 追加；false 表示重选/刷新替换）。不联网。
  async function fetchPage({ refresh = false, append = false }: { refresh?: boolean; append?: boolean }): Promise<Paper[]> {
    const exclude = append ? itemsRef.current.slice(-800).map((p) => p.arxiv_id) : [];
    const args = { ...poolArgsOf(filter), limit: PAGE_SIZE, rangeDays, exclude, refresh };
    const res = await call<FeedResult>('getFeedPage', args);
    setLabel(res.label || '');
    if (res.profile) setProfile(res.profile);
    setCacheMeta(res.cache || null);
    if (res.updatedAt !== undefined) setUpdatedAt(res.updatedAt ?? null);
    setNeedsUpdate(!!res.needsUpdate);
    const incoming = res.items || [];
    if (res.cycled && !cycledNoticeRef.current) {
      cycledNoticeRef.current = true;
      toast('本地库已刷完一轮，已重新洗牌循环推荐', 'ok');
    }
    if (!res.cycled) cycledNoticeRef.current = false;
    if (!append) {
      applyItems(incoming);
      return incoming;
    }
    const have = new Set(itemsRef.current.map((x) => x.arxiv_id));
    const added = incoming.filter((p) => !have.has(p.arxiv_id));
    if (added.length) {
      const merged = [...itemsRef.current, ...added];
      applyItems(merged);
      setStreamBlocked(false);
      streamBlockedRef.current = false;
    } else {
      setStreamBlocked(true);
      streamBlockedRef.current = true;
    }
    return added;
  }

  // 无限加载：滑/翻到底部时从本地库追加下一页（本地库刷完后端自动洗牌循环，不会固定数量）
  async function loadMore(): Promise<Paper[]> {
    if (loadingMoreRef.current || loading || streamBlockedRef.current) return [];
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      return await fetchPage({ refresh: false, append: true });
    } catch (e) {
      toast(`从本地库加载更多失败：${errMsg(e)}`, 'err');
      return [];
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }

  // 本地「刷新」：不联网，从本地库重新挑选/洗牌推荐（替换当前列表）
  async function refreshLocal() {
    if (loading || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setStreamBlocked(false);
    streamBlockedRef.current = false;
    cycledNoticeRef.current = false;
    try {
      const incoming = await fetchPage({ refresh: true, append: false });
      setIndex(0);
      listRef.current?.scrollTo({ top: 0 });
      toast(`已从本地库重新挑选推荐：${incoming.length} 篇`);
    } catch (e) {
      toast(`刷新失败：${errMsg(e)}`, 'err');
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }

  // 打开详细卡片时按需补全 Papers with Code 数据（引用 / 代码 / HF / 榜单），失败静默不影响浏览
  const currentId = current?.arxiv_id;
  useEffect(() => {
    if (!active || viewMode !== 'detail' || !currentId) return undefined;
    const paper = current;
    if (!paper) return undefined;
    const fresh = paper.pwc?.enriched_at && Date.now() - paper.pwc.enriched_at < 7 * 86400000;
    if (fresh) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      call<{ ok?: boolean; paper?: Paper }>('enrichPaper', { paper })
        .then((res) => {
          if (cancelled || !res?.ok || !res.paper) return;
          const updated = res.paper;
          setItems((prev) => {
            const next = prev.map((x) => (x.arxiv_id === currentId ? mergeEnriched(x, updated) : x));
            itemsRef.current = next;
            return next;
          });
        })
        .catch(() => {});
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, active, viewMode]);

  // 停留时长埋点（推荐信号）：切卡/离开页面/切走页签/重载时上报 view（只统计页签可见时间）；
  // 只有停留 ≥3s 才记为“已读”——快速翻页/切换不会误伤列表
  useEffect(() => {
    if (!current || !active || viewMode !== 'detail') return undefined;
    const paper = current;
    const started = Date.now();
    return () => {
      const dwell = Date.now() - started;
      track('view', { paper, dwellMs: dwell });
      if (dwell >= 3000) call('recordSeen', paper).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, active, viewMode]);

  function next() {
    setAnim('next');
    const arr = itemsRef.current;
    if (index < arr.length - 1) {
      setIndex((i) => Math.min(i + 1, arr.length - 1));
      return;
    }
    // 已到当前已加载列表末尾：自动从本地库加载下一页并前进到新第一条
    void loadMore().then((added) => {
      if (added.length) setIndex((prev) => Math.min(prev + 1, itemsRef.current.length - 1));
    });
  }
  const prev = useCallback(() => {
    setAnim('prev');
    setIndex((i) => Math.max(i - 1, 0));
  }, []);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  // 短片式预加载：接近当前列表尾部时提前从本地库取下一页（无网络请求，很快）
  useEffect(() => {
    if (!active || loading || loadingMore || streamBlocked || items.length === 0) return;
    if (viewMode === 'detail' && index >= items.length - 4) {
      void loadMore();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, loading, loadingMore, streamBlocked, index, items.length, viewMode]);

  // 显式「更新」：唯一会联网的入口——并行从 arXiv（当前来源）与 Papers with Code 拉取并合并入库，再用本地推荐流展示
  async function doUpdate() {
    if (updating) return;
    setUpdating(true);
    setUpdateErr('');
    try {
      const res = await call<FeedResult>('updateFeed', { ...poolArgsOf(filter), count: pullSize, rangeDays });
      setLabel(res.label || '');
      applyItems(res.items || []);
      setIndex(0);
      setProfile(res.profile || null);
      setCacheMeta(res.cache || null);
      setUpdatedAt(res.updatedAt ?? Date.now());
      setNeedsUpdate(false);
      setError('');
      setUpdateErr('');
      setLoading(false);
      setStreamBlocked(false);
      streamBlockedRef.current = false;
      cycledNoticeRef.current = false;
      listRef.current?.scrollTo({ top: 0 });
      const pwcPart = res.pwcMerged ? `，Papers with Code 合并 ${res.pwcMerged} 篇` : '';
      const removedPart = res.removedPapers ? `，回收 ${res.removedPapers} 篇` : '';
      const localPart = `，新增 ${res.addedPapers ?? 0} 篇${removedPart}，数据库共 ${res.libraryTotal ?? res.totalLocal ?? 0} 篇`;
      if (res.primarySource === 'pwc') {
        const sourceTotal = res.pwcTotal ? `，来源共 ${res.pwcTotal} 篇` : '';
        toast(`已从 Papers with Code 更新到本地库（拉取 ${res.pwcMerged || 0} 篇${sourceTotal}）${localPart}`);
      } else if (res.pwcFallback) {
        toast(`Papers with Code 更新失败：${res.pwcError || '未知原因'}；已回退 arXiv 拉取${localPart}`, 'warn');
      } else if (res.arxivError) {
        toast(`arXiv 更新失败：${res.arxivError}；Papers with Code 已合并 ${res.pwcMerged || 0} 篇${localPart}`, 'warn');
      } else if (res.pwcError) {
        toast(`已从 arXiv 更新（每页 ${pullSize} 篇）${pwcPart}${localPart}；Papers with Code 未合并：${res.pwcError}`, 'warn');
      } else {
        toast(`已更新到本地库，arXiv 每页 ${pullSize} 篇${pwcPart}${localPart}`);
      }
    } catch (e) {
      const msg = errMsg(e);
      setUpdateErr(msg);
      toast(msg, 'err');
    } finally {
      setUpdating(false);
    }
  }

  const savePaper = useCallback(
    (p: Paper) => {
      if (savedIds.has(p.arxiv_id)) {
        toast('已经在收藏里了', 'warn');
        return;
      }
      // 先选择收藏夹，确认后再写入收藏
      setFavTarget(p);
    },
    [savedIds, toast],
  );

  const confirmFavorite = useCallback(
    async (folderId: string, folderName: string) => {
      const p = favTarget;
      if (!p) return;
      setFavSaving(true);
      track('save', { paper: p });
      call('recordSeen', p).catch(() => {});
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
    },
    [favTarget, toast, onLibraryChanged],
  );

  const save = useCallback(() => {
    if (current) savePaper(current);
  }, [current, savePaper]);

  const download = useCallback(() => {
    if (!current) return;
    track('download', { paper: current });
    call('recordSeen', current).catch(() => {});
    call<{ queued: boolean }>('startDownload', { arxivId: current.arxiv_id, pdfUrl: current.pdf_url, title: current.title })
      .then((r) => {
        toast(r.queued ? '已加入下载队列，右下角可看进度' : '这篇已在下载队列或已下载', r.queued ? 'ok' : 'warn');
        onStatsChanged();
      })
      .catch((e) => toast(`下载失败：${errMsg(e)}`, 'err'));
  }, [current, toast, onStatsChanged]);

  const openAbs = useCallback(() => {
    if (!current) return;
    track('open_abs', { paper: current });
    call('recordSeen', current).catch(() => {});
    window.open(current.abs_url, '_blank', 'noopener');
  }, [current]);

  // 不感兴趣：记录负反馈 + 当前列表立即移除该论文
  const dislike = useCallback(() => {
    if (!current) return;
    const id = current.arxiv_id;
    track('dislike', { paper: current });
    call('recordSeen', current).catch(() => {});
    const remaining = itemsRef.current.filter((x) => x.arxiv_id !== id);
    itemsRef.current = remaining;
    setItems(remaining);
    setIndex((i) => Math.min(i, Math.max(0, remaining.length - 1)));
    toast('已收到反馈，会减少类似推荐', 'ok');
  }, [current, toast]);

  // 键盘快捷键（仅页签可见且详细卡片模式生效；收藏夹弹层打开时停用）
  useEffect(() => {
    if (!active || viewMode !== 'detail' || favTarget) return undefined;
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (loading || !current) return;
      if (ev.key === 'ArrowDown' || ev.key === ' ' || ev.key === 'j' || ev.key === 'J') {
        ev.preventDefault();
        next();
      } else if (ev.key === 'ArrowUp' || ev.key === 'k' || ev.key === 'K') {
        ev.preventDefault();
        prev();
      } else if (ev.key === 's' || ev.key === 'S') save();
      else if (ev.key === 'o' || ev.key === 'O') openAbs();
      else if (ev.key === 'd' || ev.key === 'D') download();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, viewMode, favTarget, current, loading, index, items.length, next, prev, save, openAbs, download]);

  const atEnd = items.length > 0 && index >= items.length - 1;
  const isSaved = !!current && savedIds.has(current.arxiv_id);
  // 探索页实体流（方法 / 任务 / PwC 会议）：主源为 Papers with Code
  const pwcPrimary = filter.kind === 'method' || filter.kind === 'task' || (filter.kind === 'venue' && filter.id.startsWith('pwc:'));

  function onListScroll(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 320) void loadMore();
  }

  function pickSeed(areaId: string, name: string) {
    call('trackEvent', { type: 'area_pick', areaId })
      .then(() => {
        toast(`已记录兴趣方向：${name}`);
        reload();
      })
      .catch((e) => toast(errMsg(e), 'err'));
  }

  return (
    <main className="page feed-page">
      <div className="feed-toolbar">
      <div className="feed-head">
        {mode ? (
          <div className="mode-tabs">
            {MODES.map((m) => (
              <button key={m.id} className={mode === m.id ? 'active' : ''} onClick={() => setFilter({ kind: 'mode', mode: m.id })}>
                {m.name}
              </button>
            ))}
          </div>
        ) : (
          <div className="filter-banner">
            <span>
              {filter.kind === 'session' ? '专场：' : '探索：'}
              <b style={{ color: 'var(--text)' }}>{filterName}</b>
            </span>
            <button className="btn small ghost" onClick={() => setFilter({ kind: 'mode', mode: 'trending' })}>
              返回信息流
            </button>
          </div>
        )}
        {mode && label && <span className="feed-label">{label}</span>}
        {cacheMeta && cacheBadgeText(cacheMeta) && <span className="cache-badge">{cacheBadgeText(cacheMeta)}</span>}
        {viewMode === 'detail' && items.length > 0 && <span className="feed-position" title="当前位置 / 已加载数量">{index + 1}<em>/ {items.length}</em></span>}
        <div className="view-toggle" role="tablist" aria-label="浏览模式">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'detail'}
            className={viewMode === 'detail' ? 'active' : ''}
            onClick={() => changeView('detail')}
            title="单篇详细卡片，逐条翻看"
          >
            <Icon name="panel" />详细
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'list'}
            className={viewMode === 'list' ? 'active' : ''}
            onClick={() => changeView('list')}
            title="平铺简略列表，滚动浏览"
          >
            <Icon name="list" />平铺
          </button>
        </div>
      </div>

      <div className="feed-opts">
        <label title={pwcPrimary ? '每次点击「↻ 更新」从 Papers with Code 拉入本地库的论文数量（失败时回退 arXiv）' : 'arXiv 每页数量，更新时刷新最新页并继续拉取一页历史论文'}>
          每页拉取
          <select value={pullSize} onChange={(e) => changePullSize(Number(e.target.value))}>
            {PULL_COUNTS.map((c) => (
              <option key={c} value={c}>
                {c} 篇
              </option>
            ))}
          </select>
        </label>
        <label>
          时间范围
          <select value={rangeDays} onChange={(e) => changeRange(Number(e.target.value))}>
            {RANGES.map((r) => (
              <option key={r.v} value={r.v}>
                {r.l}
              </option>
            ))}
          </select>
        </label>
        <button
          className="btn small refresh-btn"
          onClick={refreshLocal}
          disabled={loading || loadingMore || updating}
          title="从本地库重新挑选/洗牌推荐（不联网）"
        >
          <Icon name="refresh" className={loadingMore && !atEnd ? 'spin' : ''} />{loadingMore && !atEnd ? '加载中…' : '刷新'}
        </button>
        <button
          className="btn small primary update-btn"
          onClick={doUpdate}
          disabled={updating || loading}
          title={updating ? `正在从 ${pwcPrimary ? 'Papers with Code' : 'arXiv'} 拉取新论文，较慢时请稍候` : pwcPrimary ? '从 Papers with Code 拉取该实体下的论文（失败时回退 arXiv）' : '从 arXiv（及 Papers with Code 趋势）更新本地库'}
        >
          <Icon name="refresh" className={updating ? 'spin' : ''} />{updating ? `更新中 ${updateSecs}s` : '更新论文'}
        </button>
        {(updatedAt || needsUpdate) && (
          <span className="feed-opts-tip"><Icon name="clock" />{updatedAt ? `更新于 ${fmtUpdated(updatedAt)}` : '本地库暂无此来源内容'}</span>
        )}
      </div>
      </div>
      {updateErr && (
        <div className="update-err" role="alert">
          ⚠ {updateErr}
        </div>
      )}

      {mode === 'foryou' && profile && (
        <div className="profile-banner">
          {profile.stage === 'cold' ? (
            <div>
              <b>冷启动</b>：还没有足够的行为记录。选几个感兴趣的方向，推荐会立刻更准：
              <div className="seed-chips">
                {(taxonomy?.areas || []).map((a) => (
                  <button key={a.id} className="seed-chip" onClick={() => pickSeed(a.id, a.name)}>
                    {a.name}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <span>
              推荐依据：{profile.topKeywords?.length
                ? profile.topKeywords.slice(0, 3).join(' · ')
                : profile.topConcepts.slice(0, 3).map((c) => c.label).join(' · ')}
              {profile.topCats.length > 0 && <span>｜ 偏好 {profile.topCats.map((c) => c.cat).join(' / ')} ｜ </span>}
              基于 <b>{profile.signals}</b> 次互动 · 探索位 {Math.round(profile.exploreRatio * 100)}%
            </span>
          )}
        </div>
      )}

      {loading && (
        <div className="skeleton">
          <span className="spinner" />
          正在从本地库加载推荐…
        </div>
      )}

      {!loading && error && (
        <div className="empty">
          <strong>加载失败</strong>
          <div className="err-text">{error}</div>
          <div style={{ marginTop: 14 }}>
            <button className="btn primary" onClick={reload}>
              重试
            </button>
          </div>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="empty">
          <strong>{needsUpdate ? '本地库里还没有这部分论文' : '本地库暂无更多内容'}</strong>
          {needsUpdate ? (
            <>
              <div style={{ marginTop: 12 }}>
                <button className="btn primary" onClick={doUpdate} disabled={updating}>
                  {updating ? `更新中… ${updateSecs}s（请稍候）` : pwcPrimary ? '↻ 更新（从 Papers with Code 拉取到本地库）' : '↻ 更新（从 arXiv 拉取到本地库）'}
                </button>
              </div>
            </>
          ) : (
            <div style={{ marginTop: 12 }}>
              <button className="btn primary" onClick={refreshLocal} disabled={loadingMore}>
                刷新本地推荐
              </button>
              <button className="btn" style={{ marginLeft: 8 }} onClick={doUpdate} disabled={updating}>
                从 arXiv 更新
              </button>
            </div>
          )}
        </div>
      )}

      {!loading && !error && items.length > 0 && viewMode === 'list' && (
        <>
          <div className="paper-list" role="list" ref={listRef} onScroll={onListScroll}>
            {items.map((p, i) => {
              const nonArxiv = !!p.venue && p.venue.toLowerCase() !== 'arxiv';
              const kws = (p.keywords && p.keywords.length ? p.keywords : p.tags) || [];
              const au = p.authors || [];
              const saved = savedIds.has(p.arxiv_id);
              const snippet = p.tldr?.problem || p.abstract || '';
              return (
                <article
                  key={`${p.arxiv_id}-${i}`}
                  role="listitem"
                  tabIndex={0}
                  className={`paper-row${i === index ? ' current' : ''}`}
                  onClick={() => {
                    setIndex(i);
                    changeView('detail');
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                      ev.preventDefault();
                      setIndex(i);
                      changeView('detail');
                    }
                  }}
                >
                  <span className="row-idx">{String(i + 1).padStart(2, '0')}</span>
                  <div className="row-main">
                    <div className="row-title">
                      <MathText text={p.title} />
                    </div>
                    <div className="row-sub">
                      <span className="row-authors">
                        {au.length ? `${au.slice(0, 3).join(', ')}${au.length > 3 ? ` 等 ${au.length} 人` : ''}` : '作者未知'}
                      </span>
                      <span>{fmtDate(p.published)}</span>
                      {p.primary_category && <span className="chip">{p.primary_category}</span>}
                      {nonArxiv && <span className="chip accent">{venueLabel(p)}</span>}
                      {kws.slice(0, 3).map((kw) => (
                        <span key={kw} className="row-kw">
                          {kw}
                        </span>
                      ))}
                    </div>
                    {snippet && (
                      <div className="row-snippet">
                        <MathText text={snippet} />
                      </div>
                    )}
                  </div>
                  <div className="row-side">
                    <button
                      type="button"
                      className={`row-star${saved ? ' saved' : ''}`}
                      title={saved ? '已收藏' : '收藏'}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        savePaper(p);
                      }}
                    >
                      {saved ? '★' : '☆'}
                    </button>
                    <a
                      className="row-open"
                      href={p.abs_url}
                      target="_blank"
                      rel="noreferrer"
                      title="打开 arXiv"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        track('open_abs', { paper: p });
                      }}
                    >
                      ↗
                    </a>
                  </div>
                </article>
              );
            })}
            {(loadingMore || streamBlocked) && (
              <div className="list-foot">
                {loadingMore ? '正在加载更多…' : '本地库暂无更多内容，点「↻ 更新」拉取新论文'}
              </div>
            )}
          </div>
        </>
      )}

      {!loading && !error && current && viewMode === 'detail' && (
        <>
          <div className="deck">
            <article key={current.arxiv_id} className={`paper-card anim-${anim}`}>
              <div className="card-top">
                {current.primary_category && <span className="chip accent">{current.primary_category}</span>}
                <span className="date">
                  {fmtDate(current.published)} · {current.arxiv_id}
                </span>
              </div>

              <h1>
                <MathText text={current.title} />
              </h1>
              <AuthorList
                authors={current.authors}
                max={6}
                onAuthor={onSearch ? (name) => onSearch(authorSearchQuery(name)) : undefined}
              />

              {current.reasons && current.reasons.length > 0 && (
                <div className="reasons">
                  {current.reasons.map((r) => (
                    <span key={r} className={`reason${r.startsWith('探索') ? ' explore' : ''}`}>
                      {r}
                    </span>
                  ))}
                </div>
              )}

              <PaperMeta
                paper={current}
                onKeyword={onSearch ? (kw) => onSearch(keywordSearchQuery(kw)) : undefined}
                onVenue={onPickVenue}
              />
              <PwcResources paper={current} />

              {current.tldr && (current.tldr.problem || current.tldr.approach || current.tldr.outcome) && (
                <div className="tldr">
                  {current.tldr.problem && (
                    <div className="tldr-row problem">
                      <span className="tldr-tag">问题</span>
                      <p>
                        <MathText text={current.tldr.problem} />
                      </p>
                    </div>
                  )}
                  {current.tldr.approach && (
                    <div className="tldr-row approach">
                      <span className="tldr-tag">方法</span>
                      <p>
                        <MathText text={current.tldr.approach} />
                      </p>
                    </div>
                  )}
                  {current.tldr.outcome && (
                    <div className="tldr-row outcome">
                      <span className="tldr-tag">结果</span>
                      <p>
                        <MathText text={current.tldr.outcome} />
                      </p>
                    </div>
                  )}
                </div>
              )}

              <AbstractBlock text={current.abstract} onExpand={() => track('expand', { paper: current })} />

              <div className="card-actions">
                <button className={`btn small ${isSaved ? 'saved' : ''}`} onClick={save}>
                  <Icon name="star" />{isSaved ? '已收藏' : '收藏'}<kbd>S</kbd>
                </button>
                <button className="btn small" onClick={download}>
                  <Icon name="download" />下载 PDF<kbd>D</kbd>
                </button>
                <button className="btn small" onClick={openAbs}>
                  <Icon name="external" />打开 arXiv<kbd>O</kbd>
                </button>
                <button className="btn small dislike-btn" onClick={dislike} title="减少此类推荐，并在当前列表移除">
                  不感兴趣
                </button>
              </div>
            </article>
          </div>

          <div className="deck-nav">
            <div className="deck-nav-buttons">
              <button className="btn small" disabled={index === 0} onClick={prev} aria-label="上一篇论文">
                <Icon name="arrowUp" />上一条
              </button>
              <button className="btn small next-btn" onClick={next} disabled={atEnd && (loadingMore || streamBlocked)} aria-label="下一篇论文">
                {atEnd && loadingMore ? '加载中…' : '下一条'}<Icon name="arrowDown" />
              </button>
            </div>
            <div className="deck-progress" aria-hidden="true"><i style={{ width: `${Math.max(4, ((index + 1) / Math.max(items.length, 1)) * 100)}%` }} /></div>
            <span className="deck-shortcut">J / K 或 ↑ / ↓ 切换 · 空格下一篇</span>
          </div>
        </>
      )}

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
