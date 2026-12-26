import { useCallback, useEffect, useState } from 'react';
import { call, errMsg } from '../api';
import type { Downloads, DownloadRec, ToastFn } from '../types';
import Icon from '../components/Icon';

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
  const [statusFilter, setStatusFilter] = useState<string>('');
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

  const dlCounts = dl?.counts || {};
  const dlItems = dl?.items || [];
  const visibleItems = statusFilter ? dlItems.filter((d) => d.status === statusFilter) : dlItems;
  const stats = [
    { key: 'downloading', label: '下载中', value: dlCounts.downloading || 0, tone: 'cobalt' },
    { key: 'queued', label: '排队中', value: dlCounts.queued || 0, tone: 'neutral' },
    { key: 'done', label: '已完成', value: dlCounts.done || 0, tone: 'moss' },
    { key: 'failed', label: '失败', value: dlCounts.failed || 0, tone: 'persimmon' },
  ];

  return (
    <main className="page downloads-page">
      <div className="lib-head page-header">
        <div>
          <div className="page-eyebrow">PDF 离线下载队列</div>
          <h1>下载管理</h1>
          <p>后台顺序下载 PDF 并保存到本地目录，已完成文件可随时离线阅读。</p>
        </div>
        <button className="btn small" onClick={openDir}>
          <Icon name="folderOpen" />打开下载目录
        </button>
      </div>

      <div className="dl-stats" aria-label="下载状态统计">
        {stats.map((s) => (
          <button
            key={s.key}
            type="button"
            className={`dl-stat-card ${s.tone}${statusFilter === s.key ? ' active' : ''}`}
            onClick={() => setStatusFilter((cur) => (cur === s.key ? '' : s.key))}
            aria-pressed={statusFilter === s.key}
            title={statusFilter === s.key ? '点击取消筛选' : `只看${s.label}任务`}
          >
            <span>{s.label}</span>
            <strong>{s.value}</strong>
            <small>{statusFilter === s.key ? '正在筛选 · 点击取消' : '点击查看该状态'}</small>
          </button>
        ))}
      </div>

      <div className="dl-location-bar">
        <span className="dl-location-icon"><Icon name="folder" /></span>
        <div className="dl-location-copy">
          <span>保存位置 {dl ? <em className="chip">{dl.custom ? '自定义' : '默认'}</em> : null}</span>
          <code title={dl?.dir}>{dl?.dir || '—'}</code>
        </div>
      </div>

      {dlItems.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><Icon name="download" /></span>
          <strong>暂无下载任务</strong>
          <p>在「发现」「检索」或「收藏」页点击「下载 PDF」后，任务与实时进度会显示在这里。</p>
        </div>
      )}

      {dlItems.length > 0 && (
        <section className="dl-list">
          <header className="dl-list-head">
            <h2>{statusFilter ? `${STATUS_TEXT[statusFilter]}任务` : '全部任务'} <span>{visibleItems.length}</span></h2>
            {statusFilter && <button type="button" className="btn small ghost" onClick={() => setStatusFilter('')}>显示全部</button>}
          </header>
          {visibleItems.length === 0 && <div className="dl-filter-empty">该状态下暂无任务。<button type="button" onClick={() => setStatusFilter('')}>查看全部</button></div>}
          {visibleItems.map((d) => (
            <div key={d.id} className="dl-item">
              <div className="dl-main">
                <div className="dl-title-row">
                  <div className="dl-title">
                    <a href={`https://arxiv.org/abs/${d.id}`} target="_blank" rel="noreferrer">{d.title || d.id}</a>
                    <span className="id-mono">{d.id}</span>
                  </div>
                  <span className={`dl-state ${d.status}`}><i />{STATUS_TEXT[d.status] || d.status}</span>
                </div>
                {d.status === 'downloading' && (
                  <div className="dl-progress">
                    <div className="dl-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={d.progress?.pct ?? 0}>
                      <i style={{ width: `${d.progress?.pct ?? 0}%` }} />
                    </div>
                    <span>
                      {d.progress?.pct ?? 0}% · {fmtBytes(d.bytes)}
                      {d.progress?.total ? ` / ${fmtBytes(d.progress.total)}` : ''}
                    </span>
                  </div>
                )}
                {d.status === 'done' && <div className="dl-path"><Icon name="check" />{d.path}</div>}
                {d.status === 'queued' && <div className="dl-path">排队中，等待前一个任务完成…</div>}
                {d.status === 'failed' && (
                  <div className="dl-error">
                    <span>失败原因：{d.error || '未知错误'}</span>
                    <button className="btn small" onClick={() => retryDownload(d)}><Icon name="refresh" />重试</button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
