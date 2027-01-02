import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { call, errMsg, pickDirectory, researchApi } from '../api';
import type { Downloads, EmbeddingConfigView, EmbeddingStatus, ResearchModelList, ResearchModelProfile, ResearchSettings } from '../types';
import Icon, { type IconName } from '../components/Icon';

const SECTION_ITEMS: { id: Section; label: string; icon: IconName }[] = [
  { id: 'general', label: '常规', icon: 'info' },
  { id: 'appearance', label: '外观', icon: 'palette' },
  { id: 'model', label: '模型服务', icon: 'cpu' },
  { id: 'storage', label: '数据存储', icon: 'database' },
];

type Section = 'general' | 'appearance' | 'model' | 'storage';

export default function SettingsPage({ active, theme, onThemeChange }: {
  active: boolean;
  theme: 'light' | 'dark';
  onThemeChange: (theme: 'light' | 'dark') => void;
}) {
  const [section, setSection] = useState<Section>('model');
  const [settings, setSettings] = useState<ResearchSettings | null>(null);
  const [downloads, setDownloads] = useState<Downloads | null>(null);
  const [models, setModels] = useState<ResearchModelList>({ activeId: '', profiles: [] });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [profileName, setProfileName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [embedding, setEmbedding] = useState<EmbeddingStatus | null>(null);
  const [embeddingBusy, setEmbeddingBusy] = useState(false);
  const formCardRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    const [next, paths, nextModels] = await Promise.all([researchApi.settings(), call<Downloads>('getDownloads'), researchApi.models()]);
    setSettings(next);
    setDownloads(paths);
    setModels(nextModels);
  }, []);

  useEffect(() => {
    if (active) void load().catch((e) => setError(errMsg(e)));
  }, [active, load]);

  // 语义检索状态轮询：仅模型服务页可见时进行（下载/建索引进度实时刷新）
  useEffect(() => {
    if (!active || section !== 'model') return undefined;
    let alive = true;
    const tick = async () => {
      try {
        const next = await researchApi.embeddingStatus();
        if (!alive) return;
        setEmbedding(next);
      } catch { /* 轮询失败忽略 */ }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 1200);
    return () => { alive = false; window.clearInterval(timer); };
  }, [active, section]);

  function resetForm() {
    setEditingId(null);
    setProfileName('');
    setBaseUrl('');
    setModel('');
    setApiKey('');
  }

  function startEdit(profile: ResearchModelProfile) {
    setEditingId(profile.id);
    setProfileName(profile.name);
    setBaseUrl(profile.baseUrl);
    setModel(profile.model);
    setApiKey('');
    setError('');
    setMessage('');
    window.setTimeout(() => formCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    const wasEditing = !!editingId;
    try {
      const next = await researchApi.saveModel({
        id: editingId || undefined,
        name: profileName.trim() || model.trim(),
        baseUrl,
        model,
        apiKey,
        activate: editingId ? undefined : true,
      });
      setModels(next);
      setSettings(await researchApi.settings());
      resetForm();
      setMessage(wasEditing ? '模型配置已保存' : '模型配置已添加并设为当前');
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function activateProfile(id: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const next = await researchApi.activateModel(id);
      setModels(next);
      setSettings(await researchApi.settings());
      const picked = next.profiles.find((profile) => profile.id === next.activeId);
      setMessage(`当前模型已切换为：${picked?.name || ''}`);
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function removeProfile(profile: ResearchModelProfile) {
    if (!window.confirm(`删除模型配置“${profile.name}”？其保存的 API Key 也会一并删除。`)) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const next = await researchApi.removeModel(profile.id);
      setModels(next);
      setSettings(await researchApi.settings());
      if (editingId === profile.id) resetForm();
      setMessage('模型配置已删除');
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function clearActiveKey() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await researchApi.saveKey('');
      setApiKey('');
      setModels(await researchApi.models());
      setSettings(await researchApi.settings());
      setMessage('当前模型的 API Key 已清除');
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function applyEmbeddingConfig(patch: Partial<EmbeddingConfigView>) {
    const previous = embedding?.config;
    setEmbeddingBusy(true);
    setError('');
    setMessage('');
    try {
      const saved = await researchApi.configureEmbedding(patch);
      let status = await researchApi.embeddingStatus();
      let note = '语义检索设置已保存';
      if (saved.mode === 'local') {
        const modelSwitched = previous?.model && previous.model !== saved.model;
        if (!status.modelCached) {
          setEmbedding(status);
          status = await researchApi.downloadEmbeddingModel();
          note = modelSwitched ? '已切换嵌入模型，模型就绪后会在后台自动重建索引' : '模型已就绪，正在后台建立向量索引';
        } else if (modelSwitched) {
          note = '已切换嵌入模型，正在后台自动重建向量索引';
        } else {
          note = '本地语义检索已开启，后台会补齐未建索引的论文';
        }
      } else {
        note = '语义检索已关闭，仅使用 BM25 关键词检索';
      }
      setEmbedding(status);
      setMessage(note);
    } catch (e) { setError(errMsg(e)); }
    finally { setEmbeddingBusy(false); }
  }

  async function downloadEmbeddingModel() {
    setEmbeddingBusy(true);
    setError('');
    setMessage('');
    try {
      setEmbedding(await researchApi.downloadEmbeddingModel());
      setMessage('模型已就绪，正在后台建立向量索引');
    } catch (e) { setError(errMsg(e)); }
    finally { setEmbeddingBusy(false); }
  }

  async function changeDirectory() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const selected = await researchApi.pickDataDirectory();
      if (!selected || selected === settings?.dataDir) return;
      if (!window.confirm(`Ariadne 会复制数据并切换到所选位置，原目录会保留。\n\n${selected}\n\n目标目录必须为空。`)) return;
      const next = await researchApi.setDataDirectory(selected);
      setSettings((current) => current ? { ...current, dataDir: next.dataDir } : current);
      setDownloads(await call<Downloads>('getDownloads'));
      setMessage(next.changed ? '数据目录已迁移并切换' : '当前已使用此数据目录');
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  async function changeDownloadDirectory(reset = false) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (reset) await call('resetDownloadDir');
      else {
        const directory = await pickDirectory(downloads?.dir || '');
        if (!directory) return;
        await call('setDownloadDir', directory);
      }
      setDownloads(await call<Downloads>('getDownloads'));
      setMessage('PDF 下载位置已更新');
    } catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  const editingProfile = models.profiles.find((profile) => profile.id === editingId);
  const activeProfile = models.profiles.find((profile) => profile.id === models.activeId) || models.profiles[0];

  return (
    <main className="settings-page">
      <header className="settings-page-heading">
        <div className="page-eyebrow">偏好与配置</div>
        <h1>设置</h1>
        <p>管理界面主题、研究模型服务与本地数据位置。配置与密钥仅保存在当前设备。</p>
      </header>
      <div className="settings-layout">
        <aside className="settings-menu" aria-label="设置分类">
          {SECTION_ITEMS.map((item) => (
            <button key={item.id} type="button" className={section === item.id ? 'active' : ''} onClick={() => { setSection(item.id); setError(''); setMessage(''); }}>
              <Icon name={item.icon} /><span>{item.label}</span>
            </button>
          ))}
        </aside>
        <section className="settings-content">
          {section === 'general' && <>
            <div className="settings-section-title"><h2>常规</h2><p>Ariadne 是本地优先的论文发现、收藏与研究工作台。</p></div>
            <dl className="settings-about">
              <div><dt>本地数据引擎</dt><dd>SQLite / FTS5 全文索引</dd></div>
              <div><dt>论文数据源</dt><dd>arXiv · Papers with Code 目录与增强信息</dd></div>
              <div><dt>研究助手</dt><dd>论文检索、全文片段取证、引用文件与多阶段分析报告</dd></div>
            </dl>
            <div className="settings-subcard">
              <h3>发现页快捷键</h3>
              <p className="settings-help">在「发现 · 详细」视图且焦点不在输入框时可用。</p>
              <div className="settings-shortcuts">
                <span><kbd>J</kbd> / <kbd>↓</kbd><em>下一篇</em></span>
                <span><kbd>K</kbd> / <kbd>↑</kbd><em>上一篇</em></span>
                <span><kbd>S</kbd><em>收藏</em></span>
                <span><kbd>D</kbd><em>下载 PDF</em></span>
                <span><kbd>O</kbd><em>打开 arXiv</em></span>
              </div>
            </div>
          </>}
          {section === 'appearance' && <>
            <div className="settings-section-title"><h2>外观</h2><p>选择适合当前环境光线的界面主题，偏好会自动记忆。</p></div>
            <div className="settings-theme-options">
              <button type="button" className={theme === 'light' ? 'active' : ''} onClick={() => onThemeChange('light')}>
                <span className="settings-theme-preview light-preview"><i /><b /><em /></span>
                <span className="theme-option-copy"><strong>浅色纸面</strong><small>明亮清晰，适合日间阅读</small></span>
                {theme === 'light' && <span className="theme-option-check"><Icon name="check" /></span>}
              </button>
              <button type="button" className={theme === 'dark' ? 'active' : ''} onClick={() => onThemeChange('dark')}>
                <span className="settings-theme-preview dark-preview"><i /><b /><em /></span>
                <span className="theme-option-copy"><strong>深色夜读</strong><small>低亮度墨蓝底，适合夜间批注</small></span>
                {theme === 'dark' && <span className="theme-option-check"><Icon name="check" /></span>}
              </button>
            </div>
          </>}
          {section === 'model' && <>
            <div className="settings-section-title"><h2>模型服务</h2><p>管理多套兼容 OpenAI Chat Completions 的模型配置，在研究助手输入框随时切换当前模型。</p></div>
            <div className="settings-subcard embedding-card">
              <div className="embedding-head">
                <div>
                  <h3>语义检索（本地向量 + BM25 混合）</h3>
                  <p className="settings-help">给本地库摘要与已解析 PDF 全文建立向量索引；研究助手取片段时并行召回，RRF 融合并重排，不可用时自动退回纯 BM25。</p>
                </div>
                <span className={`key-state${embedding?.available ? ' configured' : ''}`}><i />{!embedding ? '读取中…' : embedding.config.mode === 'off' ? '未开启' : embedding.available ? '运行中' : '待就绪'}</span>
              </div>
              {embedding && <>
                <div className="embedding-controls">
                  <label className="embedding-field"><span>检索模式</span>
                    <select
                      value={embedding.config.mode === 'local' ? `local:${embedding.config.model}` : 'off'}
                      disabled={embeddingBusy || embedding.downloading.active}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value === 'off') void applyEmbeddingConfig({ mode: 'off' });
                        else void applyEmbeddingConfig({ mode: 'local', model: value.replace(/^local:/, '') });
                      }}
                    >
                      <option value="off">关闭（仅 BM25 关键词）</option>
                      {embedding.models.map((item) => <option key={item.id} value={`local:${item.id}`}>本地 · {item.label} · 约 {item.sizeMB} MB</option>)}
                    </select>
                  </label>
                </div>
                {embedding.config.mode === 'local' && (
                  <p className="settings-help">{embedding.models.find((item) => item.id === embedding.config.model)?.note}。模型下载后保存在数据目录，之后离线可用；更换模型会自动清除旧模型向量并在后台重建索引。</p>
                )}
                {embedding.downloading.active && (
                  <div className="embedding-progress" role="status">
                    <div className="embedding-progress-head"><span>{embedding.downloading.file || '准备模型…'}</span><b>{embedding.downloading.percent}%</b></div>
                    <div className="embedding-bar"><i style={{ width: `${Math.max(2, Math.min(100, embedding.downloading.percent || 0))}%` }} /></div>
                  </div>
                )}
                <div className="embedding-stats">
                  <span>向量库 <b>{embedding.vectorStore.kind === 'sqlite-vec' ? 'SQLite 向量索引' : 'SQLite 精确扫描'}</b></span>
                  <span>论文摘要 <b>{embedding.counts.papers} / {embedding.counts.libraryPapers}</b></span>
                  <span>全文片段 <b>{embedding.counts.chunks} 块</b></span>
                </div>
                {(embedding.index.running || embedding.index.queued > 0) && (() => {
                  const total = Math.max(1, embedding.index.processed + embedding.index.failed + embedding.index.queued);
                  const percent = Math.round((embedding.index.processed / total) * 100);
                  return (
                    <div className="embedding-progress" role="status">
                      <div className="embedding-progress-head"><span>后台建索引：已完成 {embedding.index.processed} 项，剩余 {embedding.index.queued} 项</span><b>{percent}%</b></div>
                      <div className="embedding-bar"><i style={{ width: `${Math.max(2, percent)}%` }} /></div>
                    </div>
                  );
                })()}
                {embedding.error && <p className="settings-help err-text">最近错误：{embedding.error}</p>}
                {embedding.index.lastError && <p className="settings-help err-text">索引错误：{embedding.index.lastError}</p>}
                {embedding.vectorStore.error && <p className="settings-help">向量扩展未启用（已退回精确扫描）：{embedding.vectorStore.error}</p>}
                {embedding.config.mode === 'local' && !embedding.modelCached && (
                  <div className="embedding-actions">
                    <button type="button" className="btn small primary" disabled={embeddingBusy || embedding.downloading.active} onClick={() => void downloadEmbeddingModel()}><Icon name="download" />下载模型</button>
                  </div>
                )}
              </>}
            </div>
            <div className="settings-model-list">
              {models.profiles.map((profile) => <div key={profile.id} className={`settings-model-item${profile.id === models.activeId ? ' active' : ''}`}>
                <div className="settings-model-info">
                  <strong>{profile.name}{profile.id === models.activeId && <span className="settings-model-badge">当前使用</span>}</strong>
                  <small>{profile.model} · {profile.baseUrl}</small>
                  <span className={`key-state${profile.keyConfigured ? ' configured' : ''}`}><i />{profile.keyConfigured ? '已配置密钥' : '未配置密钥（本地服务可留空）'}</span>
                </div>
                <div className="settings-model-actions">
                  {profile.id !== models.activeId && <button type="button" onClick={() => void activateProfile(profile.id)} disabled={busy}>设为当前</button>}
                  <button type="button" onClick={() => startEdit(profile)} disabled={busy}><Icon name="edit" />编辑</button>
                  <button type="button" className="danger" onClick={() => void removeProfile(profile)} disabled={busy || models.profiles.length <= 1}><Icon name="trash" />删除</button>
                </div>
              </div>)}
              {!models.profiles.length && <p className="settings-help">尚未配置模型服务，请在下方添加。</p>}
            </div>
            <div ref={formCardRef} className={`settings-form-card${editingId ? ' editing' : ''}`}>
            <div className="settings-model-subtitle-row">
              <h3 className="settings-model-subtitle">{editingId ? `编辑模型配置${editingProfile ? `：${editingProfile.name}` : ''}` : '添加模型配置'}</h3>
              <span>{editingId ? '修改后保存生效' : '兼容 OpenAI Chat Completions'}</span>
            </div>
            <form className="settings-form" onSubmit={(event) => void saveProfile(event)}>
              <label>配置名称（可选）<input value={profileName} maxLength={60} onChange={(e) => setProfileName(e.target.value)} placeholder="例如：本地模型 / 远程服务" /></label>
              <label>API 地址<input type="text" inputMode="url" required value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" autoComplete="url" /></label>
              <p className="settings-help">填写服务基础地址或完整的 <code>/chat/completions</code> 地址。</p>
              <label>模型名称<input required value={model} onChange={(e) => setModel(e.target.value)} placeholder="填写服务支持的模型名称" /></label>
              <label>API Key<input type="password" maxLength={2000} value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="new-password" placeholder={editingProfile?.keyConfigured ? '已配置，留空保持不变' : '如服务需要，请输入 API Key'} /></label>
              <p className="settings-help">{researchApi.desktop ? '桌面版按模型配置分别使用系统安全存储加密密钥。' : '浏览器预览的密钥仅保存在当前预览服务进程中，重启后需要重新填写。'} 远程服务使用 API Key 时需要 HTTPS。研究问题、对话上下文、引用文件内容与论文摘要会发送到当前模型服务。</p>
              <div className="settings-inline-actions">
                {editingId
                  ? <button type="button" className="btn" onClick={resetForm} disabled={busy}>取消编辑</button>
                  : <button type="button" className="btn" onClick={() => void clearActiveKey()} disabled={busy || !activeProfile?.keyConfigured}>清除当前模型密钥</button>}
                <button className="btn primary" disabled={busy || !baseUrl.trim() || !model.trim()}>{busy ? '保存中…' : editingId ? '保存修改' : '添加并设为当前'}</button>
              </div>
            </form>
            </div>
          </>}
          {section === 'storage' && <>
            <div className="settings-section-title"><h2>数据存储</h2><p>数据库、论文缓存、研究记录和默认 PDF 目录使用此位置。</p></div>
            <div className="settings-location-card">
              <div className="settings-location-head"><span><Icon name="database" />数据目录</span>{settings?.dataDirLocked && <em className="chip">环境变量锁定</em>}</div>
              <code title={settings?.dataDir}>{settings?.dataDir || '读取中…'}</code>
              <p className="settings-help">{settings?.dataDirLocked ? '当前数据目录由 ARIADNE_DATA 环境变量固定。' : researchApi.desktop ? '选择空目录以复制数据并切换，原目录会保留。' : '浏览器预览的数据目录由启动参数 ARIADNE_DATA（兼容旧 PAPERTOK_DATA）或当前工作目录决定。'}</p>
              <button className="btn small" disabled={busy || !settings || settings.dataDirLocked || !researchApi.desktop} onClick={() => void changeDirectory()}><Icon name="folderOpen" />更改数据目录</button>
            </div>
            <div className="settings-location-card">
              <div className="settings-location-head"><span><Icon name="download" />PDF 下载目录</span>{downloads && <em className="chip">{downloads.custom ? '自定义' : '默认'}</em>}</div>
              <code title={downloads?.dir}>{downloads?.dir || '读取中…'}</code>
              <p className="settings-help">此设置用于后续下载。已下载文件保留在原保存位置。</p>
              <div className="settings-location-actions"><button className="btn small" disabled={busy || !downloads} onClick={() => void changeDownloadDirectory()}><Icon name="folderOpen" />更改下载目录</button>{downloads?.custom && <button className="btn small ghost" disabled={busy} onClick={() => void changeDownloadDirectory(true)}>恢复默认</button>}</div>
            </div>
          </>}
          {(error || message) && <div className="settings-feedback">
            {error ? <div className="research-error" role="alert">{error}</div> : null}
            {message && !error ? <div className="settings-success" role="status"><Icon name="check" />{message}</div> : null}
            <button type="button" className="settings-feedback-close" onClick={() => { setError(''); setMessage(''); }} aria-label="关闭提示"><Icon name="close" /></button>
          </div>}
        </section>
      </div>
    </main>
  );
}
