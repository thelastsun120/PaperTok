// 统一调用层：Electron 下走 preload 暴露的 IPC，浏览器预览下走本地 /api/core
import type { CacheMeta, EmbeddingConfigView, EmbeddingStatus, ResearchAttachment, ResearchLibraryPaper, ResearchModel, ResearchModelList, ResearchTask, ResearchTaskSummary, ResearchProject, ResearchSettings, AgentDecision, AgentMemoryItem, AgentMemoryList, AgentMode, AgentRun, AgentThreadDetail, AgentThreadSummary, AgentTraceResult } from './types';

interface Bridge {
  platform?: string;
  invoke: <T>(m: string, a: unknown[]) => Promise<T>;
  pickDirectory?: () => Promise<string | null>;
  setTitleBarTheme?: (theme: 'light' | 'dark') => Promise<unknown>;
  saveResearchApiKey?: (key: string) => Promise<{ keyConfigured: boolean }>;
  saveResearchConfig?: (config: Pick<ResearchSettings, 'baseUrl' | 'model'> & { apiKey?: string }) => Promise<ResearchSettings>;
  pickDataDirectory?: () => Promise<string | null>;
  setDataDirectory?: (dir: string) => Promise<{ dataDir: string; changed: boolean }>;
  saveModelProfile?: (config: { id?: string; name: string; baseUrl: string; model: string; apiKey?: string; activate?: boolean }) => Promise<ResearchModelList>;
  removeModelProfile?: (id: string) => Promise<ResearchModelList>;
  pickResearchFiles?: () => Promise<string[]>;
  exportResearchOutput?: (payload: { filename: string; content: string }) => Promise<{ path: string } | null>;
}

// Electron 环境标记（隐藏系统标题栏后用于拖拽区/窗口按钮避让样式）
if ((window as unknown as { ariadne?: Bridge }).ariadne?.invoke) {
  document.documentElement.dataset.electron = '1';
  document.documentElement.dataset.platform = (window as unknown as { ariadne?: Bridge }).ariadne?.platform || '';
}

// 同步窗口按钮覆盖层配色（非 Electron 预览环境为空操作）
export function setTitleBarTheme(theme: 'light' | 'dark'): void {
  const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
  if (bridge?.setTitleBarTheme) bridge.setTitleBarTheme(theme).catch(() => {});
}

export async function call<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  const w = window as unknown as { ariadne?: Bridge };
  if (w.ariadne?.invoke) return w.ariadne.invoke<T>(method, args);
  const res = await fetch('/api/core', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, args }),
  });
  let data: { result?: T; error?: string } = {};
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) throw new Error(data.error || `请求失败 HTTP ${res.status}`);
  return data.result as T;
}

export const researchApi = {
  desktop: document.documentElement.dataset.electron === '1',
  list: () => call<ResearchTaskSummary[]>('researchList'),
  get: (id: string) => call<ResearchTask>('researchGet', id),
  start: (question: string, source: 'local' | 'arxiv', projectId: string, conversationId?: string, options: { attachments?: ResearchAttachment[]; referencedPaperIds?: string[] } = {}) =>
    call<{ id: string }>('researchStart', { question, source, projectId, conversationId, ...options }),
  resume: (id: string, model: Partial<ResearchModel>, selectedIds: string[]) => call<{ id: string }>('researchResume', { id, model, selectedIds }),
  cancel: (id: string) => call<ResearchTask>('researchCancel', id),
  settings: () => call<ResearchSettings>('researchSettingsGet'),
  saveSettings: (settings: Pick<ResearchSettings, 'baseUrl' | 'model'>) => call<ResearchSettings>('researchSettingsSet', settings),
  saveConfig: (config: Pick<ResearchSettings, 'baseUrl' | 'model'> & { apiKey?: string }) => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    return bridge?.saveResearchConfig
      ? bridge.saveResearchConfig(config)
      : call<ResearchSettings>('researchSettingsSet', config);
  },
  saveKey: (key: string) => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    return bridge?.saveResearchApiKey ? bridge.saveResearchApiKey(key) : fetch('/api/core', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'researchKeySet', args: [key] }),
    }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '保存密钥失败');
      return body.result as { keyConfigured: boolean };
    });
  },
  models: () => call<ResearchModelList>('researchModelList'),
  saveModel: (config: { id?: string; name: string; baseUrl: string; model: string; apiKey?: string; activate?: boolean }) => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    return bridge?.saveModelProfile ? bridge.saveModelProfile(config) : call<ResearchModelList>('researchModelSave', config);
  },
  removeModel: (id: string) => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    return bridge?.removeModelProfile ? bridge.removeModelProfile(id) : call<ResearchModelList>('researchModelRemove', id);
  },
  activateModel: (id: string) => call<ResearchModelList>('researchModelActivate', id),
  projects: () => call<ResearchProject[]>('researchProjects'),
  createProject: (name: string) => call<ResearchProject>('researchProjectCreate', { name }),
  renameProject: (id: string, name: string) => call<ResearchProject>('researchProjectRename', { id, name }),
  deleteProject: (id: string) => call<{ ok: boolean }>('researchProjectDelete', id),
  renameConversation: (id: string, title: string) => call<ResearchTask>('researchConversationRename', { id, title }),
  deleteConversation: (id: string) => call<{ ok: boolean; deleted: number }>('researchConversationDelete', id),
  moveConversation: (id: string, projectId: string) => call<ResearchTask>('researchConversationMove', { id, projectId }),
  pickFiles: async (): Promise<string[]> => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    if (bridge?.pickResearchFiles) return bridge.pickResearchFiles();
    const input = window.prompt('输入要引用的文件绝对路径（每行一个，最多 5 个）：', '');
    if (!input) return [];
    return input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  },
  readFiles: (paths: string[]) => call<{ items: ResearchAttachment[]; errors: string[] }>('researchReadFiles', paths),
  libraryPapers: (query: string) => call<ResearchLibraryPaper[]>('researchLibraryPapers', { query, limit: 40 }),
  embeddingStatus: () => call<EmbeddingStatus>('embeddingsStatus'),
  configureEmbedding: (patch: Partial<EmbeddingConfigView>) => call<EmbeddingConfigView>('embeddingsConfigure', patch),
  downloadEmbeddingModel: () => call<EmbeddingStatus>('embeddingsDownloadModel'),
  exportOutput: async (filename: string, content: string): Promise<{ path: string } | null> => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    if (bridge?.exportResearchOutput) return bridge.exportResearchOutput({ filename, content });
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { path: filename };
  },
  pickDataDirectory: async () => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    return bridge?.pickDataDirectory?.() || null;
  },
  setDataDirectory: async (dir: string) => {
    const bridge = (window as unknown as { ariadne?: Bridge }).ariadne;
    if (!bridge?.setDataDirectory) throw new Error('请在桌面版更改数据目录');
    return bridge.setDataDirectory(dir);
  },
};

// 知识 Agent（LangGraph）接口
export const agentApi = {
  threads: () => call<AgentThreadSummary[]>('agentThreads'),
  thread: (id: string) => call<AgentThreadDetail>('agentThread', id),
  start: (payload: { question: string; threadId?: string; mode?: AgentMode; referencedPaperIds?: string[] }) =>
    call<{ threadId: string; runId: string }>('agentStart', payload),
  resume: (payload: { runId: string; decision: AgentDecision }) =>
    call<{ ok: boolean; runId: string; threadId: string }>('agentResume', payload),
  rewind: (payload: { runId: string }) =>
    call<{ ok: boolean; threadId: string; removedRuns: number; firstSeq: number }>('agentRewind', payload),
  rerun: (payload: { runId: string; question?: string }) =>
    call<{ threadId: string; runId: string }>('agentRerun', payload),
  cancel: (runId: string) => call<{ run: AgentRun }>('agentCancel', runId),
  renameThread: (payload: { id: string; title: string }) => call<{ id: string; title: string; updatedAt: number }>('agentThreadRename', payload),
  deleteThread: (id: string) => call<{ ok: boolean; deletedRuns: number }>('agentThreadDelete', id),
  trace: (runId: string) => call<AgentTraceResult>('agentTrace', runId),
  auditExport: (runId: string) => call<{ filename: string; content: string; verification: AgentTraceResult['verification'] }>('agentAuditExport', runId),
  memories: (args: { namespace?: string; query?: string } = {}) => call<AgentMemoryList>('agentMemories', args),
  saveMemory: (payload: { namespace?: string; content: string; tags?: string[]; importance?: number; key?: string }) =>
    call<{ memory: AgentMemoryItem; action: string; stats: Record<string, number> }>('agentMemorySave', payload),
  deleteMemory: (id: string) => call<{ ok: boolean; deleted: number; stats: Record<string, number> }>('agentMemoryDelete', id),
};

// 行为埋点（推荐系统的反馈信号）：失败静默，不阻塞交互
export function track(type: string, payload: Record<string, unknown> = {}): void {
  call('trackEvent', { type, ...payload }).catch(() => {});
}

// 缓存状态徽标文案（配合缓存方案的 cache 元信息）
function fmtAge(ms?: number): string {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟`;
  return `${(s / 3600).toFixed(1)} 小时`;
}

export function cacheBadgeText(c?: CacheMeta | null): string {
  if (!c) return '';
  if (c.status === 'fresh') return `本地库 · 更新于 ${fmtAge(c.ageMs)}前`;
  if (c.status === 'miss') return '已从 arXiv 更新到最新';
  if (c.status === 'stale') {
    if (c.grace) return `⚡ 本地缓存 · ${fmtAge(c.ageMs)}前`;
    return c.staleReason === 'network-error' ? `⚠ 网络异常 · 显示 ${fmtAge(c.ageMs)}前的本地缓存` : `⏳ ${fmtAge(c.ageMs)}前缓存 · 后台更新中…`;
  }
  return '';
}

// 选择文件夹：Electron 弹系统对话框；预览模式退化为输入绝对路径
export async function pickDirectory(currentDir: string): Promise<string | null> {
  const w = window as unknown as { ariadne?: Bridge };
  if (w.ariadne?.pickDirectory) return w.ariadne.pickDirectory();
  const input = window.prompt('输入 PDF 下载目录的绝对路径（留空取消）：', currentDir || '');
  if (input === null) return null;
  const trimmed = input.trim();
  return trimmed ? trimmed : null;
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function fmtDate(s: string): string {
  return s ? s.slice(0, 10) : '';
}

export function authorsLine(authors: string[] | undefined, max = 5): string {
  const a = authors || [];
  if (!a.length) return '作者未知';
  return a.length > max ? `${a.slice(0, max).join(', ')} 等 ${a.length} 人` : a.join(', ');
}

// 作者名 → arXiv 作者检索式（与 core 的 authorQuery 保持一致：au:"Last, First"）
export function authorSearchQuery(name: string): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `au:"${parts.slice(-1)[0]}, ${parts.slice(0, -1).join(' ')}"`;
  return `au:"${parts.join(' ')}"`;
}

// 关键词 → arXiv 全字段短语检索式
export function keywordSearchQuery(kw: string): string {
  return `all:"${String(kw || '').replace(/"/g, '').trim()}"`;
}
