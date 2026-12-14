// Files listed in the sidebar. A chat message asks the agent to edit these paths in the project folder.
import { safeProjectPath } from '../../../shared/chat-files';

export interface ScratchFile {
  readonly id: string;
  readonly name: string;
}

export interface ScratchDesk {
  readonly files: readonly ScratchFile[];
  readonly activeId: string | null;
}

/** Adds opened project paths. A path already listed is selected again, not duplicated. */
export function openProjectFiles(desk: ScratchDesk, paths: readonly string[]): ScratchDesk {
  let files = desk.files;
  let activeId = desk.activeId;
  for (const raw of paths) {
    const name = safeProjectPath(raw);
    if (!name) continue;
    const existing = files.find((f) => f.name === name);
    if (existing) { activeId = existing.id; continue; }
    const id = `file-${files.length + 1}-${name}`;
    files = [...files, { id, name }];
    activeId = id;
  }
  return { files, activeId };
}

/** Closing the open file selects the one that takes its place, or the one above it. */
export function closeScratchFile(desk: ScratchDesk, id: string): ScratchDesk {
  const idx = desk.files.findIndex((f) => f.id === id);
  const files = desk.files.filter((f) => f.id !== id);
  if (desk.activeId !== id) return { files, activeId: desk.activeId };
  const neighbor = files[idx] ?? files[idx - 1] ?? null;
  return { files, activeId: neighbor?.id ?? null };
}

export function patchScratchFile(desk: ScratchDesk, id: string, name: string): ScratchDesk {
  return { ...desk, files: desk.files.map((f) => (f.id === id ? { ...f, name } : f)) };
}

/** The project root is stored as ".". The rail shows the folder's own name. */
export function folderRailLabel(name: string, projectFolderName: string): string {
  return name === '.' ? projectFolderName : name;
}

export interface SavedFolders {
  readonly paths: readonly string[];
  readonly active: string | null;
}

/** The sidebar list as stored with the project: paths, and which one is selected. */
export function savedFolders(desk: ScratchDesk): SavedFolders {
  const active = desk.files.find((f) => f.id === desk.activeId)?.name ?? null;
  return { paths: desk.files.map((f) => f.name), active };
}

/** Rebuilds the sidebar list from what was saved. An unknown selection falls back to the last path. */
export function deskFromSaved(saved: SavedFolders | null | undefined): ScratchDesk {
  if (!saved) return { files: [], activeId: null };
  const desk = openProjectFiles({ files: [], activeId: null }, saved.paths);
  const hit = saved.active ? desk.files.find((f) => f.name === saved.active) : undefined;
  return hit ? { ...desk, activeId: hit.id } : desk;
}

export function sameFolders(a: SavedFolders | undefined, b: SavedFolders): boolean {
  if (!a) return b.paths.length === 0 && b.active === null;
  return a.active === b.active && a.paths.length === b.paths.length && a.paths.every((p, i) => p === b.paths[i]);
}

/** The selected file first, then the rest, so the chat changes the one you are looking at before the others. */
export function targetFileNames(desk: ScratchDesk): readonly string[] {
  const active = desk.files.find((f) => f.id === desk.activeId);
  const rest = desk.files.filter((f) => f.id !== active?.id);
  return [...(active ? [active] : []), ...rest].map((f) => f.name);
}
