// "View usage" (Settings → Agents, and the note on a turn that hit a usage limit): main opens only the agent's https
// usage page. The renderer never sends a URL.
import { describe, expect, it } from 'vitest';
import { buildHandlers, type UiPorts } from './ipc-handlers';

const PAGES: Record<string, string> = {
  'cursor-cli': 'https://cursor.com/dashboard?tab=usage',
  'claude-code': 'https://claude.ai/settings/usage',
};

function handlers() {
  const opened: string[] = [];
  const ui = { openExternal: async (url: string) => { opened.push(url); return true; } } as unknown as UiPorts;
  const services = { agentPanel: { usagePage: (id: string) => Object.prototype.hasOwnProperty.call(PAGES, id) ? PAGES[id]! : null } } as never;
  return { h: buildHandlers(services, ui), opened };
}

describe('agents:open-usage', () => {
  it('opens the official usage page for Cursor and for Claude Code', async () => {
    const { h, opened } = handlers();
    expect(await h['agents:open-usage']({ agentId: 'cursor-cli' })).toBe(true);
    expect(await h['agents:open-usage']({ agentId: 'claude-code' })).toBe(true);
    expect(opened).toEqual(['https://cursor.com/dashboard?tab=usage', 'https://claude.ai/settings/usage']);
  });

  it('opens nothing for an unknown agent or a prototype key', async () => {
    const { h, opened } = handlers();
    expect(await h['agents:open-usage']({ agentId: 'other' })).toBe(false);
    expect(await h['agents:open-usage']({ agentId: 'constructor' })).toBe(false);
    expect(opened).toEqual([]);
  });

  it('every allowlisted page is https', () => {
    for (const url of Object.values(PAGES)) expect(url.startsWith('https://')).toBe(true);
  });
});
