// Claude Code: attachments go to the Agent SDK as Messages API content blocks on the first user message.
import { describe, expect, it } from 'vitest';
import { claudeContentBlocks } from './claude-adapter';

describe('claude attachments as content blocks', () => {
  const files: Record<string, Buffer> = {
    'C:\\r\\attachments\\shot.png': Buffer.from([1, 2, 3]),
    'C:\\r\\attachments\\notes.md': Buffer.from('# notes', 'utf8'),
    'C:\\r\\attachments\\spec.pdf': Buffer.from('%PDF-1.7', 'utf8'),
  };
  const read = (p: string) => { const b = files[p]; if (!b) throw new Error('ENOENT'); return b; };

  it('images → image blocks, text files → named text blocks, PDFs → document blocks, then the message', () => {
    const blocks = claudeContentBlocks('What is in these?', [
      { name: 'shot.png', kind: 'image', mime: 'image/png', absPath: 'C:\\r\\attachments\\shot.png' },
      { name: 'notes.md', kind: 'text', mime: 'text/markdown', absPath: 'C:\\r\\attachments\\notes.md' },
      { name: 'spec.pdf', kind: 'pdf', mime: 'application/pdf', absPath: 'C:\\r\\attachments\\spec.pdf' },
    ], read);
    expect(blocks).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from([1, 2, 3]).toString('base64') } },
      { type: 'text', text: '<attached_file name="notes.md">\n# notes\n</attached_file>' },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from('%PDF-1.7').toString('base64') }, title: 'spec.pdf' },
      { type: 'text', text: 'What is in these?' },
    ]);
  });

  it('a file that cannot be read is named instead of failing the run', () => {
    const blocks = claudeContentBlocks('hi', [{ name: 'gone.txt', kind: 'text', mime: 'text/plain', absPath: 'C:\\nope' }], read);
    expect(blocks).toEqual([{ type: 'text', text: '[Attached file gone.txt could not be read.]' }, { type: 'text', text: 'hi' }]);
  });
});
