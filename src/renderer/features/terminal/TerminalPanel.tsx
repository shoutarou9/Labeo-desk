// Bottom terminal drawer: one xterm + PTY per tab. Switching tabs hides the others
// with display:none so the process and scrollback stay put. Hiding the panel keeps
// every session; closing a tab kills that PTY; the last tab also hides the panel.
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { t } from '../../../shared/copy/catalogue';
import { Icon, LucideIcon } from '../../design-system/icons';
import '@xterm/xterm/css/xterm.css';

export const TERMINAL_DEFAULT_H = 240;
export const TERMINAL_MIN_H = 140;

const nativeTerm = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const TERM_BG = '#111113';

export function clampTerminalHeight(h: number, viewportH: number): number {
  const max = Math.max(TERMINAL_MIN_H, Math.round(viewportH * 0.6));
  return Math.min(max, Math.max(TERMINAL_MIN_H, Math.round(h)));
}

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

type TermReply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };
type Tab = { key: string; label: string; cwd: string; command: string | null; titleLocked: boolean };
export type TerminalRunRequest = { readonly seq: number; readonly command: string; readonly cwd: string; readonly title: string | null };

async function termInvoke<T>(channel: string, request: Record<string, unknown> = {}): Promise<T | null> {
  try {
    const r = await invoke<TermReply<T>>('labeo_invoke', { channel, request });
    return r.ok ? r.value : null;
  } catch {
    return null;
  }
}

let tabSeq = 0;
const makeTab = (cwd: string, title?: string | null, command?: string | null): Tab => ({
  key: `t${++tabSeq}`,
  label: (title && title.trim()) || folderName(cwd) || t('terminal.home'),
  cwd,
  command: command ?? null,
  titleLocked: Boolean(title && title.trim()),
});
const makeRunTab = (run: TerminalRunRequest): Tab => makeTab(run.cwd, run.title, run.command);

function TerminalPane({ cwd, command, keepLabel, active, panelOpen, height, onLabel }: {
  cwd: string;
  command: string | null;
  keepLabel: boolean;
  active: boolean;
  panelOpen: boolean;
  height: number;
  onLabel: (label: string) => void;
}) {
  const native = nativeTerm();
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const idRef = useRef<string | null>(null);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const commandRef = useRef(command);
  commandRef.current = command;
  const keepLabelRef = useRef(keepLabel);
  keepLabelRef.current = keepLabel;

  const fitAndResize = () => {
    const term = termRef.current;
    const fit = fitRef.current;
    const id = idRef.current;
    if (!term || !fit || !active || !panelOpen) return;
    try { fit.fit(); } catch { /* host not laid out yet */ }
    if (id && native) void termInvoke('terminal:resize', { id, cols: term.cols, rows: term.rows });
  };

  const openSession = async () => {
    if (!native) return;
    const term = termRef.current;
    const opened = await termInvoke<{ id: string; cwd: string }>('terminal:open', {
      cwd: cwdRef.current, cols: term?.cols || 80, rows: term?.rows || 24,
    });
    if (!opened) return;
    idRef.current = opened.id;
    if (!keepLabelRef.current) onLabel(folderName(opened.cwd) || t('terminal.home'));
    fitAndResize();
    const pending = commandRef.current;
    if (pending) void termInvoke('terminal:write', { id: opened.id, data: `${pending}\r` });
  };

  useEffect(() => {
    if (!native || !host.current) return;
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 12,
      theme: { background: TERM_BG, foreground: '#E4E4E7', cursor: '#E4E4E7', selectionBackground: 'rgba(255,255,255,0.16)' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    termRef.current = term;
    fitRef.current = fit;
    const onData = term.onData((data) => {
      const id = idRef.current;
      if (id) void termInvoke('terminal:write', { id, data });
    });
    let gone = false;
    const offs: UnlistenFn[] = [];
    void listen<{ id: string; data: string }>('labeo:terminal-data', (ev) => {
      if (!gone && ev.payload.id === idRef.current) term.write(ev.payload.data);
    }).then((off) => { if (gone) off(); else offs.push(off); }, () => {});
    void listen<{ id: string }>('labeo:terminal-exit', (ev) => {
      if (!gone && ev.payload.id === idRef.current) idRef.current = null;
    }).then((off) => { if (gone) off(); else offs.push(off); }, () => {});
    void openSession();
    const ro = new ResizeObserver(() => fitAndResize());
    ro.observe(host.current);
    return () => {
      gone = true;
      onData.dispose();
      for (const off of offs) off();
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      const id = idRef.current;
      idRef.current = null;
      if (id) void termInvoke('terminal:close', { id });
    };
  }, [native]);

  useEffect(() => {
    if (!active || !panelOpen) return;
    const id = requestAnimationFrame(() => { fitAndResize(); termRef.current?.focus(); });
    return () => cancelAnimationFrame(id);
  }, [active, panelOpen, height]);

  return (
    <div className={`terminal-pane${active ? '' : ' is-hidden'}`} data-testid="terminal-pane" data-active={active ? '1' : '0'}>
      {native ? <div ref={host} className="terminal-xterm" data-testid={active ? 'terminal-xterm' : undefined} /> : <pre className="terminal-fallback">{t('terminal.unavailable')}</pre>}
    </div>
  );
}

export function TerminalPanel({ cwd, open, height, onClose, onResizeStart, run }: {
  cwd: string;
  open: boolean;
  height: number;
  onClose: () => void;
  onResizeStart: (e: PointerEvent<HTMLDivElement>) => void;
  run?: TerminalRunRequest | null;
}) {
  const [tabs, setTabs] = useState<Tab[]>(() => (run ? [makeRunTab(run)] : [makeTab(cwd)]));
  const [active, setActive] = useState(() => tabs[0]!.key);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const runSeq = useRef(run?.seq ?? 0);

  useEffect(() => {
    if (run && run.seq !== runSeq.current) {
      runSeq.current = run.seq;
      const tab = makeRunTab(run);
      setTabs((cur) => (cur.length === 0 ? [tab] : [...cur, tab]));
      setActive(tab.key);
      return;
    }
    if (!open || tabs.length > 0) return;
    const tab = makeTab(cwdRef.current);
    setTabs([tab]);
    setActive(tab.key);
  }, [open, tabs.length, run]);

  const addTab = () => {
    const tab = makeTab(cwdRef.current);
    setTabs((cur) => [...cur, tab]);
    setActive(tab.key);
  };

  const closeTab = (key: string) => {
    const idx = tabs.findIndex((tab) => tab.key === key);
    const next = tabs.filter((tab) => tab.key !== key);
    if (next.length === 0) {
      setTabs([]);
      onClose();
      return;
    }
    setTabs(next);
    if (active === key) setActive(next[Math.max(0, idx - 1)]!.key);
  };

  const setLabel = (key: string, label: string) => {
    setTabs((cur) => cur.map((tab) => (tab.key === key ? { ...tab, label } : tab)));
  };

  return (
    <section
      className="terminal-panel"
      style={{ ['--terminal-h' as string]: `${height}px` }}
      hidden={!open}
      data-testid="terminal-panel"
      aria-label={t('terminal.title')}
    >
      <div
        className="terminal-sash"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('terminal.resize')}
        data-testid="terminal-sash"
        onPointerDown={onResizeStart}
      />
      <header className="terminal-toolbar" data-testid="terminal-toolbar">
        <div className="terminal-tabs" role="tablist" aria-label={t('terminal.title')}>
          {tabs.map((tab, i) => {
            const on = tab.key === active;
            return (
              <div
                key={tab.key}
                className={`terminal-tab${on ? ' is-active' : ' is-compact'}`}
                role="tab"
                aria-selected={on}
                aria-label={tab.label}
                title={tab.label}
                data-testid="terminal-tab"
                onClick={() => setActive(tab.key)}
                onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab.key); } }}
              >
                <Icon name="terminal" size={12} />
                {on ? <span className="terminal-folder" data-testid="terminal-folder">{tab.label}</span> : null}
                {on ? (i > 0 ? <span className="terminal-tab-n">{i + 1}</span> : null) : <span className="terminal-tab-n">{i + 1}</span>}
                <button
                  type="button"
                  className="terminal-tab-x"
                  aria-label={t('terminal.closeTab')}
                  title={t('terminal.closeTab')}
                  data-testid="terminal-tab-close"
                  onClick={(e) => { e.stopPropagation(); closeTab(tab.key); }}
                >
                  <LucideIcon name="x" size={10} strokeWidth={2} />
                </button>
              </div>
            );
          })}
          <button type="button" className="terminal-tool" aria-label={t('terminal.new')} title={t('terminal.new')} onClick={addTab} data-testid="terminal-add">
            <Icon name="plus" size={14} />
          </button>
        </div>
        <span className="grow" />
        <button type="button" className="terminal-tool" aria-label={t('terminal.close')} title={t('terminal.close')} onClick={onClose} data-testid="terminal-close">
          <LucideIcon name="x" size={14} strokeWidth={1.75} />
        </button>
      </header>
      <div className="terminal-body" data-testid="terminal-body">
        {tabs.map((tab) => (
          <TerminalPane
            key={tab.key}
            cwd={tab.cwd}
            command={tab.command}
            keepLabel={tab.titleLocked}
            active={tab.key === active}
            panelOpen={open}
            height={height}
            onLabel={(label) => setLabel(tab.key, label)}
          />
        ))}
      </div>
    </section>
  );
}
