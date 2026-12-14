import { describe, expect, it } from 'vitest';
import { safeProjectPath, withTargetFiles } from './chat-files';

describe('chat file targets', () => {
  it('keeps a relative project path and drops anything that leaves the folder', () => {
    expect(safeProjectPath('src/Button.tsx')).toBe('src/Button.tsx');
    expect(safeProjectPath('.\\src\\a.ts')).toBe('src/a.ts');
    expect(safeProjectPath('../secret')).toBeNull();
    expect(safeProjectPath('C:/windows/x')).toBeNull();
    expect(safeProjectPath('/etc/passwd')).toBeNull();
    expect(safeProjectPath('a//b')).toBeNull();
  });

  it('appends the safe paths to the message and leaves a message with no files unchanged', () => {
    expect(withTargetFiles('色を変えて', [])).toBe('色を変えて');
    expect(withTargetFiles('色を変えて', ['src/Button.tsx', '../x', 'src/Button.tsx', 'src/button.css'])).toBe(
      '色を変えて\n\nChange files inside these project folders:\n- src/Button.tsx\n- src/button.css',
    );
  });
});
