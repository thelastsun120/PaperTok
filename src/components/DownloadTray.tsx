import { useEffect, useState } from 'react';
import { call } from '../api';
import type { Downloads } from '../types';
import Icon from './Icon';

export default function DownloadTray({ onOpen, hidden = false }: { onOpen: () => void; hidden?: boolean }) {
  const [dl, setDl] = useState<Downloads | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (hidden) return undefined;
    let alive = true;
    const tick = async () => {
      try {
        const d = await call<Downloads>('getDownloads');
        if (alive) setDl(d);
      } catch {
        /* ignore */
      }
    };
    tick();
    const t = window.setInterval(tick, 1200);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [hidden]);

  const items = dl?.items || [];
  const active = items.filter((d) => d.status === 'downloading' || d.status === 'queued');
  if (hidden || !active.length) return null;
  const downloading = active.filter((d) => d.status === 'downloading').length;
  const current = active.find((d) => d.status === 'downloading');

  return (
    <aside className={`dl-tray${collapsed ? ' collapsed' : ''}`} aria-label="下载队列进度">
      <div className="dl-tray-head">
        <button type="button" className="dl-tray-toggle" onClick={() => setCollapsed((v) => !v)} aria-expanded={!collapsed}>
          <Icon name="download" />
          <span>{downloading > 0 ? `下载中 ${downloading}` : '等待下载'}{active.length - downloading > 0 ? ` · 排队 ${active.length - downloading}` : ''}</span>
          <Icon name={collapsed ? 'chevronUp' : 'chevronDown'} className="dl-tray-caret" />
        </button>
        <button type="button" className="dl-tray-open" onClick={onOpen}>查看队列</button>
      </div>
      {!collapsed && (
        <div className="dl-tray-body">
          {current && (
            <>
              <div className="dl-tray-summary-line" title={current.title || current.id}>
                <span>{current.title || current.id}</span>
                <b>{current.progress?.pct ?? 0}%</b>
              </div>
              <div className="dl-progress">
                <div className="dl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={current.progress?.pct ?? 0}>
                  <i style={{ width: `${current.progress?.pct ?? 0}%` }} />
                </div>
              </div>
            </>
          )}
          {active.filter((d) => d !== current).slice(0, 2).map((d) => (
            <div key={d.id} className="dl-tray-item">
              <div className="dl-tray-title">{d.title || d.id}</div>
              <div className="dl-tray-queue">排队等待中</div>
            </div>
          ))}
          {active.length > 3 && <div className="dl-tray-more">还有 {active.length - 3} 个任务在队列中</div>}
        </div>
      )}
    </aside>
  );
}
