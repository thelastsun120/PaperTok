import { useEffect, useState } from 'react';
import { call } from '../api';
import type { Downloads } from '../types';

export default function DownloadTray({ onOpen }: { onOpen: () => void }) {
  const [dl, setDl] = useState<Downloads | null>(null);

  useEffect(() => {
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
  }, []);

  const items = dl?.items || [];
  const active = items.filter((d) => d.status === 'downloading' || d.status === 'queued');
  if (!active.length) return null;
  const downloading = active.filter((d) => d.status === 'downloading').length;

  return (
    <div className="dl-tray" onClick={onOpen} title="点击查看完整下载队列">
      <div className="dl-tray-head">
        <span style={{ color: 'var(--text)', fontWeight: 600 }}>
          下载中 {downloading} · 排队 {active.length - downloading}
        </span>
        <span>查看队列 →</span>
      </div>
      {active.slice(0, 3).map((d) => (
        <div key={d.id} className="dl-tray-item">
          <div className="dl-tray-title">{d.title || d.id}</div>
          {d.status === 'downloading' ? (
            <div className="dl-progress">
              <div className="dl-bar">
                <i style={{ width: `${d.progress?.pct ?? 0}%` }} />
              </div>
              <span>{d.progress?.pct ?? 0}%</span>
            </div>
          ) : (
            <div className="dl-tray-queue">排队中…</div>
          )}
        </div>
      ))}
      {active.length > 3 && <div className="dl-tray-more">还有 {active.length - 3} 个排队中…</div>}
    </div>
  );
}
