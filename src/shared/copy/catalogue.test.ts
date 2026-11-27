import { describe, expect, it } from 'vitest';
import { catalogues, t } from './catalogue';

describe('copy catalogue', () => {
  it('fills placeholders and falls back to English', () => {
    expect(t('project.added', { name: 'shop' })).toBe('Added shop.');
    expect(t('board.title', {}, 'xx')).toBe('Board');
  });
  it('follows the copy mechanics (docs/10 §3)', () => {
    const BUTTONS = new Set(['board.addProject', 'project.add', 'project.pickFolder', 'update.restart']);
    const sentences = (s: string) => s.split(/(?<=[.?])\s+/).filter(Boolean).length;
    for (const [locale, cat] of Object.entries(catalogues)) {
      for (const [group, entries] of Object.entries(cat)) {
        for (const [k, v] of Object.entries(entries as Record<string, string>)) {
          const where = `${locale}.${group}.${k}`;
          expect(v.trim().length, where).toBeGreaterThan(0);
          expect(v, `${where}: no emoji`).not.toMatch(/\p{Extended_Pictographic}/u);
          expect(v, `${where}: no condescension`).not.toMatch(/\b(simply|just|easy|obviously)\b/i);
          // At most one exclamation mark per screen, and only for a real win: none of these entries is a win.
          expect(v, `${where}: no exclamation mark`).not.toMatch(/!/);
          if (BUTTONS.has(`${group}.${k}`)) expect(v.split(/\s+/).length, `${where}: button ≤ 3 words`).toBeLessThanOrEqual(3);
          if (['failure', 'signInFailure', 'grantRejection'].includes(group)) expect(sentences(v), `${where}: error ≤ 2 sentences`).toBeLessThanOrEqual(2);
        }
      }
    }
  });
  it('has the follow-up composer text in every locale, and a known key never renders raw', () => {
    expect(t('ws.composerFollowUp')).toBe('Ask a follow-up…');
    expect(t('ws.composerFollowUp', {}, 'ja')).toBe('続けて質問…');
    for (const locale of Object.keys(catalogues)) {
      expect(t('ws.composerFollowUp', {}, locale)).not.toBe('ws.composerFollowUp');
      expect(t('ws.composerPlaceholder', {}, locale)).not.toBe('ws.composerPlaceholder');
      expect(t('ws.composerRunning', {}, locale)).toBe(t('ws.composerRunning')); // untranslated → English, not the key
    }
  });
});
