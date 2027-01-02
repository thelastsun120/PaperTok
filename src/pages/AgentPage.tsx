import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { agentApi, errMsg, researchApi } from '../api';
import type {
  AgentMemoryList, AgentMemoryProposal, AgentMode, AgentRun, AgentThreadDetail,
  AgentThreadSummary, AgentTraceResult, ResearchLibraryPaper,
} from '../types';
import { ReportMarkdown } from '../components/ReportMarkdown';
import Icon from '../components/Icon';

const MODE_OPTIONS: { value: AgentMode; label: string }[] = [
  { value: 'auto', label: '自动路由' },
  { value: 'qa', label: '知识问答' },
  { value: 'doc', label: '文档分析' },
  { value: 'research', label: '文献调研' },
];
const ROUTE_LABEL: Record<string, string> = { qa: '知识问答', doc: '文档分析', research: '文献调研' };
const STATUS_LABEL: Record<string, string> = {
  running: '执行中', awaiting_approval: '待确认', completed: '已完成', failed: '失败', cancelled: '已取消',
};
const NODE_LABEL: Record<string, string> = {
  prepare: '加载对话历史与长期记忆', classify: '判断任务类型',
  qa_retrieve: '检索本地论文库', qa_answer: '生成带引用回答',
  doc_analysis: '运行文档分析子图', doc_resolveTargets: '定位目标论文', doc_gatherEvidence: '获取全文与证据片段',
  doc_extract: '嵌套子图：抽取论断与质量评审', extract_claims: '抽取关键论断', review_quality: '审稿式质量评审', doc_synthesize: '撰写文档分析',
  research_gate: '等待调研审批', research_run: '运行文献调研子图', research_plan: '规划英文检索词', research_search: '检索 arXiv 最新论文',
  research_select: '语义筛选相关论文', research_fulltext: '获取全文片段', research_report: '撰写调研综述', research_declined: '取消调研',
  verify_citations: '校验引用编号', memory_propose: '整理长期记忆候选', memory_gate: '等待记忆写入审批', memory_write: '写入长期记忆',
  resuming: '恢复执行', done: '完成', awaiting_memory_approval: '等待记忆写入审批', awaiting_research_approval: '等待调研审批',
};
const KIND_LABEL: Record<string, string> = {
  node: '节点', subgraph: '子图', llm: '模型', tool: '工具', retrieval: '检索', memory: '记忆', guard: '校验', approval: '审批', event: '事件',
};
const NS_LABEL: Record<string, string> = { preference: '偏好', semantic: '语义', episodic: '情景' };
const STARTERS: { title: string; text: string; mode: AgentMode }[] = [
  { title: '知识库问答', text: '总结我本地库中关于 RAG 评测的主要方法，并给出引用', mode: 'qa' },
  { title: '文档分析', text: '这篇论文的方法和局限是什么？', mode: 'doc' },
  { title: '文献调研', text: '调研 2026 年 Agent Memory 的最新进展', mode: 'research' },
  { title: '记住偏好', text: '记住：以后回答请先给结论，再用要点展开', mode: 'auto' },
];

function fmtTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch { return ''; }
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)}s`;
}

function shortId(id: string): string {
  return String(id || '').slice(0, 8);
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

export default function AgentPage({ active }: { active: boolean }) {
  const [threads, setThreads] = useState<AgentThreadSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AgentThreadDetail | null>(null);
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<AgentMode>('auto');
  const [refPapers, setRefPapers] = useState<ResearchLibraryPaper[]>([]);
  const [busy, setBusy] = useState(false);
  const [decidingId, setDecidingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [editingRunId, setEditingRunId] = useState('');
  const [editText, setEditText] = useState('');
  const [rewindBusy, setRewindBusy] = useState(false);

  const [panel, setPanel] = useState<'none' | 'trace' | 'memory'>('none');
  const [trace, setTrace] = useState<AgentTraceResult | null>(null);
  const [traceRunId, setTraceRunId] = useState<string | null>(null);
  const [traceBusy, setTraceBusy] = useState(false);
  const [memData, setMemData] = useState<AgentMemoryList | null>(null);
  const [memQuery, setMemQuery] = useState('');
  const [memError, setMemError] = useState('');
  const [memBusy, setMemBusy] = useState(false);
  const [memForm, setMemForm] = useState({ namespace: 'semantic', content: '', importance: '0.6' });

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerItems, setPickerItems] = useState<ResearchLibraryPaper[]>([]);
  const [pickerSelected, setPickerSelected] = useState<ResearchLibraryPaper[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);

  const selectedRef = useRef<string | null>(null);
  const panelRef = useRef<'none' | 'trace' | 'memory'>('none');
  const traceRunRef = useRef<string | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);
  useEffect(() => { panelRef.current = panel; }, [panel]);
  useEffect(() => { traceRunRef.current = traceRunId; }, [traceRunId]);

  // 页签可见时轮询线程列表与当前对话（运行中进度 / 待确认状态由云端轮询刷新）
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    const tick = async () => {
      try {
        const list = await agentApi.threads();
        if (!alive) return;
        setThreads(list);
        const id = selectedRef.current;
        if (id) {
          const next = await agentApi.thread(id);
          if (alive) setDetail(next);
        }
        const runId = traceRunRef.current;
        if (panelRef.current === 'trace' && runId) {
          const nextTrace = await agentApi.trace(runId);
          if (alive) setTrace(nextTrace);
        }
      } catch { /* 轮询偶发失败忽略 */ }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1200);
    return () => { alive = false; window.clearInterval(timer); };
  }, [active]);

  // 记忆库面板：按查询防抖加载
  useEffect(() => {
    if (panel !== 'memory' || !active) return undefined;
    let alive = true;
    const timer = window.setTimeout(async () => {
      try {
        const data = await agentApi.memories({ query: memQuery });
        if (alive) { setMemData(data); setMemError(''); }
      } catch (e) { if (alive) setMemError(errMsg(e)); }
    }, 180);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [panel, memQuery, active]);

  // 引用论文选择器：搜索防抖
  useEffect(() => {
    if (!pickerOpen) return undefined;
    let alive = true;
    setPickerBusy(true);
    const timer = window.setTimeout(() => {
      researchApi.libraryPapers(pickerQuery)
        .then((items) => { if (alive) setPickerItems(items); })
        .catch(() => { if (alive) setPickerItems([]); })
        .finally(() => { if (alive) setPickerBusy(false); });
    }, 160);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [pickerOpen, pickerQuery]);

  const lastRun = detail?.runs[detail.runs.length - 1];
  useEffect(() => {
    const el = streamRef.current;
    if (!el || !lastRun) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 240;
    if (nearBottom || lastRun.status === 'running' || lastRun.status === 'awaiting_approval') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [detail?.runs.length, lastRun?.status, lastRun?.currentNode]);

  const pendingRun = useMemo(() => detail?.runs.find((run) => run.status === 'running' || run.status === 'awaiting_approval') || null, [detail]);

  async function selectThread(id: string | null) {
    setSelectedId(id);
    selectedRef.current = id;
    setError('');
    setNotice('');
    setSidebarOpen(false);
    if (!id) { setDetail(null); return; }
    try {
      const next = await agentApi.thread(id);
      setDetail(next);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function newConversation() {
    void selectThread(null);
    window.setTimeout(() => textareaRef.current?.focus(), 30);
  }

  async function refreshAll(id = selectedRef.current) {
    try {
      setThreads(await agentApi.threads());
      if (id) setDetail(await agentApi.thread(id));
    } catch { /* ignore */ }
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (text.length < 3) { setError('请输入至少 3 个字符的问题'); return; }
    if (pendingRun) { setError('当前对话有待确认或运行中的任务，请先处理'); return; }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await agentApi.start({
        question: text,
        threadId: selectedId || undefined,
        mode,
        referencedPaperIds: refPapers.map((paper) => paper.arxiv_id),
      });
      setQuestion('');
      setRefPapers([]);
      setSelectedId(res.threadId);
      selectedRef.current = res.threadId;
      setDetail(await agentApi.thread(res.threadId));
      setThreads(await agentApi.threads());
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function decide(run: AgentRun, approved: boolean) {
    setDecidingId(run.id);
    setError('');
    setNotice('');
    try {
      await agentApi.resume({ runId: run.id, decision: { approved, note: notes[run.id] || '' } });
      setNotes((prev) => ({ ...prev, [run.id]: '' }));
      await refreshAll(run.threadId);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setDecidingId('');
    }
  }

  async function cancelRun(run: AgentRun) {
    try {
      await agentApi.cancel(run.id);
      await refreshAll(run.threadId);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function beginEdit(run: AgentRun) {
    setEditingRunId(run.id);
    setEditText(run.question);
    setError('');
    setNotice('');
  }

  function cancelEdit() {
    setEditingRunId('');
    setEditText('');
  }

  // 编辑用户消息：回退到该轮并以新问题重新生成（该轮及之后的回答与追踪会被替换）
  async function saveEdit(run: AgentRun) {
    const text = editText.trim();
    if (text.length < 3) { setError('请输入至少 3 个字符的问题'); return; }
    if (rewindBusy) return;
    setRewindBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await agentApi.rerun({ runId: run.id, question: text });
      setEditingRunId('');
      setEditText('');
      setSelectedId(res.threadId);
      selectedRef.current = res.threadId;
      setDetail(await agentApi.thread(res.threadId));
      setThreads(await agentApi.threads());
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setRewindBusy(false);
    }
  }

  // 对话回退：删除该轮及其后的对话，把问题回填输入框，等待用户修改或直接重新发送
  async function rewindTo(run: AgentRun) {
    if (rewindBusy) return;
    const laterCount = (detail?.runs || []).filter((item) => item.seq >= run.seq).length;
    if (!window.confirm(`回退到这条消息之前？该轮及其后共 ${laterCount} 轮对话、回答与执行追踪会被删除，问题将回填到输入框。`)) return;
    setRewindBusy(true);
    setError('');
    setNotice('');
    try {
      await agentApi.rewind({ runId: run.id });
      setEditingRunId('');
      setEditText('');
      setQuestion(run.question);
      setMode(run.mode as AgentMode);
      setRefPapers([]);
      await refreshAll(run.threadId);
      setNotice('已回退到该消息之前，问题已回填输入框，可修改后重新发送');
      window.setTimeout(() => textareaRef.current?.focus(), 30);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setRewindBusy(false);
    }
  }

  async function submitRename(event: FormEvent) {
    event.preventDefault();
    if (!renaming) return;
    const title = renaming.title.trim();
    if (!title) return;
    try {
      await agentApi.renameThread({ id: renaming.id, title });
      setRenaming(null);
      await refreshAll();
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function removeThread(item: AgentThreadSummary) {
    if (!window.confirm(`删除对话「${item.title}」？其执行记录与追踪会一并删除，长期记忆不受影响。`)) return;
    try {
      await agentApi.deleteThread(item.id);
      if (selectedRef.current === item.id) await selectThread(null);
      await refreshAll(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function openTrace(runId: string) {
    setPanel('trace');
    panelRef.current = 'trace';
    setTraceRunId(runId);
    traceRunRef.current = runId;
    setTraceBusy(true);
    setNotice('');
    try {
      setTrace(await agentApi.trace(runId));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setTraceBusy(false);
    }
  }

  function openMemoryPanel() {
    setPanel('memory');
    panelRef.current = 'memory';
  }

  function closePanel() {
    setPanel('none');
    panelRef.current = 'none';
  }

  async function reloadTrace() {
    if (!traceRunRef.current) return;
    setTraceBusy(true);
    try { setTrace(await agentApi.trace(traceRunRef.current)); }
    catch (e) { setError(errMsg(e)); }
    finally { setTraceBusy(false); }
  }

  async function exportAudit(runId: string) {
    setTraceBusy(true);
    setError('');
    try {
      const result = await agentApi.auditExport(runId);
      downloadFile(result.filename, result.content, 'application/json;charset=utf-8');
      setNotice(`已导出审计报告：${result.filename}（哈希链${result.verification.valid ? '校验通过' : '校验失败'}，共 ${result.verification.count} 个 span）`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setTraceBusy(false);
    }
  }

  async function saveMemory(event: FormEvent) {
    event.preventDefault();
    const content = memForm.content.trim();
    if (!content) { setMemError('请填写记忆内容'); return; }
    setMemBusy(true);
    setMemError('');
    try {
      await agentApi.saveMemory({
        namespace: memForm.namespace,
        content,
        importance: Number(memForm.importance) || 0.6,
      });
      setMemForm((prev) => ({ ...prev, content: '' }));
      setMemData(await agentApi.memories({ query: memQuery }));
    } catch (e) {
      setMemError(errMsg(e));
    } finally {
      setMemBusy(false);
    }
  }

  async function removeMemory(id: string) {
    if (!window.confirm('删除这条长期记忆？删除后 Agent 将不再召回它。')) return;
    setMemBusy(true);
    setMemError('');
    try {
      await agentApi.deleteMemory(id);
      setMemData(await agentApi.memories({ query: memQuery }));
    } catch (e) {
      setMemError(errMsg(e));
    } finally {
      setMemBusy(false);
    }
  }

  function openPicker() {
    setPickerSelected(refPapers);
    setPickerOpen(true);
    setPickerQuery('');
  }

  function togglePickerPaper(paper: ResearchLibraryPaper, checked: boolean) {
    setPickerSelected((prev) => {
      if (checked) return [...prev.filter((item) => item.arxiv_id !== paper.arxiv_id), paper].slice(0, 6);
      return prev.filter((item) => item.arxiv_id !== paper.arxiv_id);
    });
  }

  function confirmPicker() {
    setRefPapers(pickerSelected);
    setPickerOpen(false);
  }

  function jumpToCitation(runId: string, citation: string) {
    const raw = String(citation || '').replace(/^E/, '');
    const [base, passageId] = raw.split('.');
    const targetId = passageId
      ? `agent-passage-${runId}-E${base}-${passageId}`
      : `agent-evidence-${runId}-E${base}`;
    const el = document.getElementById(targetId);
    if (!el) return;
    const details = el.closest('details');
    if (details) details.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 1600);
  }

  function renderApproval(run: AgentRun) {
    const payload = run.interrupt;
    if (!payload) return null;
    const isMemory = payload.type === 'approve_memory';
    const items: AgentMemoryProposal[] = payload.items || [];
    return (
      <section className="agent-approval" aria-label="需要人工确认">
        <div className="agent-approval-head">
          <span className="agent-approval-badge">{isMemory ? '记忆写入审批' : '调研执行审批'}</span>
          <strong>{payload.title || '需要确认'}</strong>
        </div>
        <p className="agent-approval-msg">{payload.message}</p>
        {isMemory && items.length > 0 && (
          <ul className="agent-approval-items">
            {items.map((item, index) => (
              <li key={`${item.namespace}-${item.key}-${index}`}>
                <span className={`agent-ns ns-${item.namespace}`}>{NS_LABEL[item.namespace] || item.namespace}</span>
                <span>{item.content}</span>
                <em>重要度 {Number(item.importance ?? 0.6).toFixed(2)}</em>
              </li>
            ))}
          </ul>
        )}
        {!isMemory && payload.details && (
          <div className="agent-approval-detail">
            <span>任务：</span>
            <p>{String(payload.details.question || run.question || '')}</p>
          </div>
        )}
        <textarea
          className="agent-approval-note"
          rows={2}
          value={notes[run.id] || ''}
          placeholder={isMemory ? '可选：审批备注（写入审计记录）' : '可选：补充检索要求或审批备注（会带入后续调研）'}
          onChange={(event) => setNotes((prev) => ({ ...prev, [run.id]: event.target.value }))}
        />
        <div className="agent-approval-actions">
          <button type="button" className="btn small primary" disabled={decidingId === run.id} onClick={() => void decide(run, true)}>
            <Icon name="check" />{isMemory ? '批准写入记忆' : '批准执行调研'}
          </button>
          <button type="button" className="btn small" disabled={decidingId === run.id} onClick={() => void decide(run, false)}>
            <Icon name="close" />拒绝
          </button>
          <button type="button" className="btn small ghost" disabled={decidingId === run.id} onClick={() => void cancelRun(run)}>
            取消任务
          </button>
          <span className="agent-approval-hint">图状态已由 SQLite Checkpointer 保存，可在任意时刻审批后恢复</span>
        </div>
      </section>
    );
  }

  function renderEvidence(run: AgentRun) {
    if (!run.citations?.length) return null;
    return (
      <details className="agent-evidence-wrap">
        <summary><Icon name="file" />引用证据 <b>{run.citations.length}</b></summary>
        <div className="agent-evidence-list">
          {run.citations.map((item) => (
            <details key={item.id} id={`agent-evidence-${run.id}-${item.id}`} className="agent-evidence">
              <summary>
                <span className="agent-evidence-id">{item.id}</span>
                <span className="agent-evidence-title">{item.title}</span>
                <span className="agent-evidence-kind">{item.passages?.length ? `${item.passages.length} 个片段` : '摘要'}</span>
              </summary>
              <div className="agent-evidence-body">
                {item.reason && <div className="agent-evidence-reason">入选理由：{item.reason}</div>}
                {(item.passages || []).map((passage) => (
                  <div className="agent-passage" key={passage.id} id={`agent-passage-${run.id}-${item.id}-${passage.id}`}>
                    <span className="agent-passage-head">片段 {item.id}.{passage.id} · 第 {passage.page} 页</span>
                    <p>{passage.text}</p>
                  </div>
                ))}
                {item.text && <p className="agent-evidence-abstract">{item.text}</p>}
                <div className="agent-evidence-meta">
                  arXiv:{item.paperId}{item.published ? ` · ${item.published}` : ''}{item.pageCount ? ` · 全文 ${item.pageCount} 页` : ''}
                </div>
              </div>
            </details>
          ))}
        </div>
      </details>
    );
  }

  function renderMemoryChip(run: AgentRun) {
    const info = run.memory;
    if (!info) return null;
    // 审批挂起时由审批卡片展示候选，不提前显示「已拒绝」
    if (run.status === 'awaiting_approval' && !info.written?.length) return null;
    if (info.written?.length) {
      return (
        <div className="agent-memory-note written">
          <Icon name="database" />
          <span>已写入长期记忆：</span>
          {info.written.map((item) => (
            <span key={item.id} className={`agent-ns ns-${item.namespace}`} title={item.content}>{NS_LABEL[item.namespace] || item.namespace} · {item.content.slice(0, 42)}{item.content.length > 42 ? '…' : ''}</span>
          ))}
        </div>
      );
    }
    if ((info.proposals || []).length && !info.approved) {
      return (
        <div className="agent-memory-note rejected">
          <Icon name="database" /><span>未写入长期记忆（已拒绝）：{info.proposals.length} 条候选</span>
        </div>
      );
    }
    return null;
  }

  function renderRun(run: AgentRun) {
    const statusLabel = STATUS_LABEL[run.status] || run.status;
    const citationBadge = (() => {
      const check = run.citationsCheck;
      if (!check) return null;
      if (check.invalid?.length) return <span className="agent-check-badge bad" title={`无效引用：${check.invalid.join('、')}`}>引用校验 {check.valid}/{check.total} · 无效 {check.invalid.join(' ')}</span>;
      if (check.total > 0) return <span className="agent-check-badge ok" title="答案中的 [E#] / [E#.#] 均可对应到证据">引用校验 {check.valid}/{check.total} 通过</span>;
      if (check.hasEvidence) return <span className="agent-check-badge warn">未标注引用</span>;
      return null;
    })();
    return (
      <article key={run.id} className={`agent-run status-${run.status}`} data-status={run.status}>
        <div className="agent-msg user">
          <div className={`agent-msg-bubble${editingRunId === run.id ? ' editing' : ''}`}>
            {editingRunId === run.id ? (
              <form className="agent-msg-edit" onSubmit={(event) => { event.preventDefault(); void saveEdit(run); }}>
                <textarea
                  value={editText}
                  onChange={(event) => setEditText(event.target.value)}
                  rows={3}
                  maxLength={4000}
                  autoFocus
                  aria-label="编辑消息"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') { event.preventDefault(); cancelEdit(); }
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void saveEdit(run); }
                  }}
                />
                <div className="agent-msg-edit-actions">
                  <span className="agent-msg-edit-hint">保存后将删除该轮及其后的对话，并以新问题重新生成</span>
                  <button type="button" className="btn small ghost" onClick={cancelEdit} disabled={rewindBusy}>取消</button>
                  <button type="submit" className="btn small primary" disabled={rewindBusy || editText.trim().length < 3}>{rewindBusy ? '处理中…' : '保存并重新发送'}</button>
                </div>
              </form>
            ) : (
              <>
                <p>{run.question}</p>
                <div className="agent-msg-meta">
                  <span>{MODE_OPTIONS.find((item) => item.value === run.mode)?.label || run.mode}</span>
                  <span>#{run.seq}</span>
                  <span>{fmtTime(run.createdAt)}</span>
                  <span className="agent-msg-actions">
                    <button type="button" className="agent-msg-action" disabled={rewindBusy} onClick={() => beginEdit(run)} title="编辑这条消息并重新生成">编辑</button>
                    <button type="button" className="agent-msg-action" disabled={rewindBusy} onClick={() => void rewindTo(run)} title="回退到这条消息之前">回退</button>
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        <section className="agent-answer-card">
          <header className="agent-run-head">
            {run.route && <span className={`agent-route route-${run.route}`}>{ROUTE_LABEL[run.route] || run.route}</span>}
            <span className={`agent-status status-${run.status}`}><i />{statusLabel}</span>
            {run.model && <span className="agent-run-model" title="模型">{run.model}</span>}
            {(run.tokensIn > 0 || run.tokensOut > 0) && (
              <span className="agent-run-tokens" title="累计 token 用量">↑{run.tokensIn} ↓{run.tokensOut}</span>
            )}
            <span className="agent-run-time">{fmtTime(run.updatedAt)}</span>
            <div className="agent-run-tools">
              {(run.status === 'running' || run.status === 'awaiting_approval') && (
                <button type="button" className="agent-link-btn" onClick={() => void cancelRun(run)}>取消</button>
              )}
              <button type="button" className="agent-link-btn" onClick={() => void openTrace(run.id)}>
                <Icon name="layers" />追踪
              </button>
            </div>
          </header>
          {run.routeReason && <div className="agent-route-reason">路由：{run.routeReason}</div>}

          {run.status === 'running' && (
            <div className="agent-progress" role="status">
              <span className="agent-progress-dot" />
              <span>正在：{NODE_LABEL[run.currentNode] || run.currentNode || '执行中'}</span>
              <button type="button" className="agent-link-btn" onClick={() => void openTrace(run.id)}>实时追踪</button>
            </div>
          )}

          {run.answer && run.status !== 'running' && (
            <div className="agent-answer">
              {run.declined
                ? <p className="agent-declined"><Icon name="info" />{run.answer}</p>
                : <ReportMarkdown text={run.answer} onCitation={(citation) => jumpToCitation(run.id, citation)} />}
              {citationBadge && <div className="agent-check-row">{citationBadge}{run.route === 'research' && <span className="agent-check-hint">引用来自摘要与全文片段，结论请结合原文复核</span>}</div>}
            </div>
          )}

          {run.status === 'awaiting_approval' && run.interrupt && renderApproval(run)}

          {run.status === 'failed' && (
            <div className="agent-run-error" role="alert">
              <strong>运行失败：</strong>{run.error || '未知错误'}
              <p>状态已保存在 SQLite Checkpointer；可检查模型配置或网络后重新提问。</p>
            </div>
          )}
          {run.status === 'cancelled' && !run.answer && (
            <div className="agent-run-cancelled">任务已取消{run.error ? `：${run.error}` : ''}。</div>
          )}

          {run.answer && run.status !== 'running' && renderEvidence(run)}
          {run.status !== 'running' && renderMemoryChip(run)}
        </section>
      </article>
    );
  }

  return (
    <main className={`agent-workspace${sidebarOpen ? ' sidebar-open' : ''}`}>
      {sidebarOpen && <button type="button" className="agent-sidebar-backdrop" aria-label="关闭对话侧栏" onClick={() => setSidebarOpen(false)} />}
      <aside className="agent-sidebar" aria-label="知识 Agent 对话">
        <button type="button" className="agent-new" onClick={newConversation}><Icon name="plus" /><span>新建对话</span></button>
        <div className="agent-side-label">对话记录 <span className="agent-side-count">{threads.length}</span></div>
        <div className="agent-thread-list">
          {threads.map((item) => (
            <div key={item.id} className={`agent-thread${selectedId === item.id ? ' active' : ''}`}>
              {renaming?.id === item.id ? (
                <form className="agent-thread-rename" onSubmit={(event) => void submitRename(event)}>
                  <input
                    value={renaming.title}
                    maxLength={80}
                    autoFocus
                    onChange={(event) => setRenaming({ id: item.id, title: event.target.value })}
                    onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setRenaming(null); } }}
                    aria-label="对话标题"
                  />
                  <button type="submit" className="agent-icon-btn" aria-label="保存标题"><Icon name="check" /></button>
                  <button type="button" className="agent-icon-btn" aria-label="取消重命名" onClick={() => setRenaming(null)}><Icon name="close" /></button>
                </form>
              ) : (
                <>
                  <button type="button" className="agent-thread-main" onClick={() => void selectThread(item.id)} title={item.title}>
                    <span className="agent-thread-title">{item.title}</span>
                    <small data-status={item.lastStatus}>
                      <i />{item.runCount} 轮 · {STATUS_LABEL[item.lastStatus] || '等待提问'}
                    </small>
                  </button>
                  <div className="agent-thread-actions">
                    <button type="button" className="agent-icon-btn" aria-label="重命名对话" title="重命名" onClick={() => setRenaming({ id: item.id, title: item.title })}><Icon name="edit" /></button>
                    <button type="button" className="agent-icon-btn danger" aria-label="删除对话" title="删除对话" onClick={() => void removeThread(item)}><Icon name="trash" /></button>
                  </div>
                </>
              )}
            </div>
          ))}
          {!threads.length && <p className="agent-side-empty">还没有对话。新建对话后，Agent 会自动判断是知识问答、文档分析还是文献调研。</p>}
        </div>
        <div className="agent-side-footer">
          <button type="button" className="agent-side-btn" onClick={openMemoryPanel}>
            <Icon name="database" /><span>长期记忆库</span>
            {memData?.stats?.total ? <b>{memData.stats.total}</b> : null}
          </button>
          <div className="agent-side-stack">
            <span>LangGraph</span><span>SQLite Checkpoint</span><span>HITL</span><span>哈希链审计</span>
          </div>
        </div>
      </aside>

      <section className="agent-chat">
        <header className="agent-header">
          <button type="button" className="agent-sidebar-toggle" onClick={() => setSidebarOpen(true)}><Icon name="panel" />对话</button>
          <div className="agent-header-title">
            <strong>{detail?.thread.title || '知识 Agent'}</strong>
            <span>{detail ? `${detail.runs.length} 轮对话 · ${detail.runs.reduce((sum, run) => sum + (run.tokensIn + run.tokensOut), 0)} tokens` : '开放式文献知识 Agent'}</span>
          </div>
          <div className="agent-header-actions">
            <button type="button" className="agent-header-btn" onClick={openMemoryPanel}><Icon name="database" />记忆库</button>
          </div>
        </header>

        {error && <div className="agent-banner err" role="alert"><span>{error}</span><button type="button" aria-label="关闭错误提示" onClick={() => setError('')}><Icon name="close" /></button></div>}
        {notice && <div className="agent-banner ok" role="status"><span>{notice}</span><button type="button" aria-label="关闭提示" onClick={() => setNotice('')}><Icon name="close" /></button></div>}

        <div className="agent-stream" ref={streamRef}>
          {!detail && (
            <div className="agent-welcome">
              <div className="agent-welcome-badge"><Icon name="layers" /><span>LangGraph · 文献知识 Agent</span></div>
              <h1>想了解哪篇论文，或者研究哪个问题？</h1>
              <p>Agent 会在一条可审计的状态图里自主路由：<b>知识问答</b>只读本地库并给引用；<b>文档分析</b>解析目标论文全文、嵌套子图抽取论断并评审；<b>文献调研</b>先请你审批，再检索 arXiv 最新文献成文。长期记忆经你确认后写入，所有节点与模型/工具调用都记录在哈希链中。</p>
              <div className="agent-starter-grid">
                {STARTERS.map((item) => (
                  <button type="button" key={item.title} className="agent-starter" onClick={() => { setQuestion(item.text); setMode(item.mode); window.setTimeout(() => textareaRef.current?.focus(), 20); }}>
                    <strong>{item.title}</strong>
                    <span>{item.text}</span>
                  </button>
                ))}
              </div>
              <div className="agent-welcome-hint">提示：可在输入框「引用论文」指定要分析的论文；回答中的引用胶囊（如 E1 / E1.2）可点击定位到证据片段。</div>
            </div>
          )}
          {detail?.runs.map(renderRun)}
        </div>

        <form className="agent-composer" onSubmit={(event) => void start(event)}>
          <div className="agent-composer-top">
            <label className="agent-mode-select">
              <span>任务</span>
              <select value={mode} onChange={(event) => setMode(event.target.value as AgentMode)} disabled={busy}>
                {MODE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <span className="agent-composer-hint">
              {pendingRun
                ? (pendingRun.status === 'awaiting_approval' ? '当前对话有待确认的操作，请先批准或拒绝' : '当前对话有任务在运行，请等待或取消')
                : 'Ctrl / ⌘ + Enter 发送 · 自动路由可识别问答、文档分析（先引用论文）与文献调研'}
            </span>
          </div>
          {refPapers.length > 0 && (
            <div className="agent-ref-row">
              <span className="agent-ref-label">引用论文</span>
              {refPapers.map((paper) => (
                <span className="agent-ref-chip" key={paper.arxiv_id} title={paper.title}>
                  <span>{paper.title}</span>
                  <button type="button" aria-label={`移除引用 ${paper.title}`} onClick={() => setRefPapers((prev) => prev.filter((item) => item.arxiv_id !== paper.arxiv_id))}><Icon name="close" /></button>
                </span>
              ))}
            </div>
          )}
          <div className="agent-input-row">
            <button type="button" className="agent-ref-btn" onClick={openPicker} disabled={busy} title="从本地库引用论文">
              <Icon name="file" /><span>引用论文</span>
            </button>
            <textarea
              ref={textareaRef}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  const form = event.currentTarget.form;
                  if (form) form.requestSubmit();
                }
              }}
              placeholder="问本地论文库、指定某篇论文做深入分析，或调研最新进展…"
              rows={2}
              maxLength={2000}
              aria-label="向知识 Agent 提问"
            />
            <button type="submit" className="agent-send-btn" disabled={busy || !!pendingRun || question.trim().length < 3}>
              <Icon name="arrowUp" /><span>{busy ? '发送中…' : '发送'}</span>
            </button>
          </div>
        </form>

        {panel !== 'none' && (
          <aside className="agent-panel" aria-label={panel === 'trace' ? '执行追踪' : '长期记忆库'}>
            <header className="agent-panel-head">
              <div className="agent-panel-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={panel === 'trace'} className={panel === 'trace' ? 'active' : ''} onClick={() => { if (traceRunId) { setPanel('trace'); panelRef.current = 'trace'; } else setNotice('请先在回答下方点「追踪」打开某次运行的执行追踪'); }}>执行追踪</button>
                <button type="button" role="tab" aria-selected={panel === 'memory'} className={panel === 'memory' ? 'active' : ''} onClick={openMemoryPanel}>长期记忆库</button>
              </div>
              <button type="button" className="agent-icon-btn" aria-label="关闭侧栏" onClick={closePanel}><Icon name="close" /></button>
            </header>

            {panel === 'trace' && (
              <div className="agent-panel-body">
                {!trace && <p className="agent-panel-empty">在一条回答下方点击「追踪」，即可查看该轮的执行链路与审计报告。</p>}
                {trace && (
                  <>
                    <div className="agent-trace-summary">
                      <div className="agent-trace-row">
                        <span className={`agent-check-badge ${trace.verification.valid ? 'ok' : 'bad'}`}>
                          <Icon name={trace.verification.valid ? 'check' : 'close'} />
                          {trace.verification.valid ? '哈希链校验通过' : '哈希链校验失败'}
                        </span>
                        <span className="agent-trace-meta">{trace.verification.count} 个 span · {trace.verification.algorithm}</span>
                      </div>
                      <div className="agent-trace-meta">
                        运行 #{trace.run.seq} · {ROUTE_LABEL[trace.run.route] || '未路由'} · {STATUS_LABEL[trace.run.status] || trace.run.status} · tokens ↑{trace.run.tokensIn} ↓{trace.run.tokensOut} · trace {shortId(trace.run.traceId)}
                      </div>
                      <div className="agent-trace-actions">
                        <button type="button" className="btn small" onClick={() => void reloadTrace()} disabled={traceBusy}><Icon name="refresh" />刷新</button>
                        <button type="button" className="btn small primary" onClick={() => void exportAudit(trace.run.id)} disabled={traceBusy}><Icon name="download" />导出审计报告</button>
                      </div>
                    </div>
                    <ol className="agent-span-list">
                      {trace.spans.map((span) => (
                        <li key={span.seq}>
                          <details className={`agent-span kind-${span.kind} status-${span.status}`}>
                            <summary>
                              <span className="agent-span-seq">{span.seq}</span>
                              <span className={`agent-kind kind-${span.kind}`}>{KIND_LABEL[span.kind] || span.kind}</span>
                              <span className="agent-span-name">{span.name}</span>
                              {span.node && span.node !== span.name && <span className="agent-span-node">{NODE_LABEL[span.node] || span.node}</span>}
                              <span className={`agent-span-status st-${span.status}`}>{span.status}</span>
                              <span className="agent-span-duration">{fmtDuration(span.durationMs)}</span>
                              {(span.tokensIn > 0 || span.tokensOut > 0) && <span className="agent-span-tokens">↑{span.tokensIn} ↓{span.tokensOut}</span>}
                            </summary>
                            <div className="agent-span-detail">
                              <div className="agent-span-hash">prev {String(span.prevHash || '').slice(0, 12)}… → hash {String(span.hash || '').slice(0, 12)}…</div>
                              <pre>{JSON.stringify(span.detail, null, 2)}</pre>
                            </div>
                          </details>
                        </li>
                      ))}
                    </ol>
                  </>
                )}
              </div>
            )}

            {panel === 'memory' && (
              <div className="agent-panel-body">
                {memError && <div className="agent-banner err" role="alert"><span>{memError}</span></div>}
                <div className="agent-mem-stats">
                  <span>全部 <b>{memData?.stats?.total || 0}</b></span>
                  <span>偏好 <b>{memData?.stats?.preference || 0}</b></span>
                  <span>语义 <b>{memData?.stats?.semantic || 0}</b></span>
                  <span>情景 <b>{memData?.stats?.episodic || 0}</b></span>
                </div>
                <div className="agent-mem-search">
                  <Icon name="search" />
                  <input type="search" value={memQuery} onChange={(event) => setMemQuery(event.target.value)} placeholder="检索记忆内容、标签或命名空间…" aria-label="检索长期记忆" />
                </div>
                <form className="agent-mem-form" onSubmit={(event) => void saveMemory(event)}>
                  <div className="agent-mem-form-row">
                    <select value={memForm.namespace} onChange={(event) => setMemForm((prev) => ({ ...prev, namespace: event.target.value }))} aria-label="记忆类型">
                      {Object.entries(NS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}（{value}）</option>)}
                    </select>
                    <label className="agent-mem-importance">重要度
                      <input type="number" min="0" max="1" step="0.1" value={memForm.importance} onChange={(event) => setMemForm((prev) => ({ ...prev, importance: event.target.value }))} aria-label="重要度" />
                    </label>
                  </div>
                  <textarea rows={2} value={memForm.content} maxLength={400} onChange={(event) => setMemForm((prev) => ({ ...prev, content: event.target.value }))} placeholder="手动添加一条长期记忆（例如：回答请先给结论）" aria-label="记忆内容" />
                  <button type="submit" className="btn small primary" disabled={memBusy || !memForm.content.trim()}><Icon name="plus" />保存记忆</button>
                </form>
                <div className="agent-mem-list">
                  {(memData?.items || []).map((item) => (
                    <article key={item.id} className="agent-mem-card">
                      <header>
                        <span className={`agent-ns ns-${item.namespace}`}>{NS_LABEL[item.namespace] || item.namespace}</span>
                        <span className="agent-mem-source">{item.source === 'agent' ? `Agent 写入${item.sourceRunId ? ` · ${shortId(item.sourceRunId)}` : ''}` : item.source === 'manual' ? '手动添加' : '系统'}</span>
                        <span className="agent-mem-importance-val">重要度 {Number(item.importance).toFixed(2)}</span>
                        <button type="button" className="agent-icon-btn danger" aria-label="删除记忆" title="删除记忆" onClick={() => void removeMemory(item.id)}><Icon name="trash" /></button>
                      </header>
                      <p>{item.content}</p>
                      <footer>
                        <span>{new Date(item.updatedAt).toLocaleString('zh-CN', { hour12: false })}</span>
                        {item.tags?.length ? <span>标签：{item.tags.join('、')}</span> : null}
                        <span>召回 {item.accessCount || 0} 次</span>
                      </footer>
                    </article>
                  ))}
                  {memData && !memData.items.length && (
                    <p className="agent-panel-empty">{memQuery ? '没有匹配的记忆。' : '还没有长期记忆。批准 Agent 的记忆写入提议，或在上方手动添加。'}</p>
                  )}
                </div>
              </div>
            )}
          </aside>
        )}

        {pickerOpen && (
          <div className="agent-picker-mask" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) setPickerOpen(false); }}>
            <div className="agent-picker" role="dialog" aria-modal="true" aria-label="引用本地论文">
              <header>
                <strong>引用本地论文 <span>已选 {pickerSelected.length}/6</span></strong>
                <button type="button" className="agent-icon-btn" aria-label="关闭" onClick={() => setPickerOpen(false)}><Icon name="close" /></button>
              </header>
              <div className="agent-picker-search">
                <Icon name="search" />
                <input autoFocus value={pickerQuery} onChange={(event) => setPickerQuery(event.target.value)} placeholder="按标题、作者或 arXiv ID 搜索本地论文…" aria-label="搜索本地论文" />
              </div>
              <div className="agent-picker-list">
                {pickerBusy && <p className="agent-panel-empty">搜索中…</p>}
                {!pickerBusy && pickerItems.map((paper) => {
                  const checked = pickerSelected.some((item) => item.arxiv_id === paper.arxiv_id);
                  return (
                    <label key={paper.arxiv_id} className={`agent-picker-item${checked ? ' checked' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={(event) => togglePickerPaper(paper, event.target.checked)} />
                      <span>
                        <strong>{paper.title}</strong>
                        <small>arXiv:{paper.arxiv_id}{paper.published ? ` · ${paper.published}` : ''}{paper.authors?.length ? ` · ${paper.authors.slice(0, 3).join(', ')}` : ''}</small>
                      </span>
                    </label>
                  );
                })}
                {!pickerBusy && !pickerItems.length && <p className="agent-panel-empty">本地库中没有匹配的论文。</p>}
              </div>
              <footer>
                <button type="button" className="btn small ghost" onClick={() => setPickerSelected([])} disabled={!pickerSelected.length}>清空</button>
                <button type="button" className="btn small primary" onClick={confirmPicker}>引用 {pickerSelected.length} 篇</button>
              </footer>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
