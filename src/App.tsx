import { useCallback, useEffect, useRef, useState } from 'react';
import { call, errMsg, track, setTitleBarTheme } from './api';
import type { FeedFilter, SearchRequest, Taxonomy, ToastFn, ToastKind } from './types';
import FeedPage from './pages/FeedPage';
import ExplorePage from './pages/ExplorePage';
import SearchPage from './pages/SearchPage';
import LibraryPage from './pages/LibraryPage';
import DownloadsPage from './pages/DownloadsPage';
import ResearchPage from './pages/ResearchPage';
import SettingsPage from './pages/SettingsPage';
import DownloadTray from './components/DownloadTray';
import Icon, { type IconName } from './components/Icon';

type Tab = 'feed' | 'explore' | 'search' | 'library' | 'downloads' | 'research' | 'settings';
type Theme = 'light' | 'dark';

const NAV_ITEMS: { id: Tab; label: string; icon: IconName; separate?: boolean }[] = [
  { id: 'feed', label: '发现', icon: 'home' },
  { id: 'explore', label: '探索', icon: 'compass' },
  { id: 'search', label: '检索', icon: 'search' },
  { id: 'library', label: '收藏', icon: 'star' },
  { id: 'downloads', label: '下载', icon: 'download' },
  { id: 'research', label: '研究助手', icon: 'sparkles' },
  { id: 'settings', label: '设置', icon: 'settings', separate: true },
];

function initialTab(): Tab {
  const h = (window.location.hash || '').replace('#', '');
  return h === 'explore' || h === 'search' || h === 'library' || h === 'downloads' || h === 'research' || h === 'settings' ? h : 'feed';
}

// 主题：URL ?theme= 优先（调试/截图）→ 本地记忆 → 跟随系统
function initialTheme(): Theme {
  try {
    const q = new URLSearchParams(window.location.search).get('theme');
    if (q === 'dark' || q === 'light') return q;
    const saved = window.localStorage.getItem('pt.theme');
    if (saved === 'dark' || saved === 'light') return saved;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    /* ignore */
  }
  return 'light';
}

export default function App() {
  const [tab, setTabState] = useState<Tab>(initialTab);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const setTab = useCallback((t: Tab) => {
    setTabState(t);
    try {
      window.history.replaceState(null, '', `#${t}`);
    } catch {
      /* ignore */
    }
  }, []);
  const [filter, setFilter] = useState<FeedFilter>({ kind: 'mode', mode: 'trending' });
  const [searchRequest, setSearchRequest] = useState<SearchRequest | null>(null);
  const [taxonomy, setTaxonomy] = useState<Taxonomy | null>(null);
  const [favorites, setFavorites] = useState(0);
  const [dlCounts, setDlCounts] = useState<Record<string, number>>({});
  const [toast, setToast] = useState<{ msg: string; kind: ToastKind; id: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const toastSeq = useRef(0);
  const prevActiveRef = useRef(0);

  const showToast = useCallback<ToastFn>((msg, kind = 'ok') => setToast({ msg, kind, id: ++toastSeq.current }), []);

  // 应用主题到 <html data-theme="…"> 并记忆；同时同步窗口按钮覆盖层配色
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    setTitleBarTheme(theme);
    try {
      window.localStorage.setItem('pt.theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  useEffect(() => {
    if (!toast) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer.current);
  }, [toast]);

  const refreshStats = useCallback(async () => {
    try {
      const s = await call<{ favorites: number; downloads: Record<string, number> }>('getStats');
      setFavorites(s.favorites || 0);
      const counts = s.downloads || {};
      setDlCounts(counts);
      const activeNow = (counts.queued || 0) + (counts.downloading || 0);
      if (prevActiveRef.current > 0 && activeNow === 0) {
        showToast('下载任务已结束，可在“下载”页查看保存位置', 'ok');
      }
      prevActiveRef.current = activeNow;
    } catch {
      /* ignore */
    }
  }, [showToast]);

  const loadTaxonomy = useCallback(() => {
    call<Taxonomy>('getTaxonomy')
      .then(setTaxonomy)
      .catch((e) => showToast(`加载目录失败：${errMsg(e)}`, 'err'));
  }, [showToast]);

  useEffect(() => {
    loadTaxonomy();
    refreshStats();
    const t = window.setInterval(refreshStats, 4000);
    return () => window.clearInterval(t);
  }, [refreshStats, showToast, loadTaxonomy]);

  const activeDl = (dlCounts.queued || 0) + (dlCounts.downloading || 0);

  // 点击作者 / 关键词：跳到检索页并自动发起检索
  const openSearch = useCallback(
    (query: string) => {
      setSearchRequest({ query, ts: Date.now() });
      setTab('search');
    },
    [setTab],
  );
  // 点击来源会议/期刊：跳到发现页该来源信息流
  const openVenue = useCallback(
    (venueId: string, venueName: string) => {
      setFilter({ kind: 'venue', id: venueId, name: venueName });
      setTab('feed');
    },
    [setTab],
  );

  return (
    <div className={`app app-tab-${tab}`}>
      <header className="topbar">
        <button type="button" className="brand brand-btn" onClick={() => setTab('feed')} title="返回发现页" aria-label="PaperTok 返回发现页">
          <span className="dot" />
          <span className="brand-word">PaperTok</span>
          <small>本地论文工作台</small>
        </button>
        <nav className="nav" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const count = item.id === 'library' ? favorites : item.id === 'downloads' ? activeDl : 0;
            return (
              <button
                key={item.id}
                type="button"
                className={`${item.id === 'settings' ? 'settings-nav ' : ''}${tab === item.id ? 'active' : ''}`}
                aria-current={tab === item.id ? 'page' : undefined}
                aria-label={count > 0 ? `${item.label}（${count}）` : item.label}
                onClick={() => setTab(item.id)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
                {count > 0 && <b className={`nav-badge${item.id === 'downloads' ? ' active-badge' : ''}`}>{count > 99 ? '99+' : count}</b>}
              </button>
            );
          })}
        </nav>
        <button
          type="button"
          className="theme-btn"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
        >
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          <span className="theme-btn-label">{theme === 'dark' ? '浅色' : '深色'}</span>
        </button>
      </header>

      {/* 四个页签常驻（隐藏而非卸载）：切换界面不会中断在途的加载/检索，切回来结果、搜索词与浏览位置都在 */}
      <div className="tab-pane" style={{ display: tab === 'feed' ? 'contents' : 'none' }}>
        <FeedPage
          filter={filter}
          setFilter={setFilter}
          toast={showToast}
          onLibraryChanged={refreshStats}
          onStatsChanged={refreshStats}
          taxonomy={taxonomy}
          active={tab === 'feed'}
          onSearch={openSearch}
          onPickVenue={openVenue}
        />
      </div>
      <div className="tab-pane" style={{ display: tab === 'explore' ? 'contents' : 'none' }}>
        <ExplorePage
          taxonomy={taxonomy}
          toast={showToast}
          onChanged={loadTaxonomy}
          active={tab === 'explore'}
          onPick={(f) => {
            if (f.kind === 'area') track('area_pick', { areaId: f.id });
            setFilter(f);
            setTab('feed');
          }}
        />
      </div>
      <div className="tab-pane" style={{ display: tab === 'search' ? 'contents' : 'none' }}>
        <SearchPage
          toast={showToast}
          onLibraryChanged={refreshStats}
          request={searchRequest}
          onPickVenue={openVenue}
        />
      </div>
      <div className="tab-pane" style={{ display: tab === 'library' ? 'contents' : 'none' }}>
        <LibraryPage
          toast={showToast}
          onLibraryChanged={refreshStats}
          onSearch={openSearch}
          onPickVenue={openVenue}
          active={tab === 'library'}
        />
      </div>
      <div className="tab-pane" style={{ display: tab === 'downloads' ? 'contents' : 'none' }}>
        <DownloadsPage toast={showToast} active={tab === 'downloads'} />
      </div>
      <div className="tab-pane" style={{ display: tab === 'research' ? 'contents' : 'none' }}>
        <ResearchPage active={tab === 'research'} onSettings={() => setTab('settings')} />
      </div>
      <div className="tab-pane" style={{ display: tab === 'settings' ? 'contents' : 'none' }}>
        <SettingsPage active={tab === 'settings'} theme={theme} onThemeChange={setTheme} />
      </div>

      <DownloadTray hidden={tab === 'downloads'} onOpen={() => setTab('downloads')} />

      <div className={`toast ${toast ? `show ${toast.kind === 'ok' ? '' : toast.kind}` : ''}`}>
        {toast && <span key={toast.id} className="toast-msg" role={toast.kind === 'err' ? 'alert' : 'status'} aria-live={toast.kind === 'err' ? 'assertive' : 'polite'}>{toast.msg}</span>}
      </div>
    </div>
  );
}
