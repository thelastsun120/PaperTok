import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { call, errMsg, fmtDate, track, authorSearchQuery, keywordSearchQuery } from '../api';
import { AbstractBlock, AuthorList, MathText, PaperMeta } from '../components/PaperDetail';
import type { Favorite, FolderInfo, Paper, ToastFn } from '../types';
import Icon from '../components/Icon';

interface Props {
  toast: ToastFn;
  onLibraryChanged: () => void;
  onSearch?: (query: string) => void;
  onPickVenue?: (venueId: string, venueName: string) => void;
  /** 当前页签是否可见：切换进来时重新读取收藏（收藏页常驻不卸载，需主动刷新） */
  active?: boolean;
}

const ALL = '__all__';

function citeKey(id: string): string {
  return 'arxiv' + id.replace(/[^a-z0-9]/gi, '');
}

function bibtex(f: Favorite): string {
  const p = f.paper;
  const year = (p.published || '').slice(0, 4) || String(new Date().getFullYear());
  return [
    `@article{${citeKey(p.arxiv_id)},`,
    `  title = {${p.title}},`,
    `  author = {${(p.authors || []).join(' and ')}},`,
    `  journal = {arXiv preprint arXiv:${p.arxiv_id}},`,
    `  year = {${year}},`,
    `  url = {${p.abs_url}}`,
    '}',
  ].join('\n');
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(s: string): string {
  return `"${String(s || '').replace(/"/g, '""')}"`;
}

export default function LibraryPage({ toast, onLibraryChanged, onSearch, onPickVenue, active = true }: Props) {
  const [items, setItems] = useState<Favorite[]>([]);
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [editingNotes, setEditingNotes] = useState<Set<string>>(new Set());
  const [activeFolder, setActiveFolder] = useState<string>(ALL);
  const [folderName, setFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderMenu, setFolderMenu] = useState<{ id: string; left: number; top: number } | null>(null);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  const FOLDER_MENU_WIDTH = 168;

  const load = useCallback(async () => {
    try {
      const r = await call<{ items: Favorite[]; folders: FolderInfo[] }>('getLibrary');
      const list = r.items || [];
      const flds = r.folders || [];
      setItems(list);
      setFolders(flds);
      setNotes(Object.fromEntries(list.map((f) => [f.paper.arxiv_id, f.note || ''])));
      setActiveFolder((cur) => (cur === ALL || cur === '' || flds.some((f) => f.id === cur) ? cur : ALL));
    } catch (e) {
      toast(`读取收藏失败：${errMsg(e)}`, 'err');
    }
  }, [toast]);

  // 收藏页常驻挂载：每次切到该页签都重新读取（否则在发现/检索页新收藏后这里仍是旧列表）
  useEffect(() => {
    if (!active) return;
    void load();
  }, [active, load]);

  // 收藏夹管理菜单：点击外部、Esc、滚动或窗口尺寸变化时收起
  useEffect(() => {
    if (!folderMenu) return undefined;
    const close = () => setFolderMenu(null);
    const onPointerDown = (event: PointerEvent) => {
      const el = event.target as HTMLElement | null;
      if (el?.closest?.('.folder-tab-menu, .folder-tab-more')) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [folderMenu]);

  const folderIds = new Set(folders.map((f) => f.id));
  const folderItems = items.filter((f) => {
    const fid = f.folderId && folderIds.has(f.folderId) ? f.folderId : '';
    if (activeFolder === ALL) return true;
    return fid === activeFolder;
  });
  const queryText = libraryQuery.trim().toLowerCase();
  const visible = queryText
    ? folderItems.filter((f) => `${f.paper.title} ${(f.paper.authors || []).join(' ')} ${(f.paper.keywords || []).join(' ')} ${notes[f.paper.arxiv_id] || ''}`.toLowerCase().includes(queryText))
    : folderItems;
  const unfiledCount = items.filter((f) => !f.folderId || !folderIds.has(f.folderId)).length;
  const activeFolderObj = folders.find((f) => f.id === activeFolder) || null;
  const folderCount = (id: string) => items.filter((f) => f.folderId === id).length;

  function setNoteEditing(id: string, on: boolean) {
    setEditingNotes((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  }

  function saveNote(id: string) {
    const text = notes[id] || '';
    call('updateNote', id, text)
      .then(() => {
        setItems((prev) => prev.map((x) => (x.paper.arxiv_id === id ? { ...x, note: text } : x)));
        toast('笔记已保存');
        const fav = items.find((f) => f.paper.arxiv_id === id);
        if (fav && text.trim()) track('note', { paper: fav.paper, note: text });
      })
      .catch((e) => toast(`保存失败：${errMsg(e)}`, 'err'));
  }

  function onNoteBlur(f: Favorite) {
    const id = f.paper.arxiv_id;
    const text = notes[id] || '';
    const dirty = text.trim() !== String(f.note || '').trim();
    if (dirty) saveNote(id);
    if (!text.trim()) setNoteEditing(id, false);
  }

  function deleteNote(id: string) {
    setNotes((n) => ({ ...n, [id]: '' }));
    call('updateNote', id, '')
      .then(() => {
        setItems((prev) => prev.map((x) => (x.paper.arxiv_id === id ? { ...x, note: '' } : x)));
        setNoteEditing(id, false);
        toast('笔记已删除');
      })
      .catch((e) => toast(`删除笔记失败：${errMsg(e)}`, 'err'));
  }

  function remove(id: string, title: string) {
    if (!window.confirm(`移除收藏“${title}”？`)) return;
    call('removeFavorite', id)
      .then(() => {
        toast('已移除');
        void load();
        onLibraryChanged();
      })
      .catch((e) => toast(errMsg(e), 'err'));
  }

  function download(p: Paper) {
    track('download', { paper: p });
    call<{ queued: boolean }>('startDownload', { arxivId: p.arxiv_id, pdfUrl: p.pdf_url, title: p.title })
      .then((r) => toast(r.queued ? '已加入下载队列，可在“下载”页查看进度' : '已在队列或已下载', r.queued ? 'ok' : 'warn'))
      .catch((e) => toast(`下载失败：${errMsg(e)}`, 'err'));
  }

  async function createFolder(e: FormEvent) {
    e.preventDefault();
    const nm = folderName.trim();
    if (!nm) return toast('请输入收藏夹名称', 'warn');
    try {
      const r = await call<{ folder: FolderInfo }>('createFolder', { name: nm });
      setFolderName('');
      setCreatingFolder(false);
      await load();
      toast(`已创建收藏夹：${r.folder.name}`);
    } catch (e) {
      toast(errMsg(e), 'err');
    }
  }

  function startRename(folder: FolderInfo) {
    setFolderMenu(null);
    setRenaming({ id: folder.id, name: folder.name });
  }

  function toggleFolderMenu(folder: FolderInfo, button: HTMLElement) {
    setCreatingFolder(false);
    setFolderMenu((current) => {
      if (current?.id === folder.id) return null;
      const rect = button.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.right - FOLDER_MENU_WIDTH, window.innerWidth - FOLDER_MENU_WIDTH - 8));
      return { id: folder.id, left, top: rect.bottom + 6 };
    });
  }

  async function submitRename(e: FormEvent) {
    e.preventDefault();
    if (!renaming) return;
    const nm = renaming.name.trim();
    if (!nm) return toast('请输入收藏夹名称', 'warn');
    try {
      await call('renameFolder', { id: renaming.id, name: nm });
      setRenaming(null);
      await load();
      toast('收藏夹已重命名');
    } catch (e) {
      toast(errMsg(e), 'err');
    }
  }

  async function deleteFolder(f: FolderInfo) {
    if (!window.confirm(`删除收藏夹“${f.name}”？夹内论文会移回未分类，不会删除收藏。`)) return;
    try {
      const r = await call<{ moved: number }>('removeFolder', f.id);
      // 只有删除当前正在查看的收藏夹时才跳回「全部」，从标签菜单删除其他收藏夹不影响当前范围
      setActiveFolder((cur) => (cur === f.id ? ALL : cur));
      setRenaming((cur) => (cur?.id === f.id ? null : cur));
      setFolderMenu(null);
      await load();
      toast(`已删除收藏夹（${r.moved} 篇移回未分类）`);
      onLibraryChanged();
    } catch (e) {
      toast(errMsg(e), 'err');
    }
  }

  async function moveToFolder(id: string, folderId: string) {
    try {
      await call('setFavoriteFolder', { id, folderId });
      setItems((prev) => prev.map((f) => (f.paper.arxiv_id === id ? { ...f, folderId } : f)));
      const target = folders.find((f) => f.id === folderId);
      toast(folderId ? `已移入收藏夹：${target?.name || ''}` : '已移回未分类');
    } catch (e) {
      toast(errMsg(e), 'err');
    }
  }

  function exportBib() {
    if (!visible.length) return toast('当前列表为空', 'warn');
    downloadFile(`ariadne-${visible.length}.bib`, visible.map(bibtex).join('\n\n') + '\n', 'text/plain;charset=utf-8');
    toast('已导出 BibTeX');
  }

  function exportTxt() {
    if (!visible.length) return toast('当前列表为空', 'warn');
    const text = visible
      .map((f) => {
        const p = f.paper;
        const note = (notes[p.arxiv_id] || '').trim();
        return [`${p.title}`, `${(p.authors || []).join(', ')}`, `arXiv:${p.arxiv_id} · ${fmtDate(p.published)}`, p.abs_url, note ? `笔记：${note}` : '']
          .filter(Boolean)
          .join('\n');
      })
      .join('\n\n---\n\n');
    downloadFile(`ariadne-${visible.length}.txt`, text + '\n', 'text/plain;charset=utf-8');
    toast('已导出纯文本');
  }

  function exportCsv() {
    if (!visible.length) return toast('当前列表为空', 'warn');
    const header = ['arxiv_id', 'title', 'authors', 'published', 'categories', 'url', 'note'];
    const rows = visible.map((f) => {
      const p = f.paper;
      return [p.arxiv_id, p.title, (p.authors || []).join('; '), fmtDate(p.published), (p.categories || []).join('; '), p.abs_url, notes[p.arxiv_id] || ''].map(csvCell).join(',');
    });
    downloadFile(`ariadne-${visible.length}.csv`, '\ufeff' + [header.join(','), ...rows].join('\r\n'), 'text/csv;charset=utf-8');
    toast('已导出 CSV');
  }

  return (
    <main className="page library-page">
      <div className="lib-head page-header">
        <div>
          <div className="page-eyebrow">本地文献库 · SQLite 持久化</div>
          <h1>我的收藏 <span className="chip">{items.length} 篇</span></h1>
        </div>
        <div className="lib-export-group">
          <button className="btn small" onClick={exportBib} disabled={!visible.length} title="导出当前显示的收藏为 BibTeX">BibTeX</button>
          <button className="btn small" onClick={exportTxt} disabled={!visible.length} title="导出当前显示的收藏为纯文本">纯文本</button>
          <button className="btn small" onClick={exportCsv} disabled={!visible.length} title="导出当前显示的收藏为 CSV">CSV</button>
        </div>
      </div>

      {items.length > 0 && (
        <div className="library-filter-bar">
          <div className="library-search">
            <Icon name="search" />
            <input type="search" value={libraryQuery} onChange={(e) => setLibraryQuery(e.target.value)} placeholder="在当前范围内按标题、作者、关键词或笔记筛选…" aria-label="筛选收藏" />
            {libraryQuery && <button type="button" onClick={() => setLibraryQuery('')} aria-label="清空收藏筛选"><Icon name="close" /></button>}
          </div>
          <span className="library-count-tip">{queryText ? `匹配 ${visible.length} / ${folderItems.length} 篇` : `当前显示 ${visible.length} 篇`}</span>
        </div>
      )}

      <div className="folder-bar">
        <div className="folder-tabs">
          <div className="folder-tabs-fixed">
            <button className={`folder-tab${activeFolder === ALL ? ' active' : ''}`} onClick={() => setActiveFolder(ALL)}>
              全部 <em>{items.length}</em>
            </button>
            <button className={`folder-tab${activeFolder === '' ? ' active' : ''}`} onClick={() => setActiveFolder('')}>
              未分类 <em>{unfiledCount}</em>
            </button>
          </div>
          {folders.length > 0 && (
            <div className="folder-tabs-scroll" role="group" aria-label="收藏夹">
              {folders.map((f) => renaming?.id === f.id ? (
                <form className="folder-tab-rename" key={f.id} onSubmit={submitRename}>
                  <input
                    type="text"
                    value={renaming.name}
                    onChange={(e) => setRenaming({ id: f.id, name: e.target.value })}
                    maxLength={30}
                    autoFocus
                    aria-label="收藏夹名称"
                    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setRenaming(null); } }}
                  />
                  <button type="submit" className="folder-rename-btn" aria-label="保存名称" title="保存（Enter）"><Icon name="check" /></button>
                  <button type="button" className="folder-rename-btn" aria-label="取消重命名" title="取消（Esc）" onClick={() => setRenaming(null)}><Icon name="close" /></button>
                </form>
              ) : (
                <span className="folder-tab-wrap" key={f.id}>
                  <button
                    type="button"
                    className={`folder-tab${activeFolder === f.id ? ' active' : ''}`}
                    onClick={() => setActiveFolder(f.id)}
                    onDoubleClick={() => startRename(f)}
                    title="单击筛选；双击重命名；点 ⋯ 可重命名或删除"
                  >
                    {f.name} <em>{folderCount(f.id)}</em>
                  </button>
                  <button
                    type="button"
                    className={`folder-tab-more${folderMenu?.id === f.id ? ' open' : ''}`}
                    aria-label={`管理收藏夹 ${f.name}`}
                    aria-haspopup="menu"
                    aria-expanded={folderMenu?.id === f.id}
                    title="重命名 / 删除收藏夹"
                    onClick={(e) => toggleFolderMenu(f, e.currentTarget)}
                  >
                    ⋯
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="folder-add">
          {creatingFolder ? (
            <form className="folder-add-form" onSubmit={createFolder}>
              <input
                type="text"
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
                placeholder="新收藏夹名称"
                maxLength={30}
                autoFocus
                aria-label="新收藏夹名称"
                onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setFolderName(''); setCreatingFolder(false); } }}
              />
              <button className="btn small primary" type="submit" disabled={!folderName.trim()}>创建</button>
              <button className="btn small ghost" type="button" onClick={() => { setFolderName(''); setCreatingFolder(false); }}>取消</button>
            </form>
          ) : (
            <button type="button" className="btn small ghost folder-add-toggle" onClick={() => { setFolderName(''); setCreatingFolder(true); }}>
              <Icon name="plus" />新建收藏夹
            </button>
          )}
        </div>
      </div>

      {items.length === 0 && (
        <div className="empty">
          <strong>还没有收藏</strong>
          在「发现」或「检索」收藏论文后，可在这里整理收藏夹、写笔记、导出引用。
        </div>
      )}

      {items.length > 0 && folderItems.length > 0 && visible.length === 0 && (
        <div className="empty">
          <strong>没有匹配的收藏</strong>
          <p>当前范围内没有包含「{libraryQuery.trim()}」的标题、作者、关键词或笔记。</p>
          <button className="btn small" type="button" onClick={() => setLibraryQuery('')}>清空筛选</button>
        </div>
      )}
      {items.length > 0 && folderItems.length === 0 && (
        <div className="empty">
          <strong>{activeFolderObj ? `收藏夹「${activeFolderObj.name}」还没有论文` : '未分类里还没有论文'}</strong>
          在论文卡片的收藏菜单或下方收藏夹下拉框中即可移入。
        </div>
      )}

      {visible.map((f) => {
        const p = f.paper;
        const fid = f.folderId && folderIds.has(f.folderId) ? f.folderId : '';
        const showNote = !!String(f.note || '').trim() || editingNotes.has(p.arxiv_id);
        return (
          <article key={p.arxiv_id} className="lib-item">
            <div className="r-title">
              <a href={p.abs_url} target="_blank" rel="noreferrer">
                <MathText text={p.title} />
              </a>
            </div>
            <AuthorList
              authors={p.authors}
              max={4}
              onAuthor={onSearch ? (name) => onSearch(authorSearchQuery(name)) : undefined}
            />
            <PaperMeta
              paper={p}
              compact
              onKeyword={onSearch ? (kw) => onSearch(keywordSearchQuery(kw)) : undefined}
              onVenue={onPickVenue}
            />
            <div className="r-meta">
              {p.published && <span>{fmtDate(p.published)}</span>}
              {p.primary_category && <span className="chip accent">{p.primary_category}</span>}
              <span className="id-mono">{p.arxiv_id}</span>
            </div>
            <AbstractBlock text={p.abstract} onExpand={() => track('expand', { paper: p })} />

            {showNote ? (
              <>
                <textarea
                  className="note"
                  autoFocus={editingNotes.has(p.arxiv_id) && !String(f.note || '').trim()}
                  value={notes[p.arxiv_id] ?? ''}
                  placeholder="写下笔记…（失焦自动保存）"
                  onChange={(e) => setNotes((n) => ({ ...n, [p.arxiv_id]: e.target.value }))}
                  onBlur={() => onNoteBlur(f)}
                />
                <button className="btn small ghost note-del" onClick={() => deleteNote(p.arxiv_id)}>
                  删除笔记
                </button>
              </>
            ) : (
              <button className="btn small ghost note-add" onClick={() => setNoteEditing(p.arxiv_id, true)}>
                ＋ 写笔记
              </button>
            )}

            <div className="r-actions">
              <select
                className="folder-select"
                value={fid}
                title="移动到收藏夹"
                onChange={(e) => moveToFolder(p.arxiv_id, e.target.value)}
              >
                <option value="">未分类</option>
                {folders.map((fl) => (
                  <option key={fl.id} value={fl.id}>
                    {fl.name}
                  </option>
                ))}
              </select>
              <button className="btn small" onClick={() => download(p)}>
                <Icon name="download" />下载 PDF
              </button>
              <a className="btn small" href={p.abs_url} target="_blank" rel="noreferrer">
                <Icon name="external" />打开 arXiv
              </a>
              <button className="btn small danger" onClick={() => remove(p.arxiv_id, p.title)}>
                移除
              </button>
              <span className="note-state">收藏于 {String(f.savedAt || '').slice(0, 10)}</span>
            </div>
          </article>
        );
      })}

      {folderMenu && (() => {
        const target = folders.find((item) => item.id === folderMenu.id);
        if (!target) return null;
        return (
          <div
            className="folder-tab-menu"
            role="menu"
            aria-label={`管理收藏夹 ${target.name}`}
            style={{ left: folderMenu.left, top: folderMenu.top }}
          >
            <div className="folder-tab-menu-title">{target.name}</div>
            <button type="button" role="menuitem" onClick={() => startRename(target)}>
              <Icon name="edit" />重命名
            </button>
            <button type="button" role="menuitem" className="danger" onClick={() => { setFolderMenu(null); void deleteFolder(target); }}>
              <Icon name="trash" />删除收藏夹
            </button>
          </div>
        );
      })()}
    </main>
  );
}
