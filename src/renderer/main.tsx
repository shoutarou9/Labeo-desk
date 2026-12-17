import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inria-serif/latin-400.css';
import './design-system/tokens.css';
import './design-system/base.css';
import { App } from './App';
import { ErrorBoundary } from './crash/ErrorBoundary';
import { installGlobalErrorReporting, reportError } from './crash/report';

installGlobalErrorReporting();

// Dev only: a failed hot update (syntax error, module that throws on evaluation) is logged instead of leaving a stale or
// blank tree without a trace. Vite shows its own overlay; the boundary still catches what throws during render.
if (import.meta.hot) {
  import.meta.hot.on('vite:error', (payload: { err?: { message?: string; stack?: string } }) => {
    reportError('hmr', Object.assign(new Error(payload.err?.message ?? 'Vite HMR error'), { stack: payload.err?.stack }));
  });
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>);
