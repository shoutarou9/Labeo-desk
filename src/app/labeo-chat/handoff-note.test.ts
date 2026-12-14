import { describe, expect, it } from 'vitest';
import { buildHandoffNote, type HandoffNoteTurn } from './handoff-note';

const turn = (over: Partial<HandoffNoteTurn> & Pick<HandoffNoteTurn, 'agentName'>): HandoffNoteTurn => ({
  userText: '依頼',
  explain: null,
  reply: '',
  files: [],
  ended: 'done',
  ...over,
});

describe('buildHandoffNote', () => {
  it('keeps the first two sentences and lists newer turns first', () => {
    const note = buildHandoffNote({
      firstUser: '色を直す。枠線は残す。影は後で。',
      turns: [
        turn({ agentName: 'Cursor', explain: { what: 'older change', why: 'old reason', steps: ['a'], watchOut: 'old caution' }, files: ['src/old.ts'], reply: 'old reply' }),
        turn({ agentName: 'Claude', explain: { what: 'newer change', why: null, steps: [], watchOut: null }, files: ['src/old.ts', 'src/new.ts'], reply: 'new reply', ended: 'waiting' }),
      ],
    });
    expect(note).toContain('Goal\n色を直す。枠線は残す。');
    expect(note).not.toContain('影は後で');
    expect(note.indexOf('Claude: newer change')).toBeLessThan(note.indexOf('Cursor: older change'));
    expect(note).toContain('Decisions and reasons\n- Cursor: old reason');
    expect(note).not.toContain('null');
    expect(note).toContain('Open items and cautions\n- old caution\n- The last turn is waiting for an answer.');
    expect(note).toContain('Files touched\n- src/old.ts\n- src/new.ts');
    expect(note).not.toContain('src/old.ts\n- src/old.ts');
  });

  it('uses the start of the reply when there is no explain card, and says when the last turn failed', () => {
    const reply = `${'あ'.repeat(90)}終わり`;
    const note = buildHandoffNote({
      firstUser: '直して',
      turns: [turn({ agentName: 'Cursor', reply, ended: 'failed' })],
    });
    expect(note).toContain(`Cursor: ${'あ'.repeat(79)}…`);
    expect(note).not.toContain('終わり');
    expect(note).toContain('- The last turn failed.');
    expect(note).not.toContain('waiting for an answer');
  });

  it('drops older turns first and still keeps the goal, the newest done line, and open items', () => {
    const turns = Array.from({ length: 12 }, (_, i) => turn({
      agentName: 'Cursor',
      explain: { what: `WHAT${i}${'x'.repeat(180)}`, why: `WHY${i}${'y'.repeat(80)}`, steps: [], watchOut: i === 11 ? 'WATCH-LAST' : `WATCH${i}` },
      files: [`file-${i}.ts`],
    }));
    const note = buildHandoffNote({ firstUser: 'Keep this goal. Drop the rest. Not this third.', turns });
    expect(note.length).toBeLessThanOrEqual(2_000);
    expect(note).toContain('Goal\nKeep this goal. Drop the rest.');
    expect(note).not.toContain('Not this third');
    expect(note).toContain('WHAT11');
    expect(note).toContain('WATCH-LAST');
    expect(note).not.toContain('WHAT0');
    expect(note).not.toContain('file-0.ts');
    expect(note).toContain('Open items and cautions');
  });

  it('keeps the start of a very long goal, and lists at most 20 files', () => {
    const long = buildHandoffNote({
      firstUser: `START${'あ'.repeat(4_000)}END`,
      turns: [turn({
        agentName: 'Claude',
        explain: { what: 'KEEP-DONE', why: null, steps: [], watchOut: 'KEEP-OPEN' },
        files: ['src/a.ts'],
        ended: 'failed',
      })],
    });
    expect(long.length).toBeLessThanOrEqual(2_000);
    expect(long.startsWith('Goal\nSTART')).toBe(true);
    expect(long).not.toContain('END');
    expect(long).toContain('Claude: KEEP-DONE');
    expect(long).toContain('KEEP-OPEN');
    expect(long).toContain('The last turn failed.');
    const files = Array.from({ length: 25 }, (_, i) => `f-${i}.ts`);
    const listed = buildHandoffNote({
      firstUser: '色を直す。',
      turns: [turn({ agentName: 'Claude', files, reply: 'done' })],
    });
    expect(listed).toContain('f-0.ts');
    expect(listed).toContain('f-19.ts');
    expect(listed).not.toContain('f-20.ts');
  });
});
