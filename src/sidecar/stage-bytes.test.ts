import { describe, expect, it } from 'vitest';
import { stageRequest } from './index';

describe('stageRequest', () => {
  it('turns base64 bytes into a Uint8Array and leaves anything else for dispatch', () => {
    const ok = stageRequest('attachments:stage', { name: 'a.txt', mime: 'text/plain', bytes: Buffer.from('hi').toString('base64'), already: 0 });
    expect((ok as { bytes: Uint8Array }).bytes).toEqual(new Uint8Array(Buffer.from('hi')));
    const bad = stageRequest('attachments:stage', { bytes: '!!!!' });
    expect((bad as { bytes: unknown }).bytes).toBe('!!!!');
    const num = stageRequest('attachments:stage', { bytes: 1 });
    expect((num as { bytes: unknown }).bytes).toBe(1);
    expect(stageRequest('projects:list', { bytes: 'YQ==' })).toEqual({ bytes: 'YQ==' });
  });
});