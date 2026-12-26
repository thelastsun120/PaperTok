import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { errMsg, researchApi } from '../api';
import { ReportMarkdown } from '../components/ReportMarkdown';
import Icon from '../components/Icon';
import type {
  ResearchAttachment, ResearchLibraryPaper, ResearchModelList, ResearchProject, ResearchStatus, ResearchTask, ResearchTaskSummary,
} from '../types';

const STATUS: Record<ResearchStatus, string> = {
  running: '研究中', awaiting_selection: '待选论文', completed: '已完成', failed: '失败', interrupted: '中断', cancelled: '已取消',
};
const STAGES: { key: ResearchTask['phase']; label: string }[] = [
  { key: 'plan', label: '规划' },
  { key: 'search', label: '检索' },
  { key: 'select', label: '筛选' },
  { key: 'fulltext', label: '全文' },
  { key: 'notes', label: '笔记' },
  { key: 'analyze', label: '分析' },
  { key: 'report', label: '报告' },
];

// 非受控初始展开的折叠面板：用户手动展开/收起后，轮询刷新不会重置其开合状态
function Disclosure({ className = '', summary, children, defaultOpen = false }: {
  className?: string; summary: ReactNode; children: ReactNode; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details className={className} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

const MAX_ATTACHMENTS = 5;
const MAX_REFERENCED = 12;

function taskName(task: { title?: string; question: string }): string {
  return task.title?.trim() || task.question;
}

function formatTime(ms: number): string {
  try { return new Date(ms).toLocaleString(); } catch { return ''; }
}

function formatShortDate(ms: number): string {
  try { return new Date(ms).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }); } catch { return ''; }
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function safeFileName(name: string): string {
  return (name || 'research-output').replace(/[\\/:*?"<>|\r\n]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'research-output';
}

function outputMarkdown(turn: ResearchTask): string {
  const lines = [
    `# ${taskName(turn)}`,
    '',
    `> 生成时间：${formatTime(turn.updatedAt)} · 模型：${turn.model?.model || '未知'} · 来源：${turn.source === 'local' ? '本地论文库' : 'arXiv'}`,
    '',
    turn.report.trim(),
    '',
  ];
  if (turn.attachments?.length) {
    lines.push('## 引用文件', '');
    for (const item of turn.attachments) lines.push(`- ${item.name}（${item.kind === 'pdf' ? 'PDF' : '文本'}，${item.chars} 字符${item.truncated ? '，已截断' : ''}）`);
    lines.push('');
  }
  if (turn.globalAnalysis || turn.subtopicAnalyses?.length || (turn.evidence || []).some((item) => item.note)) {
    const pushField = (label: string, value?: string | null) => { if (value && value.trim()) lines.push(`- ${label}：${value.trim()}`); };
    const pushList = (label: string, items?: string[]) => {
      if (!items?.length) return;
      lines.push(`- ${label}：`);
      for (const item of items) lines.push(`  - ${item}`);
    };
    if (turn.globalAnalysis || turn.subtopicAnalyses?.length) {
      lines.push('## 多阶段分析', '');
      if (turn.globalAnalysis) {
        const g = turn.globalAnalysis;
        lines.push('### 全局综合分析', '');
        pushField('整体研究概况', g.overview);
        pushList('研究共识', g.consensus);
        pushList('核心争议', g.controversies);
        pushList('研究空白', g.gaps);
        pushField('时序演化', g.evolution);
        pushField('方法演进', g.methodTrends);
        pushField('子主题差异', g.subtopicDifferences);
        pushField('总结与展望', g.outlook);
        lines.push('');
      }
      for (const subtopic of turn.subtopicAnalyses || []) {
        lines.push(`### 子主题：${subtopic.subtopic}（${subtopic.paperIds.join('、')}）`, '');
        pushField('研究现状', subtopic.status);
        pushList('一致点', subtopic.consensus);
        pushList('争议点', subtopic.controversies);
        pushList('研究空白', subtopic.gaps);
        pushField('时间与方法演化', subtopic.evolution);
        lines.push('');
      }
    }
    const noted = (turn.evidence || []).filter((item) => item.note);
    if (noted.length) {
      lines.push('## 结构化阅读笔记', '');
      for (const item of noted) {
        lines.push(`### [${item.id}] ${item.title}`, '');
        pushField('研究问题', item.note?.main_question);
        pushList('方法', item.note?.methods);
        pushList('数据集', item.note?.datasets);
        pushList('主要贡献', item.note?.contributions);
        pushList('主要结果', item.note?.results);
        pushList('局限', item.note?.limitations);
        pushField('概括', item.note?.summary);
        lines.push('');
      }
    }
  }
  if (turn.evidence?.length) {
    lines.push('## 引用证据', '');
    for (const item of turn.evidence) {
      if (item.passages?.length) {
        lines.push(`- [${item.id}] ${item.title}（${item.paperId}，全文${item.pageCount ? `共 ${item.pageCount} 页` : ''}）`);
        for (const passage of item.passages) lines.push(`  - 片段 ${passage.id}（第 ${passage.page} 页）：${passage.text}`);
      } else {
        lines.push(`- [${item.id}] ${item.title}（${item.paperId}，摘要${item.fulltextError ? `；全文未获取：${item.fulltextError}` : ''}）`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    /* 回退到 execCommand */
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  if (!ok) throw new Error('复制失败，请打开阅读面板手动选择文本');
}

export default function ResearchPage({ active, onSettings }: { active: boolean; onSettings: () => void }) {
  const [question, setQuestion] = useState('');
  const [source, setSource] = useState<'local' | 'arxiv'>('arxiv');
  const [projects, setProjects] = useState<ResearchProject[]>([]);
  const [projectId, setProjectId] = useState('');
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [taskQuery, setTaskQuery] = useState('');
  const [projectNameDraft, setProjectNameDraft] = useState<string | null>(null);
  const [projectRename, setProjectRename] = useState<{ id: string; name: string } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [tasks, setTasks] = useState<ResearchTaskSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [task, setTask] = useState<ResearchTask | null>(null);
  const [models, setModels] = useState<ResearchModelList>({ activeId: '', profiles: [] });
  const [attachments, setAttachments] = useState<ResearchAttachment[]>([]);
  const [referencedPapers, setReferencedPapers] = useState<ResearchLibraryPaper[]>([]);
  const [taskRename, setTaskRename] = useState<{ id: string; title: string } | null>(null);
  const [outputsOpen, setOutputsOpen] = useState(false);
  const [reading, setReading] = useState<ResearchTask | null>(null);
  const [notice, setNotice] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerItems, setPickerItems] = useState<ResearchLibraryPaper[]>([]);
  const [pickerSelected, setPickerSelected] = useState<ResearchLibraryPaper[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [previousTurns, setPreviousTurns] = useState<ResearchTask[]>([]);
  const latestTurn = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const anchoredRef = useRef('');

  // Esc 依次关闭最上层弹层 / 抽屉 / 窄屏侧栏
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (reading) { setReading(null); setNotice(''); }
      else if (pickerOpen) setPickerOpen(false);
      else if (outputsOpen) setOutputsOpen(false);
      else if (sidebarOpen) setSidebarOpen(false);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reading, pickerOpen, outputsOpen, sidebarOpen]);

  // 阅读弹层打开后聚焦正文，立即可用方向键 / PageUp / PageDown 滚动
  useEffect(() => {
    if (!reading) return;
    const timer = window.setTimeout(() => readerRef.current?.focus({ preventScroll: true }), 30);
    return () => window.clearTimeout(timer);
  }, [reading]);

  const loadIndex = useCallback(async () => {
    const [nextTasks, nextProjects, nextModels] = await Promise.all([
      researchApi.list(), researchApi.projects(), researchApi.models(),
    ]);
    setTasks(nextTasks);
    setProjects(nextProjects);
    setModels(nextModels);
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    async function refresh() {
      try { if (!cancelled) await loadIndex(); }
      catch (e) { if (!cancelled) setError(errMsg(e)); }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [active, loadIndex]);

  useEffect(() => {
    setTask(null);
    setReading(null);
    setOutputsOpen(false);
    setPickerOpen(false);
    setAttachments([]);
    setReferencedPapers([]);
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId || !active) return;
    let cancelled = false;
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try { const detail = await researchApi.get(selectedId!); if (!cancelled) setTask(detail); }
      catch (e) { if (!cancelled) setError(errMsg(e)); }
      finally { pending = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [selectedId, active, revision]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!pickerOpen) return;
    let cancelled = false;
    setPickerBusy(true);
    const timer = window.setTimeout(() => {
      researchApi.libraryPapers(pickerQuery)
        .then((items) => { if (!cancelled) setPickerItems(items); })
        .catch((e) => { if (!cancelled) setError(errMsg(e)); })
        .finally(() => { if (!cancelled) setPickerBusy(false); });
    }, 160);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [pickerOpen, pickerQuery]);

  const index = new Map(tasks.map((item) => [item.id, item]));
  const conversations = new Map<string, ResearchTaskSummary>();
  for (const item of tasks) {
    const root = item.conversationId || item.id;
    const current = conversations.get(root);
    if (!current || item.createdAt >= current.createdAt) conversations.set(root, item);
  }
  const selectedSummary = selectedId ? (task?.id === selectedId ? task : index.get(selectedId)) : undefined;
  const selectedRoot = selectedSummary?.conversationId || selectedSummary?.id;
  const previousIds = tasks.filter((item) => item.id !== selectedId && (item.conversationId || item.id) === selectedRoot)
    .sort((a, b) => a.createdAt - b.createdAt || Number(!!a.conversationId) - Number(!!b.conversationId))
    .map((item) => item.id).join(',');
  const displayedTurns = previousIds.split(',').flatMap((id) => previousTurns.filter((turn) => turn.id === id));
  const loadedTurnId = task?.id;
  const displayedCount = displayedTurns.length;
  const activeModel = models.profiles.find((profile) => profile.id === models.activeId) || models.profiles[0];
  const settingsReady = !!activeModel;

  useEffect(() => {
    let cancelled = false;
    if (active && previousIds) {
      void Promise.all(previousIds.split(',').map(researchApi.get)).then((turns) => {
        if (!cancelled) setPreviousTurns(turns);
      }).catch((e) => { if (!cancelled) setError(errMsg(e)); });
    } else if (active && !previousIds) {
      setPreviousTurns([]);
    }
    return () => { cancelled = true; };
  }, [active, previousIds]);

  // 只在首次打开某个任务（或历史轮次异步加载完成、内容整体上移）时，把最新一轮定位到消息区顶部。
  // 切回页签不重置阅读位置；滚动只作用于消息区自身，不牵动整页。
  useEffect(() => {
    if (!active || !loadedTurnId) return;
    const key = `${loadedTurnId}:${displayedCount}`;
    if (anchoredRef.current === key) return;
    const scroller = scrollRef.current;
    const target = latestTurn.current;
    if (!scroller || !target) return;
    anchoredRef.current = key;
    const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top: Math.max(0, top - 8) });
  }, [active, loadedTurnId, displayedCount]);

  async function createProject(event: FormEvent) {
    event.preventDefault();
    if (!projectNameDraft?.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const project = await researchApi.createProject(projectNameDraft);
      setProjectNameDraft(null);
      setProjectId(project.id);
      setProjectFilter(project.id);
      await loadIndex();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function submitProjectRename(event: FormEvent) {
    event.preventDefault();
    if (!projectRename?.name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await researchApi.renameProject(projectRename.id, projectRename.name);
      setProjectRename(null);
      await loadIndex();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function submitTaskRename(event: FormEvent) {
    event.preventDefault();
    if (!taskRename?.title.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await researchApi.renameConversation(taskRename.id, taskRename.title);
      setTaskRename(null);
      await loadIndex();
      setRevision((value) => value + 1);
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function deleteProject(project: ResearchProject) {
    if (!window.confirm(`删除分组“${project.name}”？分组内的任务会移入“未分类”。`)) return;
    setBusy(true);
    setError('');
    try {
      await researchApi.deleteProject(project.id);
      if (projectId === project.id) setProjectId('');
      if (projectFilter === project.id) setProjectFilter(null);
      if (projectRename?.id === project.id) setProjectRename(null);
      await loadIndex();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function deleteTask(item: ResearchTaskSummary) {
    const root = item.conversationId || item.id;
    if (!window.confirm(`删除任务“${taskName(item)}”？该任务的对话轮次、报告与引用记录会一并删除。`)) return;
    setBusy(true);
    setError('');
    try {
      await researchApi.deleteConversation(item.id);
      if (selectedRoot === root) {
        setSelectedId(null);
        setTask(null);
        setPreviousTurns([]);
        setReading(null);
        setOutputsOpen(false);
      }
      if (taskRename && ((index.get(taskRename.id)?.conversationId || taskRename.id) === root)) setTaskRename(null);
      await loadIndex();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      const created = await researchApi.start(question, source, task?.projectId || (!task ? projectId : ''), task?.id, {
        attachments,
        referencedPaperIds: referencedPapers.map((paper) => paper.arxiv_id),
      });
      setQuestion('');
      setAttachments([]);
      setReferencedPapers([]);
      setSelectedId(created.id);
      await loadIndex();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function control(action: 'resume' | 'cancel') {
    if (!task || busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'resume') await researchApi.resume(task.id, {}, []);
      else await researchApi.cancel(task.id);
      setRevision((value) => value + 1);
      await loadIndex();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function moveConversation(nextProjectId: string) {
    if (!task || busy || nextProjectId === (task.projectId || '')) return;
    setBusy(true);
    setError('');
    try {
      const updated = await researchApi.moveConversation(task.id, nextProjectId);
      setTask((current) => current?.id === updated.id ? updated : current);
      if (projectFilter !== null) selectProject(nextProjectId);
      await loadIndex();
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function switchModel(id: string) {
    if (!id || id === models.activeId || busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await researchApi.activateModel(id);
      setModels(next);
      const picked = next.profiles.find((profile) => profile.id === next.activeId);
      if (picked) setNotice(`当前模型已切换为：${picked.name}`);
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function addFiles() {
    if (busy) return;
    setError('');
    try {
      const paths = await researchApi.pickFiles();
      if (!paths.length) return;
      const remaining = MAX_ATTACHMENTS - attachments.length;
      if (remaining <= 0) { setError(`每个任务最多引用 ${MAX_ATTACHMENTS} 个文件`); return; }
      const picked = paths.slice(0, remaining);
      const { items, errors } = await researchApi.readFiles(picked);
      setAttachments((current) => {
        const next = [...current];
        for (const item of items) if (!next.some((existing) => existing.path === item.path)) next.push(item);
        return next.slice(0, MAX_ATTACHMENTS);
      });
      const notes = [...errors];
      if (paths.length > remaining) notes.unshift(`最多引用 ${MAX_ATTACHMENTS} 个文件，仅保留前 ${remaining} 个`);
      if (notes.length) setError(notes.join('；'));
      else if (items.length) setNotice(`已引用 ${items.length} 个文件`);
    } catch (e) { setError(errMsg(e)); }
  }

  function openPicker() {
    setPickerOpen(true);
    setPickerQuery('');
    setPickerSelected([]);
    setError('');
  }

  function togglePickerPaper(paper: ResearchLibraryPaper, checked: boolean) {
    if (checked && !pickerSelected.some((item) => item.arxiv_id === paper.arxiv_id) && pickerSelected.length >= MAX_REFERENCED) {
      setError(`最多引用 ${MAX_REFERENCED} 篇本地论文`);
      return;
    }
    setPickerSelected((items) => checked
      ? (items.some((item) => item.arxiv_id === paper.arxiv_id) ? items : [...items, paper])
      : items.filter((item) => item.arxiv_id !== paper.arxiv_id));
  }

  function confirmPicker() {
    const merged = [...referencedPapers];
    for (const paper of pickerSelected) {
      if (!merged.some((item) => item.arxiv_id === paper.arxiv_id)) merged.push(paper);
    }
    if (merged.length > MAX_REFERENCED) {
      setError(`每个任务最多引用 ${MAX_REFERENCED} 篇本地论文`);
      return;
    }
    setReferencedPapers(merged);
    setPickerOpen(false);
    setPickerSelected([]);
    setPickerQuery('');
  }

  function scrollToEvidence(scroller: HTMLElement | null, id: string, passageId?: string, center = true) {
    if (!scroller) return;
    const detail = document.getElementById(id) as HTMLDetailsElement | null;
    if (!detail) return;
    detail.open = true;
    const target = (passageId ? document.getElementById(`${id}-p${passageId}`) : null) || detail;
    const targetRect = target.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const offset = center ? Math.max(0, (scroller.clientHeight - targetRect.height) / 2) : 12;
    const top = targetRect.top - scrollerRect.top + scroller.scrollTop - offset;
    scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    detail.classList.remove('flash');
    void detail.offsetWidth;
    detail.classList.add('flash');
    window.setTimeout(() => detail.classList.remove('flash'), 1800);
    if (passageId) {
      target.classList.remove('active');
      void target.offsetWidth;
      target.classList.add('active');
      window.setTimeout(() => target.classList.remove('active'), 1800);
    }
  }

  function openEvidence(id: string, passageId?: string) {
    scrollToEvidence(scrollRef.current, id, passageId, true);
  }

  function openEvidenceInReader(id: string, passageId?: string) {
    scrollToEvidence(readerRef.current, id, passageId, false);
  }

  function openReader(turn: ResearchTask) {
    setReading(turn);
    setNotice('');
  }

  async function copyReport(turn: ResearchTask) {
    try {
      await writeClipboard(outputMarkdown(turn));
      setNotice('已复制 Markdown 到剪贴板');
    } catch (e) { setError(errMsg(e)); }
  }

  async function exportReport(turn: ResearchTask) {
    setError('');
    try {
      const result = await researchApi.exportOutput(`${safeFileName(taskName(turn))}.md`, outputMarkdown(turn));
      if (result) setNotice(`已导出：${result.path}`);
    } catch (e) { setError(errMsg(e)); }
  }

  function renderAnalysis(turn: ResearchTask) {
    const global = turn.globalAnalysis;
    const subtopics = turn.subtopicAnalyses || [];
    const noted = (turn.evidence || []).filter((item) => item.note);
    if (!global && !subtopics.length && !noted.length) return null;
    const field = (label: string, value?: string) => value?.trim()
      ? <div className="research-analysis-field" key={label}><span>{label}</span><p>{value}</p></div>
      : null;
    const list = (label: string, items?: string[]) => items?.length
      ? <div className="research-analysis-field" key={label}><span>{label}</span><ul>{items.map((item, idx) => <li key={idx}>{item}</li>)}</ul></div>
      : null;
    return <section className="research-analysis">
      {(global || subtopics.length > 0) && <>
        <h2 className="research-analysis-title">多阶段分析</h2>
        {global && <Disclosure className="research-analysis-panel research-analysis-collapsible" summary={<>全局综合分析<span>概况、共识与研究空白</span></>}>
          {field('整体研究概况', global.overview)}
          {list('研究共识', global.consensus)}
          {list('核心争议', global.controversies)}
          {list('研究空白', global.gaps)}
          {field('时序演化', global.evolution)}
          {field('方法演进', global.methodTrends)}
          {field('子主题差异', global.subtopicDifferences)}
          {field('总结与展望', global.outlook)}
        </Disclosure>}
        {subtopics.map((analysis) => <details key={analysis.id} className="research-analysis-panel research-analysis-collapsible">
          <summary>子主题：{analysis.subtopic}<span>{analysis.paperIds.join('、')}</span></summary>
          {field('研究现状', analysis.status)}
          {list('一致点', analysis.consensus)}
          {list('争议点', analysis.controversies)}
          {list('研究空白', analysis.gaps)}
          {field('时间与方法演化', analysis.evolution)}
        </details>)}
      </>}
      {noted.length > 0 && <>
        <h2 className="research-analysis-title">结构化阅读笔记 <span>{noted.length}</span></h2>
        {noted.map((item) => <details key={item.id} className="research-analysis-panel research-analysis-collapsible">
          <summary>[{item.id}] {item.title}{item.noteStatus === 'failed' ? ' · 自动摘要（笔记解析失败）' : ''}</summary>
          {field('研究问题', item.note?.main_question)}
          {list('方法', item.note?.methods)}
          {list('数据集', item.note?.datasets)}
          {list('主要贡献', item.note?.contributions)}
          {list('主要结果', item.note?.results)}
          {list('局限', item.note?.limitations)}
          {field('概括', item.note?.summary)}
          {item.noteError && <small className="research-note-warning">笔记生成问题：{item.noteError}</small>}
        </details>)}
      </>}
    </section>;
  }

  function renderReport(turn: ResearchTask, reader = false) {
    const prefix = reader ? 'reader' : 'research';
    const jump = (citation: string) => {
      const [evidenceId, passageId] = citation.split('.');
      const id = `${prefix}-${turn.id}-${evidenceId}`;
      if (reader) openEvidenceInReader(id, passageId); else openEvidence(id, passageId);
    };
    const passageCount = turn.evidence.reduce((sum, item) => sum + (item.passages?.length || 0), 0);
    const reportBody = <article className="research-report"><ReportMarkdown text={turn.report} onCitation={jump} /></article>;
    return <>
      {reader ? reportBody : <section className="research-deliverable" aria-label="研究报告">
        <div className="research-deliverable-bar">
          <div className="research-deliverable-summary">
            <strong>研究报告</strong>
            <span>{turn.evidence.length} 条证据 · {passageCount} 个全文片段 · 点击引用编号定位原文</span>
          </div>
          <div className="research-report-actions">
            <button type="button" onClick={() => openReader(turn)} title="在独立阅读器中打开"><Icon name="expand" />阅读</button>
            <button type="button" onClick={() => void copyReport(turn)} title="复制含证据清单的 Markdown"><Icon name="copy" />复制</button>
            <button type="button" onClick={() => void exportReport(turn)} title="导出 .md 文件"><Icon name="download" />导出</button>
          </div>
        </div>
        {reportBody}
      </section>}
      {renderAnalysis(turn)}
      {!!turn.evidence.length && <section className="research-sources research-sources-cited"><h2>引用证据 <span>{turn.evidence.length}</span></h2>{turn.evidence.map((item) => <details key={item.id} id={`${prefix}-${turn.id}-${item.id}`} className="research-evidence">
        <summary>
          <span className="research-evidence-id">{item.id}</span>
          <span className="research-evidence-name">{item.title}</span>
          <span className="research-evidence-kind">{item.passages?.length ? `${item.passages.length} 个片段` : '摘要证据'}</span>
        </summary>
        {item.passages?.length
          ? <>
            {item.passages.map((passage) => <div key={passage.id} id={`${prefix}-${turn.id}-${item.id}-p${passage.id}`} className="research-passage">
              <span>片段 {passage.id} · 第 {passage.page} 页</span><p>{passage.text}</p>
            </div>)}
            {item.text && <details className="research-evidence-abstract"><summary>论文摘要</summary><p>{item.text}</p></details>}
          </>
          : <p>{item.text}</p>}
        <small>{item.paperId}{item.passages?.length && item.pageCount ? ` · PDF 共 ${item.pageCount} 页` : ''}{item.reason ? ` · 筛选理由：${item.reason}` : ''}{item.fulltextError ? ` · 全文未获取：${item.fulltextError}` : ''}</small>
      </details>)}</section>}
    </>;
  }

  function renderTurnRefs(turn: ResearchTask) {
    const files = turn.attachments || [];
    const papers = (turn.papers || []).filter((paper) => paper.referenced);
    if (!files.length && !papers.length) return null;
    return <div className="research-turn-refs">
      {files.map((item) => <span className="research-ref-chip static" key={item.id} title={item.path || item.name}><span className="chip-label">文件 · {item.name}{item.truncated ? '（已截断）' : ''}</span></span>)}
      {papers.map((paper) => <span className="research-ref-chip static" key={paper.arxiv_id} title={paper.title}><span className="chip-label">论文 · {paper.title}</span></span>)}
    </div>;
  }

  const normalizedTaskQuery = taskQuery.trim().toLowerCase();
  const filteredTasks = [...conversations.values()]
    .filter((item) => projectFilter === null || (item.projectId || '') === projectFilter)
    .filter((item) => !normalizedTaskQuery || `${taskName(item)} ${item.question}`.toLowerCase().includes(normalizedTaskQuery))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const canResume = !!task && ['awaiting_selection', 'failed', 'interrupted', 'cancelled'].includes(task.status);
  const canCancel = task?.status === 'running' || task?.status === 'awaiting_selection';
  const canSubmit = !busy && settingsReady && !canCancel && (!selectedId || !!task) && question.trim().length >= 4;
  const projectName = projects.find((project) => project.id === (task ? task.projectId : projectId))?.name || '未分类';
  const outputTurns = [...displayedTurns, ...(task ? [task] : [])].filter((turn) => !!turn.report).sort((a, b) => b.createdAt - a.createdAt);

  const phaseIdx = task ? STAGES.findIndex((stage) => stage.key === task.phase) : 0;
  const activeStage = phaseIdx < 0 ? 0 : phaseIdx;
  const ftProcessed = task ? task.evidence.filter((item) => !!item.fulltextStatus).length : 0;
  const ftTotal = task ? (task.fulltextSummary?.total || task.evidence.length) : 0;
  const noteDone = task ? task.evidence.filter((item) => !!item.noteStatus).length : 0;
  const noteTotal = task ? task.evidence.length : 0;
  const stageSub = (key: ResearchTask['phase']) => {
    if (key === 'fulltext' && ftTotal > 0) return `${Math.min(ftProcessed, ftTotal)}/${ftTotal}`;
    if (key === 'notes' && noteTotal > 0) return `${noteDone}/${noteTotal}`;
    if (key === 'search' && task?.papers.length) return `${task.papers.length} 篇`;
    return '';
  };
  const renderEventList = (events: ResearchTask['events'], live: boolean) => (
    <div className="research-events" aria-live={live ? 'polite' : 'off'}>
      {events.map((event, idx) => (
        <div key={event.sequence} className={live && idx === events.length - 1 ? 'current' : ''}><i /><span>{event.message}</span></div>
      ))}
    </div>
  );
  const renderQueries = (turn: ResearchTask) => !!turn.queries.length && (
    <details className="research-query-details"><summary>检索方案 · {turn.queries.length} 条</summary><ul>{turn.queries.map((query) => <li key={query}>{query}</li>)}</ul></details>
  );

  function newConversation() {
    setSelectedId(null);
    setQuestion('');
    setError('');
    setAttachments([]);
    setReferencedPapers([]);
    setTaskRename(null);
    setReading(null);
    setOutputsOpen(false);
    setSidebarOpen(false);
  }

  function selectProject(id: string | null) {
    setProjectFilter(id);
    setProjectId(id || '');
    setSidebarOpen(false);
  }

  return (
    <main className={`research-workspace${sidebarOpen ? ' sidebar-open' : ''}`}>
      {sidebarOpen && <button type="button" className="research-sidebar-backdrop" aria-label="关闭分组与任务侧栏" onClick={() => setSidebarOpen(false)} />}
      <aside className="research-sidebar" id="research-sidebar" aria-label="分组和任务">
        <button className="research-new" onClick={newConversation}><span className="research-new-icon"><Icon name="plus" /></span><span>新建研究任务</span></button>
        <div className="research-side-label">工作空间</div>
        <div className="research-project-list">
          <div className={`research-project-item${projectFilter === null ? ' active' : ''}`}><button aria-pressed={projectFilter === null} onClick={() => selectProject(null)}><span className="project-glyph"><Icon name="folder" /></span><span className="project-name">全部任务</span><span className="project-count">{conversations.size}</span></button></div>
          <div className={`research-project-item${projectFilter === '' ? ' active' : ''}`}><button aria-pressed={projectFilter === ''} onClick={() => selectProject('')}><span className="project-glyph"><Icon name="folder" /></span><span className="project-name">未分类</span></button></div>
          {projects.map((project) => projectRename?.id === project.id
            ? <form className="research-project-form" key={project.id} onSubmit={(event) => void submitProjectRename(event)}>
              <input autoFocus aria-label="分组名称" placeholder="分组名称" maxLength={80} value={projectRename.name} onChange={(event) => setProjectRename({ id: project.id, name: event.target.value })} />
              <button type="submit" disabled={busy || !projectRename.name.trim()} aria-label="保存分组名称">✓</button>
              <button type="button" onClick={() => setProjectRename(null)} aria-label="取消重命名">×</button>
            </form>
            : <div className={`research-project-item${projectFilter === project.id ? ' active' : ''}`} key={project.id}>
              <button aria-pressed={projectFilter === project.id} onClick={() => selectProject(project.id)}><span className="project-glyph"><Icon name="folder" /></span><span className="project-name">{project.name}</span><span className="project-count">{project.count || 0}</span></button>
              <button className="project-delete project-rename" title="重命名分组" aria-label={`重命名分组 ${project.name}`} onClick={() => setProjectRename({ id: project.id, name: project.name })}><Icon name="edit" /></button>
              <button className="project-delete" title="删除分组" aria-label={`删除分组 ${project.name}`} onClick={() => void deleteProject(project)}><Icon name="close" /></button>
            </div>)}
          {projectNameDraft === null ? <button className="research-project-add" onClick={() => setProjectNameDraft('')}><Icon name="plus" />新建分组</button>
            : <form className="research-project-form" onSubmit={(event) => void createProject(event)}>
              <input autoFocus aria-label="分组名称" placeholder="分组名称" maxLength={80} value={projectNameDraft} onChange={(event) => setProjectNameDraft(event.target.value)} />
              <button type="submit" disabled={busy || !projectNameDraft.trim()} aria-label="创建分组">✓</button>
              <button type="button" onClick={() => setProjectNameDraft(null)} aria-label="取消创建">×</button>
            </form>}
        </div>
        <div className="research-side-label research-history-label">研究任务<span className="research-label-count">{filteredTasks.length}</span></div>
        <div className="research-task-filter">
          <Icon name="search" />
          <input type="search" aria-label="筛选研究任务" placeholder="筛选任务…" value={taskQuery} onChange={(event) => setTaskQuery(event.target.value)} />
          {taskQuery && <button type="button" onClick={() => setTaskQuery('')} aria-label="清空任务筛选"><Icon name="close" /></button>}
        </div>
        <div className="research-chat-list">
          {filteredTasks.map((item) => taskRename?.id === item.id
            ? <form className="research-project-form research-task-rename" key={item.id} onSubmit={(event) => void submitTaskRename(event)}>
              <input autoFocus aria-label="任务名称" placeholder="任务名称" maxLength={120} value={taskRename.title} onChange={(event) => setTaskRename({ id: item.id, title: event.target.value })} />
              <button type="submit" disabled={busy || !taskRename.title.trim()} aria-label="保存任务名称">✓</button>
              <button type="button" onClick={() => setTaskRename(null)} aria-label="取消重命名">×</button>
            </form>
            : <div key={item.id} className={`research-chat-item${selectedRoot === (item.conversationId || item.id) ? ' active' : ''}`}>
              <button className="research-chat-main" aria-current={selectedRoot === (item.conversationId || item.id) ? 'page' : undefined} onClick={() => { setSelectedId(item.id); setSource(item.source); setQuestion(''); setError(''); setSidebarOpen(false); }}>
                <span>{taskName(index.get(item.conversationId || item.id) || item)}</span><small data-status={item.status}><i className="status-dot" aria-hidden="true" />{STATUS[item.status]}<em>{formatShortDate(item.updatedAt)}</em></small>
              </button>
              <div className="research-chat-actions">
                <button title="重命名任务" aria-label={`重命名任务 ${taskName(item)}`} onClick={() => setTaskRename({ id: item.id, title: taskName(index.get(item.conversationId || item.id) || item) })}><Icon name="edit" /></button>
                <button className="danger" title="删除任务" aria-label={`删除任务 ${taskName(item)}`} onClick={() => void deleteTask(item)}><Icon name="close" /></button>
              </div>
            </div>)}
          {!filteredTasks.length && <p className="research-side-empty">{taskQuery ? '没有匹配筛选条件的研究任务。' : '这里会显示此分组的研究任务。'}</p>}
        </div>
        <button className="research-settings-link" onClick={onSettings}>
          <span className="research-settings-icon"><Icon name="settings" /></span>
          <span className="research-settings-copy"><strong>模型与设置</strong><small>{activeModel ? `${activeModel.name} · ${activeModel.model}` : '尚未配置模型服务'}</small></span>
        </button>
      </aside>

      <section className="research-chat-pane">
        <header className="research-chat-header">
          <div className="research-header-context">
            <button type="button" className="research-sidebar-toggle" aria-controls="research-sidebar" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(!sidebarOpen)}><Icon name="panel" /><span>任务</span></button>
            <div className="research-header-title">
              <strong title={task ? taskName(task) : projectName}>{task ? taskName(task) : projectId ? projectName : '研究助手'}</strong>
              <span>{task ? `${projectName} · ${task.model?.model || '未记录模型'}` : '检索、全文取证与可引用报告'}</span>
            </div>
          </div>
          {task && <div className="research-header-actions">
            <select className="research-header-group" aria-label="任务所属分组" title="调整任务所属分组" value={task.projectId || ''} disabled={busy || task.status === 'running'} onChange={(event) => void moveConversation(event.target.value)}>
              <option value="">未分类</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            <button type="button" className="research-output-btn" aria-expanded={outputsOpen} onClick={() => { setOutputsOpen((value) => !value); setReading(null); }}><Icon name="book" /><span className="research-output-label">产出</span>{outputTurns.length > 0 && <b>{outputTurns.length}</b>}</button>
            <span className="research-status" data-status={task.status}><i aria-hidden="true" />{STATUS[task.status]}</span>
          </div>}
        </header>
        <div className="research-chat-scroll" ref={scrollRef}>
          {!task ? <div className="research-welcome">{selectedId ? <p role="status"><span className="spinner" /> 正在加载任务…</p> : <>
            <div className="research-welcome-eyebrow"><span />证据驱动的学术调研</div>
            <h1>想研究什么问题？</h1>
            <p className="research-welcome-sub">从最新文献到 PDF 全文片段，自动完成检索、取证、分析与引用核验</p>
            <div className="research-capability-strip" aria-label="研究工作流">
              <span><b>01</b> 检索规划</span><i /><span><b>02</b> 全文取证</span><i /><span><b>03</b> 引用报告</span>
            </div>
            {!settingsReady && <div className="research-config-card">
              <div><strong>尚未连接模型服务</strong><span>配置兼容 Chat Completions 的模型后即可开始研究</span></div>
              <button type="button" onClick={onSettings}>前往配置 →</button>
            </div>}
            <div className="research-starter-grid">
              {[
                { tag: '前沿速览', text: '梳理近期多模态大模型在视频理解方向的代表性进展与主要分歧' },
                { tag: '方法对比', text: '对比强化学习后训练中 GRPO 及其改进方法的效果与适用场景' },
                { tag: '专题综述', text: '总结检索增强生成在缓解模型幻觉方面的技术路线与评估基准' },
              ].map((item) => <button type="button" className="research-starter-card" key={item.tag} onClick={() => { setQuestion(item.text); setError(''); composerInputRef.current?.focus(); }}>
                <span>{item.tag}<Icon name="plus" /></span><p>{item.text}</p>
              </button>)}
            </div>
          </>}</div>
            : <div className="research-conversation">
              {displayedTurns.map((turn) => <section key={turn.id} className="research-previous-turn">
                <div className="research-user-message">{turn.question}</div>
                {renderTurnRefs(turn)}
                {turn.report ? renderReport(turn) : <p className="research-note">{STATUS[turn.status]}{turn.error && ` · ${turn.error}`}</p>}
              </section>)}
              <div className="research-user-message" ref={latestTurn}>{task.question}</div>
              {renderTurnRefs(task)}
              <div className="research-assistant-message">
                <div className="assistant-heading"><span className="assistant-glyph">P</span><span>PaperTok 研究助手</span><span className="research-source-tag">{task.source === 'local' ? '本地论文库' : 'arXiv'} · {task.model?.model}</span></div>
                {task.status === 'completed' && task.report
                  ? <Disclosure className="research-events-history research-run-history" summary={<><strong>执行过程</strong><span className="research-run-metrics">{task.queries.length} 组检索 · {task.papers.length} 篇候选 · {task.evidence.length} 篇证据</span><small>完成于 {formatTime(task.updatedAt)}</small></>}>
                    {renderEventList(task.events, false)}
                    {renderQueries(task)}
                  </Disclosure>
                  : <>
                    <div className="research-stages" data-status={task.status} aria-label={`当前阶段：${STAGES[activeStage].label}，状态：${STATUS[task.status]}`}>
                      {STAGES.map((stage, idx) => <div key={stage.key} className={`research-stage${idx < activeStage ? ' done' : idx === activeStage ? ' current' : ''}`}>
                        <span className="research-stage-node">{idx < activeStage ? '✓' : idx + 1}</span>
                        <span className="research-stage-label">{stage.label}{idx === activeStage && stageSub(stage.key) && <em>{stageSub(stage.key)}</em>}</span>
                      </div>)}
                    </div>
                    {task.events.length > 6 && task.status !== 'running'
                      ? <Disclosure className="research-events-history" summary={<>过程记录 <span>{task.events.length} 条</span><small>最新：{task.events.at(-1)?.message}</small></>}>
                        {renderEventList(task.events, false)}
                      </Disclosure>
                      : renderEventList(task.events, task.status === 'running')}
                    {renderQueries(task)}
                  </>}
                {task.error && <div className="research-error" role="alert">{task.error}</div>}
                {canResume && <div className="research-actions"><button className="btn primary" disabled={busy} onClick={() => void control('resume')}>
                  {task.status === 'awaiting_selection' ? '自动语义选文并继续' : '从已保存进度继续'}
                </button>{task.status === 'awaiting_selection' && <span>将交由模型自动筛选论文。</span>}</div>}
                {task.report && renderReport(task)}
                {!!task.papers.length && <Disclosure className="research-candidates research-sources" summary={<span className="research-candidates-title">检索到的候选论文 <span>{task.papers.length}</span></span>}>
                  <div className="research-candidates-list">{task.papers.map((paper) => <div className="research-paper" key={paper.arxiv_id}>
                    <a href={paper.abs_url} target="_blank" rel="noreferrer"><b>{paper.title}{paper.referenced && <span className="research-ref-badge">已引用</span>}</b><span>{paper.arxiv_id}　{paper.authors.join(', ')}　{paper.published?.slice(0, 10)}</span></a>
                    <details><summary>摘要</summary><p>{paper.abstract}</p></details>
                  </div>)}</div>
                </Disclosure>}
              </div>
            </div>}
        </div>
        <form className="research-composer" onSubmit={(event) => void start(event)}>
          {(attachments.length > 0 || referencedPapers.length > 0) && <div className="research-composer-chips">
            {attachments.map((item) => <span className="research-ref-chip" key={item.id} title={`${item.path || item.name}${item.truncated ? '（已截断）' : ''}`}>
              <span className="chip-label">文件 · {item.name}{item.truncated ? '（已截断）' : ''}{formatSize(item.size) ? ` · ${formatSize(item.size)}` : ''}</span>
              <button type="button" aria-label={`移除文件 ${item.name}`} onClick={() => setAttachments((items) => items.filter((entry) => entry.id !== item.id))}>×</button>
            </span>)}
            {referencedPapers.map((paper) => <span className="research-ref-chip" key={paper.arxiv_id} title={paper.title}>
              <span className="chip-label">论文 · {paper.title}</span>
              <button type="button" aria-label={`移除论文 ${paper.title}`} onClick={() => setReferencedPapers((items) => items.filter((entry) => entry.arxiv_id !== paper.arxiv_id))}>×</button>
            </span>)}
          </div>}
          <textarea ref={composerInputRef} value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder={selectedId ? '继续追问…' : '描述你想研究的问题…'} rows={2} maxLength={1000} aria-label="研究问题" />
          <div className="research-composer-tools">
            <div>
              <button type="button" className="research-tool-btn" onClick={() => void addFiles()} disabled={busy || attachments.length >= MAX_ATTACHMENTS}><Icon name="file" />引用文件</button>
              <button type="button" className="research-tool-btn" onClick={openPicker} disabled={busy || referencedPapers.length >= MAX_REFERENCED}><Icon name="book" />引用论文</button>
              <span className="composer-separator" />
              <label className="research-select-pill"><span>模型</span><select value={models.activeId} disabled={busy || !models.profiles.length} onChange={(event) => void switchModel(event.target.value)} aria-label="切换模型" title={activeModel ? `${activeModel.name} · ${activeModel.model}` : '尚未配置模型'}>
                {!models.profiles.length && <option value="">未配置</option>}
                {models.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name === profile.model ? profile.name : `${profile.name} · ${profile.model}`}</option>)}
              </select></label>
              <label className="research-select-pill"><span>来源</span><select value={source} aria-label="检索来源" onChange={(e) => setSource(e.target.value as 'local' | 'arxiv')}><option value="arxiv">arXiv 最新</option><option value="local">本地论文库</option></select></label>
              {!selectedId && <label className="research-select-pill"><span>分组</span><select value={projectId} aria-label="任务分组" onChange={(e) => setProjectId(e.target.value)}><option value="">未分类</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>}
            </div>
            <div className="research-composer-send">
              {question.length > 0 && <span className="composer-count" aria-live="off">{question.length}/1000</span>}
              <span className="composer-hint" aria-hidden="true">Enter 发送</span>
              {canCancel ? <button type="button" className="cancel-btn" aria-label="取消研究" title="取消研究" disabled={busy} onClick={() => void control('cancel')}>▪</button>
                : <button type="submit" className="send-btn" aria-label={selectedId ? '发送追问' : '开始研究'} title={settingsReady ? '发送（Enter）' : '先在设置中配置模型'} disabled={!canSubmit}>↑</button>}
            </div>
          </div>
        </form>

        {outputsOpen && <aside className="research-outputs" aria-label="产出结果">
          <header><strong>产出结果</strong><button type="button" onClick={() => setOutputsOpen(false)} aria-label="关闭产出">×</button></header>
          <div className="research-outputs-list">
            {outputTurns.length ? outputTurns.map((turn) => <article key={turn.id} className="research-output-card">
              <strong>{taskName(turn)}</strong>
              <small>{formatTime(turn.updatedAt)} · {turn.model?.model || '未知模型'} · {turn.evidence.length} 条证据</small>
              <p>{turn.report.slice(0, 140)}{turn.report.length > 140 ? '…' : ''}</p>
              <div>
                <button type="button" onClick={() => openReader(turn)}>阅读</button>
                <button type="button" onClick={() => void copyReport(turn)}>复制</button>
                <button type="button" onClick={() => void exportReport(turn)}>导出</button>
              </div>
            </article>) : <p className="research-side-empty">完成研究并生成报告后，产出会显示在这里。</p>}
          </div>
        </aside>}

        {reading && <div className="research-modal-backdrop" role="dialog" aria-modal="true" aria-label="产出阅读" onMouseDown={(event) => { if (event.target === event.currentTarget) { setReading(null); setNotice(''); } }}>
          <section className="research-reader">
            <header>
              <div>
                <strong>{taskName(reading)}</strong>
                <small>{reading.source === 'local' ? '本地论文库' : 'arXiv'} · {reading.model?.model || '未知模型'} · {formatTime(reading.updatedAt)} · {reading.evidence.length} 条证据</small>
              </div>
              <div className="research-reader-actions">
                <button type="button" onClick={() => void copyReport(reading)}>复制 Markdown</button>
                <button type="button" onClick={() => void exportReport(reading)}>导出 .md</button>
                <button type="button" aria-label="关闭阅读" onClick={() => { setReading(null); setNotice(''); }}>×</button>
              </div>
            </header>
            <div className="research-reader-body" ref={readerRef} tabIndex={-1}>{renderReport(reading, true)}</div>
            {notice && <div className="research-reader-notice" role="status">{notice}</div>}
          </section>
        </div>}

        {pickerOpen && <div className="research-modal-backdrop" role="dialog" aria-modal="true" aria-label="引用本地论文" onMouseDown={(event) => { if (event.target === event.currentTarget) setPickerOpen(false); }}>
          <section className="research-picker">
            <header><strong>引用本地论文库论文</strong><button type="button" onClick={() => setPickerOpen(false)} aria-label="关闭论文选择">×</button></header>
            <input aria-label="搜索本地论文" placeholder="搜索标题、作者或 arXiv ID" value={pickerQuery} onChange={(event) => setPickerQuery(event.target.value)} autoFocus />
            <div className="research-picker-list">
              {pickerBusy && !pickerItems.length ? <p className="research-side-empty">搜索中…</p> : pickerItems.length ? pickerItems.map((paper) => <label className="research-picker-item" key={paper.arxiv_id}>
                <input type="checkbox" checked={pickerSelected.some((item) => item.arxiv_id === paper.arxiv_id)} onChange={(event) => togglePickerPaper(paper, event.target.checked)} />
                <span><b>{paper.title}</b><small>{paper.arxiv_id} · {paper.authors.join(', ')} · {String(paper.published || '').slice(0, 10)}</small></span>
              </label>) : <p className="research-side-empty">{pickerQuery ? '没有匹配的本地论文。' : '本地论文库为空，请先在发现页更新论文。'}</p>}
            </div>
            <footer>
              <span>已选 {pickerSelected.length} / {MAX_REFERENCED}</span>
              <button type="button" className="btn" onClick={() => setPickerOpen(false)}>取消</button>
              <button type="button" className="btn primary" disabled={!pickerSelected.length} onClick={confirmPicker}>加入引用</button>
            </footer>
          </section>
        </div>}

        {error && <div className="research-floating-error" role="alert">{error}<button onClick={() => setError('')} aria-label="关闭">×</button></div>}
        {notice && !reading && <div className="research-floating-notice" role="status">{notice}</div>}
      </section>
    </main>
  );
}
