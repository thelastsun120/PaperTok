import { useCallback, useEffect, useState } from 'react';
import { call, errMsg, pickDirectory } from '../api';
import type { Downloads, DownloadRec, ToastFn } from '../types';

interface Props {
  toast: ToastFn;
  /** 页签可见时才轮询队列 */
  active?: boolean;
}

const STATUS_TEXT: Record<string, string> = { queued: '排队中', downloading: '下载中', done: '已完成', failed: '失败' };

function fmtBytes(n?: number): string {
  const v = n || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(0)} KB`;
  return `${(v / 1048576).toFixed(1)} MB`;
}

export default function DownloadsPage({ toast, active = true }: Props) {
  const [dl, setDl] = useState<Downloads | null>(null);
  const activeCount = (dl?.counts.queued || 0) + (dl?.counts.downloading || 0);

  const load = useCallback(() => {
    call<Downloads>('getDownloads')
      .then(setDl)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    load();
    const t = window.setInterval(load, activeCount > 0 ? 1000 : 3000);
    return () => window.clearInterval(t);
  }, [active, activeCount, load]);

  function retryDownload(d: DownloadRec) {
    call<{ queued: boolean }>('startDownload', { arxivId: d.id, pdfUrl: d.pdfUrl, title: d.title })
      .then((r) => {
        toast(r.queued ? '已重新加入下载队列' : '任务仍在队列或已完成', r.queued ? 'ok' : 'warn');
        load();
      })
      .catch((e) => toast(`重试失败：${errMsg(e)}`, 'err'));
  }

  function openDir() {
    call<{ ok: boolean; dir: string; error?: string }>('openDownloadsDir')
      .then((r) => toast(r.ok ? `已打开目录：${r.dir}` : `打开失败：${r.error || '未知错误'}`, r.ok ? 'ok' : 'err'))
      .catch((e) => toast(`打开失败：${errMsg(e)}`, 'err'));
  }

  async function changeDir() {
    try {
      const picked = await pickDirectory(dl?.dir || '');
      if (!picked) return;
      const r = await call<{ dir: string }>('setDownloadDir', picked);
      toast(`下载目录已改为：${r.dir}`);
      load();
    } catch (e) {
      toast(`设置下载目录失败：${errMsg(e)}`, 'err');
    }
  }

  async function resetDir() {
    try {
      const r = await call<{ dir: string }>('resetDownloadDir');
      toast(`已恢复默认目录：${r.dir}`);
      load();
    } catch (e) {
      toast(`恢复默认失败：${errMsg(e)}`, 'err');
    }
  }

  const dlCounts = dl?.counts || {};
  const dlItems = dl?.items || [];

  return (
    <main className="page">
      <div className="lib-head">
        <h2>
          下载 <span className="chip">{dlItems.length} 个任务</span>
        </h2>
        <span className="spacer" />
        <button className="btn small" onClick={changeDir}>
          更改目录…
        </button>
        {dl?.custom && (
          <button className="btn small" onClick={resetDir}>
            恢复默认
          </button>
        )}
        <button className="btn small" onClick={openDir}>
          打开下载目录
        </button>
      </div>

      <div className="dl-summary">
        <span className="dl-counts">
          已完成 <b>{dlCounts.done || 0}</b> · 排队 <b>{dlCounts.queued || 0}</b> · 下载中 <b>{dlCounts.downloading || 0}</b> · 失败 <b>{dlCounts.failed || 0}</b>
        </span>
        <span className="dl-dir">
          保存位置：<code>{dl?.dir || '—'}</code>
          {dl ? (dl.custom ? '（自定义）' : '（默认）') : ''}
        </span>
      </div>

      {dlItems.length === 0 && (
        <div className="empty">
          <strong>暂无下载任务</strong>
          在发现 / 检索 / 收藏页点击「下载 PDF」后，任务与进度会显示在这里。
        </div>
      )}

      {dlItems.length > 0 && (
        <section className="dl-list">
          {dlItems.map((d) => (
            <div key={d.id} className="dl-item">
              <div className="dl-main">
                <div className="dl-title">
                  <a href={`https://arxiv.org/abs/${d.id}`} target="_blank" rel="noreferrer">
                    {d.title || d.id}
                  </a>{' '}
                  <span className="id-mono">{d.id}</span>
                </div>
                {d.status === 'downloading' && (
                  <div className="dl-progress">
                    <div className="dl-bar">
                      <i style={{ width: `${d.progress?.pct ?? 0}%` }} />
                    </div>
                    <span>
                      {d.progress?.pct ?? 0}% · {fmtBytes(d.bytes)}
                      {d.progress?.total ? ` / ${fmtBytes(d.progress.total)}` : ''}
                    </span>
                  </div>
                )}
                {d.status === 'done' && <div className="dl-path">{d.path}</div>}
                {d.status === 'queued' && <div className="dl-path">排队中，等待前一个任务完成…</div>}
                {d.status === 'failed' && (
                  <div className="dl-error">
                    失败：{d.error || '未知错误'}{' '}
                    <button className="btn small" onClick={() => retryDownload(d)}>
                      重试
                    </button>
                  </div>
                )}
              </div>
              <span className={`dl-state ${d.status}`}>{STATUS_TEXT[d.status] || d.status}</span>
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
