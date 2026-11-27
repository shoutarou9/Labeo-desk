// Throwaway stand-in for `labeo-supervisor.exe mcp-relay` (Phase 0 spike only).
// The agent starts this as an ordinary stdio MCP server. It connects to the per-run named pipe named in
// LABEO_MCP_PIPE, presents LABEO_MCP_TOKEN (both from env, never argv), then relays bytes both ways.
import net from 'node:net';

const pipe = process.env.LABEO_MCP_PIPE;
const token = process.env.LABEO_MCP_TOKEN;
if (!pipe || !token) {
  process.stderr.write('mcp-relay: LABEO_MCP_PIPE / LABEO_MCP_TOKEN missing from env\n');
  process.exit(2);
}
const sock = net.connect(pipe, () => {
  // Handshake line: the token plus our own argv and cwd, so the host can check the token is not in argv.
  sock.write(JSON.stringify({ token, argv: process.argv, cwd: process.cwd(), pid: process.pid, ppid: process.ppid }) + '\n');
  process.stdin.pipe(sock);
  sock.pipe(process.stdout);
});
sock.on('error', (e) => { process.stderr.write(`mcp-relay: ${e.message}\n`); process.exit(3); });
sock.on('close', () => process.exit(0));
process.stdin.on('end', () => sock.end());
