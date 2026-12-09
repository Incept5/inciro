import { createRoot } from 'react-dom/client';
import { App } from './App';
import { get } from './store';
import './styles.css';

document.documentElement.dataset.theme = get().theme;
createRoot(document.getElementById('root')!).render(<App />);
