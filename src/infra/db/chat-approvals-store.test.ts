import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from './database';
import { createChatApprovalsStore } from './chat-approvals-store';

const fresh = () => { const db = openDatabase(':memory:'); migrate(db); return db; };
const store = () => createChatApprovalsStore(fresh());

describe('chat approvals store', () => {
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
