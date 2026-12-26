import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './mobile-theme.css';
import './workbench.css';
import './appearance.css';
import './interaction-feedback.css';
import { initAppearance } from './lib/appearance';

const stopAppearance = initAppearance();
if (import.meta.hot) import.meta.hot.dispose(stopAppearance);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
