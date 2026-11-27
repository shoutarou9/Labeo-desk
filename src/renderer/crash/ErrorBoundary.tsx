import { Button } from '../design-system/Button';
// Top-level recovery (blank-window fix): a render error anywhere below would otherwise unmount the whole tree and leave
// only the window controls. Instead show a small panel with the error, Reload and Copy details, and log it to main.
import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../../shared/copy/catalogue';
import { describeError, reportError } from './report';

async function copyText(text: string): Promise<boolean> {
  // The session denies every permission request (docs/07), so the async Clipboard API may be refused; fall back to a
  // selected textarea + execCommand, which needs no permission.
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

/** The recovery panel shown by the boundary in place of the crashed tree. */
export function RecoveryPanel({ message, details }: { message: string; details: string }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="recovery" role="alert" data-testid="recovery-panel">
      <div className="recovery-card">
        <h1 className="recovery-title">{t('crash.title')}</h1>
        {message ? <p className="recovery-message mono" data-testid="recovery-message">{message}</p> : null}
        <div className="row recovery-actions">
          <Button variant="primary" size="md" onClick={() => window.location.reload()} data-testid="recovery-reload" autoFocus>{t('crash.reload')}</Button>
          <Button variant="secondary" size="md" onClick={() => void copyText(details).then((ok) => setCopy(ok ? 'copied' : 'failed'))} data-testid="recovery-copy">
            {copy === 'copied' ? t('crash.copied') : copy === 'failed' ? t('crash.copyFailed') : t('crash.copy')}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface State { readonly error: unknown; readonly componentStack: string }

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null, componentStack: '' };

  static getDerivedStateFromError(error: unknown): Partial<State> { return { error: error ?? new Error('Unknown error') }; }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const componentStack = info.componentStack ?? '';
    this.setState({ componentStack });
    reportError('render', error, componentStack);
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    const { message, stack } = describeError(this.state.error);
    const details = [`Error: ${message}`, stack ? `\nStack:\n${stack}` : '', this.state.componentStack ? `\nComponent stack:${this.state.componentStack}` : ''].join('');
    return <RecoveryPanel message={message} details={details} />;
  }
}
