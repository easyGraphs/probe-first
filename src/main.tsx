import { createRoot } from 'react-dom/client';
import './components';
import { App } from './ui/App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);
