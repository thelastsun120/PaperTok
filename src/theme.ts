export type Theme = 'light' | 'dark';

// 主题：URL ?theme= 优先（调试/截图）→ 本地记忆 → 跟随系统
export function readInitialTheme(): Theme {
  try {
    const q = new URLSearchParams(window.location.search).get('theme');
    if (q === 'dark' || q === 'light') return q;
    const saved = window.localStorage.getItem('ariadne.theme') || window.localStorage.getItem('pt.theme');
    if (saved === 'dark' || saved === 'light') return saved;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    /* ignore */
  }
  return 'light';
}

// 首帧渲染前应用主题到 <html data-theme> 并记忆，避免深色模式启动闪白
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    window.localStorage.setItem('ariadne.theme', theme);
  } catch {
    /* ignore */
  }
}
