import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import type { RunId } from '../../core/types/primitives';

/**
 * The transport half of the Labeo MCP gateway (docs/05 "Transport and lifecycle"): one named pipe per run, and a
 * random token the relay must present as its first line. M5 puts the MCP protocol on the accepted streams.
 *
 * Access: Node creates the pipe with Windows' default DACL, which also gives Everyone and Anonymous *read* access.
 * With `lockdown` (M5), `labeo-supervisor.exe pipe-lockdown` replaces it with "this user and SYSTEM only" before the
 * endpoint is handed out; if that fails the pipe is closed and `openRunPipe` throws (fail closed).
 */
export interface RunPipe {
  readonly pipeName: string;
  /** For the relay's environment only. Never put in argv or logs. */
  readonly env: { readonly LABEO_MCP_PIPE: string; readonly LABEO_MCP_TOKEN: string };
  readonly token: string;
  /** `closedEarly`: connections that closed without a handshake (the lockdown helper itself, probes). */
  readonly stats: { accepted: number; rejected: number; closedEarly: number };
  /** Revoke at the run's terminal state: closes the server and every open session. */
  close(): Promise<void>;
}

const HANDSHAKE_LIMIT = 512;

export async function openRunPipe(opts: { readonly runId: RunId; readonly onSession: (stream: Duplex) => void; readonly handshakeTimeoutMs?: number; readonly lockdown?: { readonly supervisorExe: string } }): Promise<RunPipe> {
  const token = crypto.randomBytes(24).toString('hex');
  const expected = Buffer.from(token);
  const pipeName = `\\\\.\\pipe\\labeo-${opts.runId}-${crypto.randomBytes(6).toString('hex')}`;
  const sockets = new Set<net.Socket>();
  const stats = { accepted: 0, rejected: 0, closedEarly: 0 };
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));
    let buf = Buffer.alloc(0);
    const reject = () => { stats.rejected++; sock.destroy(); };
    const timer = setTimeout(reject, opts.handshakeTimeoutMs ?? 5000);
    let handshaken = false;
    sock.once('close', () => { if (!handshaken && buf.length === 0) { clearTimeout(timer); stats.closedEarly++; } });
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(0x0a);
      if (nl < 0) { if (buf.length > HANDSHAKE_LIMIT) { clearTimeout(timer); sock.off('data', onData); reject(); } return; }
      clearTimeout(timer);
      handshaken = true;
      sock.off('data', onData);
      let presented = '';
      try { const h = JSON.parse(buf.subarray(0, nl).toString('utf8')) as { labeoRelay?: unknown; token?: unknown }; if (h.labeoRelay === 1 && typeof h.token === 'string') presented = h.token; } catch { /* malformed */ }
      const got = Buffer.from(presented);
      if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) { reject(); return; }
      stats.accepted++;
      const rest = buf.subarray(nl + 1);
      if (rest.length > 0) sock.unshift(rest);
      opts.onSession(sock);
    };
    sock.on('data', onData);
    sock.on('error', () => {});
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(pipeName, () => resolve()); });
  const closeAll = () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); });
  if (opts.lockdown) {
    try {
      await new Promise<void>((resolve, reject) => execFile(opts.lockdown!.supervisorExe, ['pipe-lockdown', pipeName], { windowsHide: true, timeout: 15_000 }, (e) => (e ? reject(e) : resolve())));
    } catch (e) {
      await closeAll();
      throw new Error(`could not restrict the run pipe to this user: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    }
  }
  return {
    pipeName,
    token,
    env: { LABEO_MCP_PIPE: pipeName, LABEO_MCP_TOKEN: token },
    stats,
    close: closeAll,
  };
}
