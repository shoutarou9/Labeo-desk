import { describe, expect, it } from 'vitest';
import { closeScratchFile, deskFromSaved, folderRailLabel, openProjectFiles, patchScratchFile, savedFolders, targetFileNames, type ScratchDesk } from './scratch-files';

const empty: ScratchDesk = { files: [], activeId: null };

describe('sidebar file targets', () => {
  it('opens project paths, skips a duplicate, and drops a path outside the folder', () => {
    const opened = openProjectFiles(empty, ['src/Button.tsx', '../secret', 'src/button.css', 'src/Button.tsx']);
    expect(opened.files.map((f) => f.name)).toEqual(['src/Button.tsx', 'src/button.css']);
    expect(opened.activeId).toBe(opened.files[0]?.id);
  });

  it('puts the selected file first', () => {
    const desk = openProjectFiles(empty, ['src/Button.tsx', 'src/button.css']);
    expect(targetFileNames(desk)).toEqual(['src/button.css', 'src/Button.tsx']);
    const first = desk.files[0]!;
    expect(targetFileNames({ ...desk, activeId: first.id })).toEqual(['src/Button.tsx', 'src/button.css']);
    expect(patchScratchFile(desk, first.id, 'src/App.tsx').files[0]?.name).toBe('src/App.tsx');
  });

  it('remembers the opened folders and which one is selected', () => {
    const desk = openProjectFiles(empty, ['src', 'docs']);
    const saved = savedFolders(desk);
    expect(saved.paths).toEqual(['src', 'docs']);
    const back = deskFromSaved(saved);
    expect(back.files.map((f) => f.name)).toEqual(['src', 'docs']);
    expect(back.files.find((f) => f.id === back.activeId)?.name).toBe('docs');
    expect(deskFromSaved(undefined).files).toEqual([]);
  });

  it('shows the project folder name when the opened folder is the project itself', () => {
    expect(folderRailLabel('.', 'Labeo')).toBe('Labeo');
    expect(folderRailLabel('src/components', 'Labeo')).toBe('src/components');
  });

  it('closing the open file selects the neighbor', () => {
    const desk = openProjectFiles(empty, ['a.ts', 'b.ts']);
    const closed = closeScratchFile(desk, desk.files[1]!.id);
    expect(closed.files.map((f) => f.name)).toEqual(['a.ts']);
    expect(closed.activeId).toBe(closed.files[0]?.id);
  });
});