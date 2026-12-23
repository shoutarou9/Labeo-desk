// The left rail: the app mark, then each opened folder with that folder's chats (newest first).
// One folder is expanded at a time, and that expansion follows the active folder.
// Settings stays at the bottom. Agents are not listed here.
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { UpdateStatus } from '../../../shared/ipc/contract';
import { t } from '../../../shared/copy/catalogue';
import { belowEnd, Menu } from '../../design-system/Menu';
import { AppMark, Icon, LucideIcon } from '../../design-system/icons';
import { ago } from './model';
import type { TreeChat, TreeProject } from './tree';
import { GitPanel } from './GitPanel';
import { OnboardingCard } from './OnboardingCard';
import { UpdateCard } from './UpdateCard';

/** Version the user already closed the update card for. A newer `available` shows it again. */
const DISMISSED_UPDATE = 'labeo.update.dismissed';
/** Set once the first-run card is finished or closed. */
const DONE_ONBOARDING = 'labeo.onboarding.done';

/** true = finished or storage unreadable (skip the auto popup). */
function onboardingDone(): boolean {
  try { return localStorage.getItem(DONE_ONBOARDING) === '1'; } catch { return true; }
}

/** null = not dismissed. undefined = storage unreadable, so skip the auto popup. */
function dismissedUpdate(): string | null | undefined {
  try { return localStorage.getItem(DISMISSED_UPDATE); } catch { return undefined; }
}

type RailMenu =
  | { kind: 'folder'; id: string; name: string; at: { x: number; y: number } }
  | { kind: 'chat'; chat: TreeChat; at: { x: number; y: number } };

export interface RailFolder {
  readonly id: string;
  readonly name: string;
}

/** Chats shown under a folder before "More". */
const PREVIEW = 5;

export function AiRail({ folders, tree, activeFolderId, currentChatId, now, onOpenFolder, onPickFolder, onCloseFolder, onOpenChat, onChatPointerDown, onDeleteChat, onNewChat, onHome, onSettings, onOpenSettings = () => {} }: {
  /** Project folders the user has added to this sidebar, in order. */
  folders: readonly RailFolder[];
  /** The same project → chat tree the chat switcher uses. Chats are newest first. */
  tree: readonly TreeProject[];
  activeFolderId: string | null;
  /** The open chat's id, if any. */
  currentChatId: string | null;
  now: number;
  onOpenFolder: () => void;
  onPickFolder: (id: string) => void;
  onCloseFolder: (id: string) => void;
  onOpenChat: (chat: TreeChat, opts?: { beside?: boolean }) => void;
  onChatPointerDown?: (chat: TreeChat, e: PointerEvent) => void;
  /** Deletes the chat. The same remove the header menu used to run. */
  onDeleteChat: (chat: TreeChat) => void;
  /** Starts a new chat in the given folder. */
  onNewChat: (projectId: string) => void;
  onHome: () => void;
  onSettings: () => void;
  /** Opens Settings on a section. The first-run card uses Agents and Integrations. */
  onOpenSettings?: (section: 'agents' | 'integrations') => void;
}) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [updatesReady, setUpdatesReady] = useState(false);
  const [welcome, setWelcome] = useState(() => !onboardingDone());
  const available = status?.available ?? null;
  /** Set when the user collapses the active folder. Cleared in this render once another folder is active, so the new one is open before paint. */
  const [collapsedId, setCollapsedId] = useState<string | null>(null);
  if (collapsedId !== null && collapsedId !== activeFolderId) setCollapsedId(null);
  /** Folders whose chats past the first five are revealed. */
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<RailMenu | null>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const expandedId = collapsedId === activeFolderId ? null : activeFolderId;

  useEffect(() => {
    const api = window.labeo.updates;
    if (!api) { setUpdatesReady(true); return undefined; }
    const apply = (st: UpdateStatus | null) => {
      setStatus(st);
      setUpdatesReady(true);
      const next = st?.available ?? null;
      if (!next) { setCardOpen(false); return; }
      const seen = dismissedUpdate();
      // shortcut: unreadable storage skips the popup, reopen from the rail if Settings is not enough
      if (seen !== undefined && seen !== next) setCardOpen(true);
    };
    void api.status().then(apply).catch(() => setUpdatesReady(true));
    return api.onStatus(apply);
  }, []);

  const closeCard = () => {
    if (available) {
      try { localStorage.setItem(DISMISSED_UPDATE, available); } catch { /* a later launch can show it again */ }
    }
    setCardOpen(false);
  };

  const finishWelcome = () => {
    try { localStorage.setItem(DONE_ONBOARDING, '1'); } catch { /* a later launch can show it again */ }
    setWelcome(false);
  };

  const startChat = (projectId: string) => {
    setCollapsedId((c) => (c === projectId ? null : c));
    onNewChat(projectId);
  };

  const onFolderClick = (id: string) => {
    if (expandedId === id) { setCollapsedId(id); return; }
    setCollapsedId((c) => (c === id ? null : c));
    onPickFolder(id);
  };

  return (
    <nav className="ai-rail" aria-label={t('ws.aiRail')} data-testid="ai-rail">
      <div className="ai-rail-brand">
        <button type="button" className="ai-rail-brand-btn" onClick={onHome} aria-label={t('app.name')} title={t('app.name')} data-testid="nav-home">
          <AppMark size={24} />
          <span className="ai-rail-brand-name">{t('app.name')}</span>
        </button>
      </div>
      <div className="ai-rail-files">
        <button
          type="button"
          className="ai-rail-new ai-rail-new-frame"
          disabled={!activeFolderId}
          onClick={() => { if (activeFolderId) startChat(activeFolderId); }}
          data-testid="ai-rail-new"
        >
          <Icon name="plus" size={14} className="ai-rail-new-icon" />
          <span>{t('ws.newChat')}</span>
          <kbd className="ai-rail-new-kbd" aria-hidden="true"><span className="ai-rail-new-mod">Ctrl</span> N</kbd>
          <span className="ai-rail-new-corner is-tl" aria-hidden="true" />
          <span className="ai-rail-new-corner is-tr" aria-hidden="true" />
          <span className="ai-rail-new-corner is-bl" aria-hidden="true" />
          <span className="ai-rail-new-corner is-br" aria-hidden="true" />
        </button>
        <button type="button" className="ai-rail-new ai-rail-new-frame ai-rail-brand-open" onClick={onOpenFolder} aria-label={t('ws.openFolder')} title={t('ws.folderHint')} data-testid="open-folder">
          <Icon name="folderOpen" size={14} className="ai-rail-new-icon" />
          <span>{t('ws.openFolder')}</span>
          <span className="ai-rail-new-corner is-tl" aria-hidden="true" />
          <span className="ai-rail-new-corner is-tr" aria-hidden="true" />
          <span className="ai-rail-new-corner is-bl" aria-hidden="true" />
          <span className="ai-rail-new-corner is-br" aria-hidden="true" />
        </button>
        <p className="ai-rail-section">{t('nav.projects')}</p>
        <div role="group" aria-label={t('ws.folders')}>
          {folders.map((f) => {
            const chats = tree.find((p) => p.id === f.id)?.chats ?? [];
            const expanded = expandedId === f.id;
            const shown = revealed.has(f.id) ? chats : chats.slice(0, PREVIEW);
            return (
              <div key={f.id} className="ai-rail-folder" data-testid="ai-rail-folder" data-project={f.id}>
                <FileRow
                  name={f.name}
                  current={f.id === activeFolderId}
                  expanded={expanded}
                  selected={expanded && !chats.some((c) => c.id === currentChatId)}
                  menuOpen={menu?.kind === 'folder' && menu.id === f.id}
                  onPick={() => onFolderClick(f.id)}
                  onNew={() => startChat(f.id)}
                  onOpenMenu={(el) => setMenu({ kind: 'folder', id: f.id, name: f.name, at: belowEnd(el) })}
                />
                <div className={`ai-rail-chats${expanded ? ' is-open' : ''}`} inert={!expanded} data-testid="ai-rail-chats">
                  <div className="ai-rail-chats-clip">
                    {shown.map((c) => (
                      <ChatRow
                        key={c.id}
                        chat={c}
                        current={c.id === currentChatId}
                        now={now}
                        menuOpen={menu?.kind === 'chat' && menu.chat.id === c.id}
                        onOpen={(beside) => onOpenChat(c, beside ? { beside: true } : undefined)}
                        onPointerDown={(e) => onChatPointerDown?.(c, e)}
                        onOpenBeside={() => onOpenChat(c, { beside: true })}
                        onOpenMenu={(el) => setMenu({ kind: 'chat', chat: c, at: belowEnd(el) })}
                      />
                    ))}
                    {chats.length > shown.length ? (
                      <button type="button" className="ai-rail-more" onClick={() => setRevealed((s) => new Set([...s, f.id]))} data-testid="ai-rail-more">
                        {t('ws.more')}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <GitPanel projectId={activeFolderId} />
      <div className="ai-rail-foot">
        <button
          type="button"
          ref={settingsRef}
          className="ai-rail-item"
          onClick={onSettings}
          aria-label={t('nav.settings')}
          title={`${t('nav.settings')} (Ctrl+,)`}
          data-testid="nav-settings"
        >
          <LucideIcon name="gear" size={14} strokeWidth={1.75} />
          <span className="ai-rail-name">{t('nav.settings')}</span>
        </button>
      </div>
      {menu?.kind === 'folder' ? (
        <Menu
          className="ai-rail-menu"
          label={menu.name}
          at={menu.at}
          align="end"
          testId="ai-rail-folder-menu"
          onClose={() => setMenu(null)}
          items={[{
            id: 'folder-remove',
            label: t('ws.folderRemove'),
            hint: t('ws.folderRemoveHint'),
            lead: <LucideIcon name="folderMinus" size={14} strokeWidth={1.75} />,
            onSelect: () => onCloseFolder(menu.id),
          }]}
        />
      ) : null}
      {menu?.kind === 'chat' ? (
        <Menu
          className="ai-rail-menu"
          label={t('ws.chatActions', { title: menu.chat.title })}
          at={menu.at}
          align="end"
          testId="ai-rail-chat-menu"
          onClose={() => setMenu(null)}
          items={[{
            id: 'delete-chat',
            label: t('ws.deleteChat'),
            danger: true,
            lead: <LucideIcon name="trash" size={14} strokeWidth={1.75} />,
            onSelect: () => onDeleteChat(menu.chat),
          }]}
        />
      ) : null}
      {cardOpen && available && status ? (
        <UpdateCard
          available={available}
          anchor={settingsRef}
          onClose={closeCard}
          progress={status.progress ?? null}
          onUpdate={() => { void window.labeo.updates.install(); }}
        />
      ) : updatesReady && welcome ? (
        <OnboardingCard
          version={status?.current ?? null}
          anchor={settingsRef}
          onClose={finishWelcome}
          onOpenSettings={onOpenSettings}
        />
      ) : null}
    </nav>
  );
}

function FileRow({ name, current, expanded, selected, menuOpen, onPick, onNew, onOpenMenu }: {
  name: string; current: boolean; expanded: boolean; selected: boolean; menuOpen: boolean;
  onPick: () => void; onNew: () => void; onOpenMenu: (anchor: HTMLElement) => void;
}) {
  return (
    <div className="ai-rail-file" data-testid="ai-rail-file">
      <button
        type="button"
        className={`ai-rail-file-btn${selected ? ' is-selected' : ''}`}
        aria-current={current ? 'true' : undefined}
        aria-expanded={expanded}
        title={name}
        onClick={onPick}
      >
        <LucideIcon name="chevronRight" size={12} strokeWidth={1.75} className="ai-rail-chevron" />
        <span className="ai-rail-file-name" data-testid="ai-rail-file-name">{name}</span>
      </button>
      <span className="ai-rail-file-actions">
        <button
          type="button"
          className="ai-rail-file-add"
          aria-label={t('ws.newChat')}
          title={t('ws.newChat')}
          onClick={onNew}
          data-testid="ai-rail-file-new"
        >
          <Icon name="plus" size={13} />
        </button>
        <button
          type="button"
          className="ai-rail-file-more"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={t('ws.more')}
          title={t('ws.more')}
          onClick={(e) => onOpenMenu(e.currentTarget)}
          data-testid="ai-rail-file-more"
        >
          <Icon name="more" size={13} />
        </button>
      </span>
    </div>
  );
}

function ChatRow({ chat, current, now, menuOpen, onOpen, onPointerDown, onOpenBeside, onOpenMenu }: {
  chat: TreeChat; current: boolean; now: number; menuOpen: boolean; onOpen: (beside: boolean) => void; onPointerDown: (e: PointerEvent<HTMLButtonElement>) => void; onOpenBeside: () => void; onOpenMenu: (anchor: HTMLElement) => void;
}) {
  const waiting = chat.waiting > 0;
  return (
    <div className="ai-rail-chat-row">
      <button
        type="button"
        className="ai-rail-chat"
        aria-current={current ? 'true' : undefined}
        title={chat.title}
        onClick={(e) => onOpen(e.shiftKey)}
        onPointerDown={onPointerDown}
        data-testid="ai-rail-chat"
        data-kind={chat.kind}
        data-id={chat.id}
      >
        <span className="ai-rail-chat-title">{chat.title}</span>
        {waiting ? <span className="tree-dot waiting" data-testid="dot-waiting" role="img" title={t('tasks.needsYou')} aria-label={t('tasks.needsYou')} /> : null}
        <span className="ai-rail-chat-age">{ago(chat.updatedAt, now)}</span>
      </button>
      <button
        type="button"
        className="ai-rail-chat-beside"
        aria-label={t('split.beside')}
        title={t('split.beside')}
        onClick={onOpenBeside}
        data-testid="ai-rail-chat-beside"
      >
        <LucideIcon name="columns2" size={13} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        className="ai-rail-chat-more"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={t('ws.chatActions', { title: chat.title })}
        title={t('ws.more')}
        onClick={(e) => onOpenMenu(e.currentTarget)}
        data-testid="ai-rail-chat-more"
      >
        <Icon name="more" size={13} />
      </button>
    </div>
  );
}
