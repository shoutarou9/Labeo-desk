import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Redactor, REDACTED } from './redactor';
import { createFileLogger } from './logger';

describe('Redactor', () => {
  it('removes registered values and known key shapes', () => {
    const r = new Redactor();
    r.register('my-pasted-key-value');
    const mcpToken = 'a'.repeat(24) + 'b'.repeat(24);
    const samples = [
      'key=my-pasted-key-value',
      'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv',
      'OPENAI sk-proj-AbCdEfGhIjKlMnOpQrStUvWx',
      'cursor key_0123456789abcdef0123456789abcdef',
      'Authorization: Bearer abcdefghijklmnop.qrstuv',
      `token ${mcpToken}`,
      'jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4',
    ];
    for (const s of samples) expect(r.redact(s), s).toContain(REDACTED);
    expect(r.redact('my-pasted-key-value')).toBe(REDACTED);
  });
  it('keeps ordinary text, paths and git SHAs', () => {
    const r = new Redactor();
    const sha = '0123456789abcdef0123456789abcdef01234567';
    expect(r.redact(`merged ${sha} into main at C:\\Users\\x\\repo`)).toBe(`merged ${sha} into main at C:\\Users\\x\\repo`);
  });
});

describe('file logger', () => {
  it('redacts whole lines, including nested data and error messages', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labeo-log-'));
    const r = new Redactor();
    const secret = 'super-secret-value-42';
    r.register(secret);
    const log = createFileLogger({ dir, redactor: r }).child('test');
    log.info('spawning', { env: { ANTHROPIC_API_KEY: secret }, argv: ['--x'] });
    log.error('failed', { error: new Error(`auth failed for ${secret}`) });
    const text = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    expect(text).not.toContain(secret);
    expect(text.split('\n').filter(Boolean)).toHaveLength(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
