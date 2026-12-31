import { Capacitor } from '@capacitor/core';
import { configureAppViewport } from './lib/appViewport';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initAppearance } from './lib/appearance';

configureAppViewport(Capacitor.getPlatform());
const stopAppearance = initAppearance();
if (import.meta.hot) import.meta.hot.dispose(stopAppearance);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
