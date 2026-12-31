import { createRoot } from 'react-dom/client';
import App from './App';
import { applyTheme, readInitialTheme } from './theme';
import './styles.css';

applyTheme(readInitialTheme());
createRoot(document.getElementById('root') as HTMLElement).render(<App />);
