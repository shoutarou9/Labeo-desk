/** Windows folder name rules for a new project (no path separators, no reserved device names). */
const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

export type ProjectNameError = 'empty' | 'invalid';

export function validateProjectName(raw: string): { ok: true; name: string } | { ok: false; error: ProjectNameError } {
  const name = raw.trim();
  if (!name) return { ok: false, error: 'empty' };
  // Refuse trailing dots/spaces on the entered name (Windows); do not silently strip them.
  if (/[\\/]/.test(name) || /[. ]$/.test(raw) || name === '.' || name === '..') return { ok: false, error: 'invalid' };
  if (RESERVED.has(name.toLowerCase()) || RESERVED.has(name.toLowerCase().split('.')[0] ?? '')) return { ok: false, error: 'invalid' };
  if (name.length > 100 || /[\0<>:"|?*\x00-\x1f]/.test(name)) return { ok: false, error: 'invalid' };
  return { ok: true, name };
}
