/** Custom title bar (Windows window controls overlay). Dark matches the chat sidebar the buttons sit on, not the canvas token. */
export const TITLE_BAR_HEIGHT = 32;

export const TITLE_BAR_OVERLAY = {
  dark: { color: '#141416', symbolColor: '#9D9D9D', height: TITLE_BAR_HEIGHT },
  light: { color: '#FFFFFF', symbolColor: '#55555D', height: TITLE_BAR_HEIGHT },
} as const;

export type ChromeTheme = keyof typeof TITLE_BAR_OVERLAY;

/** One row of a top-level menu, safe to send to the renderer. The definitions stay in main. */
export interface MenuItemDesc {
  readonly id: string;
  readonly type: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
  readonly label: string;
  readonly accelerator: string | null;
  readonly enabled: boolean;
  readonly checked: boolean;
  readonly submenu: readonly MenuItemDesc[];
}

export interface MenuDesc {
  readonly id: string;
  readonly label: string;
  readonly items: readonly MenuItemDesc[];
}
