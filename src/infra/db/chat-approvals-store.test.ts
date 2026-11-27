import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from './database';
import { createChatApprovalsStore } from './chat-approvals-store';

const store = () => { const db = openDatabase(':memory:'); migrate(db); return createChatApprovalsStore(db); };

describe('chat approvals store', () => {
  it('mode: per chat, remembered per project, else the Settings default', () => {
    const s = store();
    expect(s.modeFor('t1', 'p1', 'auto-edit')).toBe('auto-edit');
    expect(s.modeFor('t1', 'p1', 'ask')).toBe('ask');
    s.setMode('t1', 'p1', 'ask');
    expect(s.modeFor('t1', 'p1', 'auto-edit')).toBe('ask');
    expect(s.modeFor('t2', 'p1', 'auto-edit')).toBe('ask'); // a new chat in p1 starts with p1's last pick
    expect(s.modeFor('t3', 'p2', 'auto-edit')).toBe('auto-edit');
    s.setMode('t2', 'p1', 'auto-edit');
    expect(s.modeFor('t1', 'p1', 'auto-edit')).toBe('ask'); // t1 keeps its own
  });
  it('pinMode: a new chat takes the Settings default over the project\'s old pick; other chats are untouched', () => {
    const s = store();
    s.setMode('old', 'p1', 'ask'); // a chat picked "Ask" with the old composer chip; p1 remembers it
    s.pinMode('new', 'auto-edit'); // main pins a new chat to the Settings default at creation
    expect(s.modeFor('new', 'p1', 'ask')).toBe('auto-edit');
    expect(s.modeFor('old', 'p1', 'auto-edit')).toBe('ask');
    expect(s.projectMode('p1')).toBe('ask');
  });
  it('"Allow for this chat" stores the prefix for that chat only, never a shell', () => {
    const s = store();
    expect(s.allowCommand('t1', 'npm run test')).toBe(true);
    expect(s.allowCommand('t1', 'npm run test')).toBe(true);
    expect(s.allowCommand('t1', 'bash -c "x"')).toBe(false);
    expect(s.commands('t1')).toEqual(['npm run test']);
    expect(s.commands('t2')).toEqual([]);
    s.removeTask('t1');
    expect(s.commands('t1')).toEqual([]);
  });
});
