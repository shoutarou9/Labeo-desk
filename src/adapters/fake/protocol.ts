/**
 * The scripted fake agent's wire protocol: JSON lines on stdout (agent → adapter) and stdin (adapter → agent).
 * The same protocol is spoken by the in-memory fake process of the contract harness (M1) and by the
 * `fake-agent` executable that M2 runs through the real supervisor.
 */
import type { PermissionAction } from '../../core/types/decision';

export type AgentLine =
  | { readonly t: 'session'; readonly ref: string }
  | { readonly t: 'text'; readonly text: string }
  | { readonly t: 'activity'; readonly label: string; readonly paths: readonly string[] }
  /** `labeoTool` set = a call to the Labeo MCP server, which the adapter answers itself (contract test 11). */
  | { readonly t: 'permission'; readonly id: string; readonly action: PermissionAction; readonly labeoTool?: string }
  | { readonly t: 'question'; readonly id: string; readonly text: string; readonly options: readonly string[] }
  | { readonly t: 'usage'; readonly input: number; readonly output: number }
  | { readonly t: 'result'; readonly outcome: 'completed' | 'asked-user' | 'cancelled' | 'error'; readonly final?: string; readonly question?: string; readonly category?: 'auth' | 'rate-limit' | 'unknown' };

export type AdapterLine =
  | { readonly t: 'answer'; readonly id: string; readonly allow: boolean; readonly remember: 'once' | 'task' | 'project'; readonly choice?: string }
  | { readonly t: 'interrupt' };

export const FAKE_EXECUTABLE = 'fake-agent';
