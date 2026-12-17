import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { call, errMsg } from '../api';
import type { FolderInfo, ToastFn } from '../types';

interface Props {
  paperTitle?: string;
  busy?: boolean;
  toast: ToastFn;
  onCancel: () => void;
  /** 确认收藏：folderId 为空串表示未分类；folderName 仅用于提示文案 */
  onConfirm: (folderId: string, folderName: string) => void;
}

/** 收藏时选择收藏夹弹层：列出全部收藏夹（未分类 + 自定义），可当场新建收藏夹 */
export default function FolderPicker({ paperTitle, busy = false, toast, onCancel, onConfirm }: Props) {
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [selected, setSelected] = useState('');
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    call<{ folders: FolderInfo[] }>('getFolders')
      .then((r) => {
        if (alive) setFolders(r.folders || []);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Esc 关闭（弹层打开时发现页快捷键已停用）
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !busy) {
        ev.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const createFolder = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const nm = newName.trim();
      if (!nm || creating) return;
      setCreating(true);
      try {
        const r = await call<{ folder: FolderInfo }>('createFolder', { name: nm });
        setFolders((prev) => [...prev, { ...r.folder, count: 0 }]);
        setSelected(r.folder.id);
        setNewName('');
        toast(`已创建收藏夹：${r.folder.name}`);
      } catch (err) {
        toast(errMsg(err), 'err');
      } finally {
        setCreating(false);
      }
    },
    [creating, newName, toast],
  );

  const selectedFolder = folders.find((f) => f.id === selected) || null;

  return (
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="folder-modal" role="dialog" aria-modal="true" aria-label="选择收藏夹">
        <div className="fm-head">
          <h3>收藏到收藏夹</h3>
          <button className="fm-close" onClick={onCancel} disabled={busy} aria-label="关闭">
            ×
          </button>
        </div>
        {paperTitle && <div className="fm-paper">{paperTitle.slice(0, 110)}</div>}

        <div className="fm-list" role="listbox" aria-label="收藏夹">
          <button
            type="button"
            role="option"
            aria-selected={selected === ''}
            className={`fm-item${selected === '' ? ' active' : ''}`}
            onClick={() => setSelected('')}
          >
            <span className="fm-name">未分类</span>
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              role="option"
              aria-selected={selected === f.id}
              className={`fm-item${selected === f.id ? ' active' : ''}`}
              onClick={() => setSelected(f.id)}
            >
              <span className="fm-name">{f.name}</span>
              {typeof f.count === 'number' && <em className="fm-count">{f.count}</em>}
            </button>
          ))}
          {loading && <div className="fm-loading">加载收藏夹…</div>}
        </div>

        <form className="fm-new" onSubmit={createFolder}>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="新建收藏夹名称"
            maxLength={30}
          />
          <button className="btn small" type="submit" disabled={!newName.trim() || creating}>
            {creating ? '创建中…' : '＋ 新建'}
          </button>
        </form>

        <div className="fm-foot">
          <button className="btn small ghost" type="button" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            className="btn small primary"
            type="button"
            onClick={() => onConfirm(selected, selectedFolder?.name || '')}
            disabled={busy}
          >
            {busy ? '收藏中…' : selectedFolder ? `收藏到「${selectedFolder.name}」` : '收藏（未分类）'}
          </button>
        </div>
      </div>
    </div>
  );
}
