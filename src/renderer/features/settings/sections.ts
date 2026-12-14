/** Settings nav ids. Remembered in memory for the lifetime of the process. */
export type SettingsSectionId = 'overview' | 'general' | 'agents' | 'integrations' | 'keyboard' | 'about';

export const SETTINGS_SECTIONS: readonly { readonly id: SettingsSectionId; readonly labelKey: 'usageView.title' | 'settings.general' | 'settings.agents' | 'integrations.title' | 'ws.shortcuts' | 'update.section'; readonly icon: 'dashboard' | 'sliders' | 'bot' | 'blocks' | 'keyboard' | 'info' }[] = [
  { id: 'overview', labelKey: 'usageView.title', icon: 'dashboard' },
  { id: 'general', labelKey: 'settings.general', icon: 'sliders' },
  { id: 'agents', labelKey: 'settings.agents', icon: 'bot' },
  { id: 'integrations', labelKey: 'integrations.title', icon: 'blocks' },
  { id: 'keyboard', labelKey: 'ws.shortcuts', icon: 'keyboard' },
  { id: 'about', labelKey: 'update.section', icon: 'info' },
];

// Opening Settings lands on Overview until another section is picked.
let remembered: SettingsSectionId = 'overview';

export function lastSettingsSection(): SettingsSectionId {
  return remembered;
}

export function rememberSettingsSection(id: SettingsSectionId): void {
  remembered = id;
}

export function resolveSettingsSection(requested: SettingsSectionId | null | undefined): SettingsSectionId {
  if (requested && SETTINGS_SECTIONS.some((s) => s.id === requested)) return requested;
  return remembered;
}
