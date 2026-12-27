import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ContentHash } from '../../core/types/primitives';
import type { ResolvedRuleBundle } from '../../core/types/rules';
import { materializeClaudeRules } from '../../adapters/claude-code/rules';
import { materializeCursorRules } from '../../adapters/cursor-cli/rules';
import { parseCall } from '../mcp/schemas';
import { REDACTED } from '../log/redactor';
import { createSkillStore, japanStamp, SKILL_BODY_MAX, SKILL_DESCRIPTION_MAX, SKILL_MAX, type SkillChange, type SkillStore } from './skill-store';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-skills-'));
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
let n = 0;
const NOW = '2026-12-13T15:00:00.000Z'; // 2026-12-14 00:00:00 JST
const chat = { id: 'chat-1', title: 'ボタンの色' };
const change = (what: string, why = 'ユーザーの依頼'): SkillChange => ({ what, why, chat });

function vault(): { root: string; store: SkillStore } {
  const root = path.join(tmp, String(++n));
  return { root, store: createSkillStore({ root, now: () => NOW }) };
}

const emptyBundle: ResolvedRuleBundle = {
  sources: [], rules: [], directives: [{ kind: 'explanation-block', formatVersion: 1, depth: 'brief' }], hash: 'empty' as ContentHash,
};

describe('skill vault', () => {
  it('formats Japan time with the clock time', () => {
    expect(japanStamp(NOW)).toEqual({ text: '2026-12-14 00:00:00 JST', file: '20261214-000000' });
    expect(japanStamp('2026-12-13T15:30:45.000Z').text).toBe('2026-12-14 00:30:45 JST');
  });

  it('an empty vault is the same bundle as before, and a missing folder is empty too', () => {
    const { store } = vault();
    expect(store.bundle()).toEqual(emptyBundle);
    expect(store.list()).toEqual([]);
    expect(store.read('missing')).toBeNull();
    expect(store.history('missing')).toBeNull();
  });

  it('creates SKILL.md, a one-line changelog and an empty history folder, and refuses a duplicate', () => {
    const { root, store } = vault();
    const made = store.create({ name: 'make-note', description: 'say "hi": there', body: 'line one\nline two' }, change('最初の版', 'ONLY-IN-CHANGELOG'));
    expect(made).toEqual({ ok: true });
    const dir = path.join(root, 'make-note');
    expect(fs.readdirSync(path.join(dir, 'history'))).toEqual([]);
    const skill = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    expect(skill).toContain('name: make-note');
    expect(skill).toContain('say \\"hi\\": there');
    expect(store.read('make-note')).toEqual({ name: 'make-note', description: 'say "hi": there', body: 'line one\nline two' });
    const log = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
    expect(log).toBe('2026-12-14 00:00:00 JST | 作成 | 最初の版 | ONLY-IN-CHANGELOG | ボタンの色 (chat-1)\n');
    expect(store.create({ name: 'make-note', description: 'x', body: 'y' }, change('again'))).toEqual({ ok: false, error: 'exists' });
    expect(store.create({ name: 'CON', description: 'x', body: 'y' }, change('x'))).toEqual({ ok: false, error: 'invalid-name' });
    expect(store.create({ name: 'a'.repeat(64), description: 'x', body: 'y' }, change('x'))).toEqual({ ok: false, error: 'invalid-name' });
    expect(store.create({ name: `${'a'.repeat(62)}b`, description: 'x', body: 'y' }, change('x')).ok).toBe(true);
  });

  it('refuses a body over 4,000 characters or a description over 200, and strips secrets before writing', () => {
    const { root, store } = vault();
    const key = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv';
    expect(store.create({ name: 'too-long', description: 'd', body: 'あ'.repeat(SKILL_BODY_MAX + 1) }, change('x'))).toEqual({ ok: false, error: 'body-too-long' });
    expect(store.create({ name: 'too-long', description: 'p'.repeat(SKILL_DESCRIPTION_MAX + 1), body: 'ok' }, change('x'))).toEqual({ ok: false, error: 'description-too-long' });
    expect(fs.existsSync(path.join(root, 'too-long'))).toBe(false);
    expect(store.create({ name: 'with-secret', description: 'plain', body: `keep ${key} here` }, change(key, 'why')).ok).toBe(true);
    const dir = path.join(root, 'with-secret');
    const onDisk = ['SKILL.md', 'CHANGELOG.md'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    expect(onDisk).not.toContain(key);
    expect(onDisk).toContain(REDACTED);
    expect(store.create({ name: 'exact', description: 'd'.repeat(SKILL_DESCRIPTION_MAX), body: 'あ'.repeat(SKILL_BODY_MAX) }, change('x')).ok).toBe(true);
  });

  it('stops at 50 skills', () => {
    const { store } = vault();
    for (let i = 0; i < SKILL_MAX; i++) {
      expect(store.create({ name: `s${String(i).padStart(2, '0')}`, description: 'd', body: 'b' }, change('x')).ok).toBe(true);
    }
    expect(store.create({ name: 'overflow', description: 'd', body: 'b' }, change('x'))).toEqual({ ok: false, error: 'too-many' });
  });

  it('update saves the previous SKILL.md, appends one changelog line, then writes; the bundle hash follows the text', () => {
    const { root, store } = vault();
    store.create({ name: 'make-note', description: 'first', body: 'ONLY-IN-HISTORY' }, change('作成した'));
    const before = fs.readFileSync(path.join(root, 'make-note', 'SKILL.md'));
    const hash1 = store.bundle().hash;
    expect(store.update('make-note', { description: 'second', body: 'current body' }, change('本文を差し替えた', '短くするため'))).toEqual({ ok: true });
    const history = fs.readdirSync(path.join(root, 'make-note', 'history'));
    expect(history).toEqual(['20261214-000000-001.md']);
    expect(fs.readFileSync(path.join(root, 'make-note', 'history', history[0]!))).toEqual(before);
    const lines = fs.readFileSync(path.join(root, 'make-note', 'CHANGELOG.md'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe('2026-12-14 00:00:00 JST | 更新 | 本文を差し替えた | 短くするため | ボタンの色 (chat-1)');
    expect(store.read('make-note')?.body).toBe('current body');
    expect(store.bundle().hash).not.toBe(hash1);
    expect(store.bundle().hash).not.toBe('empty');
    const bundle = store.bundle();
    expect(bundle.directives).toEqual(emptyBundle.directives);
    expect(bundle.rules).toEqual([{ kind: 'skill', id: 'skill-make-note', name: 'make-note', description: 'second', body: 'current body', files: [] }]);
    const packed = JSON.stringify(bundle);
    expect(packed).not.toContain('ONLY-IN-HISTORY');
    expect(packed).not.toContain('本文を差し替えた');
    const claude = materializeClaudeRules(bundle);
    const cursor = materializeCursorRules(bundle);
    const delivered = [...claude.files, ...cursor.files].map((f) => f.content).join('\n');
    expect(delivered).toContain('current body');
    expect(delivered).not.toContain('ONLY-IN-HISTORY');
    expect(delivered).not.toContain('本文を差し替えた');
    expect(claude.files.map((f) => f.path)).toContain('.claude/skills/labeo-make-note/SKILL.md');
    expect(cursor.files.map((f) => f.path)).toContain('.labeo/skills/make-note/SKILL.md');
    expect(cursor.files.find((f) => f.path.endsWith('labeo-rules.mdc'))?.content).toContain('labeo_restore_skill');
    expect(cursor.files.map((f) => f.path)).toContain('.labeo/guides/design.md');
    expect(cursor.files.find((f) => f.path.endsWith('labeo-rules.mdc'))?.content).toContain('Walk parent directories');
    expect(store.update('nope', { description: 'd', body: 'b' }, change('x'))).toEqual({ ok: false, error: 'not-found' });
  });

  it('restore keeps the current text in history, writes the snapshot back, and records who asked', () => {
    const { root, store } = vault();
    store.create({ name: 'make-note', description: 'first', body: 'version one' }, change('作成した'));
    store.update('make-note', { description: 'second', body: 'version two' }, change('更新した'));
    const listed = store.history('make-note');
    expect(listed?.versions).toEqual([{ name: '20261214-000000-001.md', at: '2026-12-14 00:00:00 JST' }]);
    expect(listed?.changelog).toContain('更新');
    expect(listed?.changelog).not.toContain('version one');
    expect(store.restore('make-note', '../20261214-000000-001.md', chat)).toEqual({ ok: false, error: 'invalid-version' });
    expect(store.restore('make-note', '..\\..\\SKILL.md', chat)).toEqual({ ok: false, error: 'invalid-version' });
    expect(store.restore('make-note', '20261214-000000-001.md/../../x.md', chat)).toEqual({ ok: false, error: 'invalid-version' });
    expect(store.restore('make-note', '20261214-000000-009.md', chat)).toEqual({ ok: false, error: 'version-not-found' });
    expect(store.restore('make-note', '20261214-000000-001.md', chat)).toEqual({ ok: true });
    expect(store.read('make-note')).toEqual({ name: 'make-note', description: 'first', body: 'version one' });
    expect(fs.readdirSync(path.join(root, 'make-note', 'history')).sort()).toEqual(['20261214-000000-001.md', '20261214-000000-002.md']);
    expect(fs.readFileSync(path.join(root, 'make-note', 'history', '20261214-000000-002.md'), 'utf8')).toContain('version two');
    const last = fs.readFileSync(path.join(root, 'make-note', 'CHANGELOG.md'), 'utf8').trim().split('\n').at(-1);
    expect(last).toBe('2026-12-14 00:00:00 JST | 復元（20261214-000000-001.md へ、ユーザーの依頼で） | ボタンの色 (chat-1)');
    expect(fs.readFileSync(path.join(root, 'make-note', 'history', '20261214-000000-001.md'), 'utf8')).toContain('version one');
  });

  it('refuses a version name that is not a history file, including in the MCP schema', () => {
    expect(parseCall('labeo_skill_history', { name: 'Make' }).ok).toBe(false);
    expect(parseCall('labeo_skill_history', { name: 'make-note' })).toEqual({ ok: true, call: { tool: 'labeo_skill_history', input: { name: 'make-note' } } });
    expect(parseCall('labeo_restore_skill', { name: 'make-note', version: '../secret.md' }).ok).toBe(false);
    expect(parseCall('labeo_restore_skill', { name: 'make-note', version: 'C:\\skills\\x.md' }).ok).toBe(false);
    expect(parseCall('labeo_restore_skill', { name: 'make-note', version: '20261214-000000-001.md' })).toEqual({
      ok: true, call: { tool: 'labeo_restore_skill', input: { name: 'make-note', version: '20261214-000000-001.md' } },
    });
  });
});
