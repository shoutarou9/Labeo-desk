// Paths the chat asks an agent to change. Only a relative path inside the project is kept.
const MAX_FILES = 20;

export function safeProjectPath(raw: string): string | null {
  const p = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.length > 240 || /[\0\r\n]/.test(p)) return null;
  if (p === '.') return '.';
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return null;
  if (p.split('/').some((s) => s === '' || s === '.' || s === '..')) return null;
  return p;
}

/** The user's words, plus the sidebar folders the agent should change inside the project. */
export function withTargetFiles(text: string, files: readonly string[]): string {
  const paths: string[] = [];
  for (const f of files) {
    const p = safeProjectPath(f);
    if (!p || paths.includes(p)) continue;
    paths.push(p);
    if (paths.length === MAX_FILES) break;
  }
  if (paths.length === 0) return text;
  return `${text}\n\nChange files inside these project folders:\n${paths.map((p) => `- ${p === '.' ? 'the project folder' : p}`).join('\n')}`;
}
