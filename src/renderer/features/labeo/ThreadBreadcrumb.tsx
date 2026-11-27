// Above an agent session a Labeo chat runs its turns in (opened from a notification or the inbox): "project / chat
// title". There is no separate routed child chat any more, so no agent segment, back link or routing reason.
import { Button } from '../../design-system/Button';

export function ThreadBreadcrumb({ project, chat, onOpenChat }: {
  project: string; chat: string;
  /** Opens the Labeo chat this session belongs to. */
  onOpenChat: () => void;
}) {
  return (
    <nav className="thread-crumbs" aria-label="Breadcrumb" data-testid="thread-breadcrumb">
      <ol>
        <li data-testid="crumb-project">{project}</li>
        <li aria-current="page"><Button variant="link" size="md" onClick={onOpenChat} data-testid="crumb-chat">{chat}</Button></li>
      </ol>
    </nav>
  );
}
