import { Capacitor } from '@capacitor/core';
import { configureAppViewport } from './lib/appViewport';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './mobile-theme.css';
import './workbench.css';
import './appearance.css';
import './interaction-feedback.css';
import './landscape.css';
import './ui.css';
import './conversation-ui.css';
import './device-ui.css';
import './personal-ui.css';
import { initAppearance } from './lib/appearance';

configureAppViewport(Capacitor.getPlatform());
const stopAppearance = initAppearance();
if (import.meta.hot) import.meta.hot.dispose(stopAppearance);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
