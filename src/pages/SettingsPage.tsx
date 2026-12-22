import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { call, errMsg, pickDirectory, researchApi } from '../api';
import type { Downloads, ResearchModelList, ResearchModelProfile, ResearchSettings } from '../types';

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

  const load = useCallback(async () => {
    const [next, paths, nextModels] = await Promise.all([researchApi.settings(), call<Downloads>('getDownloads'), researchApi.models()]);
    setSettings(next);
    setDownloads(paths);
    setModels(nextModels);
  }, []);

  useEffect(() => {
    if (active) void load().catch((e) => setError(errMsg(e)));
  }, [active, load]);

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

  async function changeDirectory() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const selected = await researchApi.pickDataDirectory();
      if (!selected || selected === settings?.dataDir) return;
      if (!window.confirm(`PaperTok 会复制数据并切换到所选位置，原目录会保留。\n\n${selected}\n\n目标目录必须为空。`)) return;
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
      <header className="settings-page-heading"><h1>设置</h1></header>
      <div className="settings-layout">
        <aside className="settings-menu" aria-label="设置分类">
          <button className={section === 'general' ? 'active' : ''} onClick={() => setSection('general')}>常规</button>
          <button className={section === 'appearance' ? 'active' : ''} onClick={() => setSection('appearance')}>外观</button>
          <button className={section === 'model' ? 'active' : ''} onClick={() => setSection('model')}>模型服务</button>
          <button className={section === 'storage' ? 'active' : ''} onClick={() => setSection('storage')}>数据存储</button>
        </aside>
        <section className="settings-content">
          {section === 'general' && <>
            <div className="settings-section-title"><h2>常规</h2><p>PaperTok 桌面研究工作区。</p></div>
            <dl className="settings-about"><div><dt>本地数据</dt><dd>SQLite / FTS5</dd></div><div><dt>研究助手</dt><dd>论文检索、引用文件与摘要证据报告</dd></div></dl>
          </>}
          {section === 'appearance' && <>
            <div className="settings-section-title"><h2>外观</h2><p>选择应用界面主题。</p></div>
            <div className="settings-theme-options">
              <button type="button" className={theme === 'light' ? 'active' : ''} onClick={() => onThemeChange('light')}><span className="settings-theme-preview light-preview" />浅色</button>
              <button type="button" className={theme === 'dark' ? 'active' : ''} onClick={() => onThemeChange('dark')}><span className="settings-theme-preview dark-preview" />深色</button>
            </div>
          </>}
          {section === 'model' && <>
            <div className="settings-section-title"><h2>模型服务</h2><p>管理多套兼容 OpenAI Chat Completions 的模型配置，在研究助手输入框随时切换当前模型。</p></div>
            <div className="settings-model-list">
              {models.profiles.map((profile) => <div key={profile.id} className={`settings-model-item${profile.id === models.activeId ? ' active' : ''}`}>
                <div className="settings-model-info">
                  <strong>{profile.name}{profile.id === models.activeId && <span className="settings-model-badge">当前</span>}</strong>
                  <small>{profile.model} · {profile.baseUrl} · {profile.keyConfigured ? '已配置密钥' : '未配置密钥'}</small>
                </div>
                <div className="settings-model-actions">
                  {profile.id !== models.activeId && <button type="button" onClick={() => void activateProfile(profile.id)} disabled={busy}>设为当前</button>}
                  <button type="button" onClick={() => startEdit(profile)} disabled={busy}>编辑</button>
                  <button type="button" onClick={() => void removeProfile(profile)} disabled={busy || models.profiles.length <= 1}>删除</button>
                </div>
              </div>)}
              {!models.profiles.length && <p className="settings-help">尚未配置模型服务，请在下方添加。</p>}
            </div>
            <h3 className="settings-model-subtitle">{editingId ? `编辑模型配置${editingProfile ? `：${editingProfile.name}` : ''}` : '添加模型配置'}</h3>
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
          </>}
          {section === 'storage' && <>
            <div className="settings-section-title"><h2>数据存储</h2><p>数据库、论文缓存、研究记录和默认 PDF 目录使用此位置。</p></div>
            <div className="settings-data-location"><span>数据目录</span><code title={settings?.dataDir}>{settings?.dataDir || '读取中…'}</code><button className="btn" disabled={busy || !settings || settings.dataDirLocked || !researchApi.desktop} onClick={() => void changeDirectory()}>更改数据目录</button></div>
            <p className="settings-help">{settings?.dataDirLocked ? '当前数据目录由 PAPERTOK_DATA 环境变量固定。' : researchApi.desktop ? '选择空目录以复制数据并切换，原目录会保留。' : '浏览器预览的数据目录由启动参数 PAPERTOK_DATA 或当前工作目录决定。'}</p>
            <div className="settings-data-location"><span>PDF 下载目录</span><code title={downloads?.dir}>{downloads?.dir || '读取中…'}</code><div className="settings-location-actions"><button className="btn" disabled={busy || !downloads} onClick={() => void changeDownloadDirectory()}>更改下载目录</button>{downloads?.custom && <button className="btn" disabled={busy} onClick={() => void changeDownloadDirectory(true)}>恢复默认</button>}</div></div>
            <p className="settings-help">此设置用于后续下载。已下载文件保留在原保存位置。</p>
          </>}
          {error && <div className="research-error" role="alert">{error}</div>}
          {message && <div className="settings-success" role="status">{message}</div>}
        </section>
      </div>
    </main>
  );
}
