import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './fonts.css';
import './styles.css';
import './components/components.css';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
