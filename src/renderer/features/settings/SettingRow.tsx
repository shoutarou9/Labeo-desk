// Shared settings building blocks: a switch and a labelled row.

export function Toggle({ checked, onChange, disabled, testId, label }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; testId: string; label: string;
}) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      className={`toggle${checked ? ' on' : ''}`} data-testid={testId}
      onClick={() => onChange(!checked)}
    />
  );
}

export function SettingRow({ title, description, control, dimmed, hidden, searchText }: {
  title: string; description?: string; control: React.ReactNode; dimmed?: boolean; hidden?: boolean; searchText?: string;
}) {
  if (hidden) return null;
  return (
    <div className={`settings-row${dimmed ? ' dimmed' : ''}`} data-settings-row={(searchText ?? `${title} ${description ?? ''}`).toLowerCase()}>
      <div className="settings-row-text">
        <span className="settings-row-title">{title}</span>
        {description ? <span className="settings-row-desc">{description}</span> : null}
      </div>
      <div className="settings-row-control">{control}</div>
    </div>
  );
}
