/** JSON-RPC over app-server stdout lines. Responses settle `request`; everything else is a server message. */

export type Json = Record<string, unknown>;

export function asObj(v: unknown): Json | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
}

export class RpcError extends Error {
  readonly code: number;
  constructor(error: unknown) {
    const o = asObj(error);
    super(typeof o?.message === 'string' ? o.message : 'codex json-rpc error');
    this.name = 'RpcError';
    this.code = typeof o?.code === 'number' ? o.code : 0;
  }
}

export function methodMissing(e: unknown): boolean {
  return e instanceof RpcError && (e.code === -32601 || /method not found|unknown method/i.test(e.message));
}

export class LineRpc {
  private next = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(private readonly writeLine: (line: string) => Promise<void>) {}

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.next++;
    const p = new Promise<unknown>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    return this.send({ method, id, params }).then(() => p);
  }

  notify(method: string, params?: unknown): Promise<void> {
    return this.send(params === undefined ? { method } : { method, params });
  }

  respond(id: unknown, result: unknown): Promise<void> {
    return this.send({ id, result });
  }

  fail(id: unknown, message: string): Promise<void> {
    return this.send({ id, error: { code: -32601, message } });
  }

  /** False when `line` is not a JSON object. */
  handle(line: string, onMessage: (msg: Json) => void): boolean {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { return false; }
    const o = asObj(msg);
    if (!o) return false;
    if ('id' in o && !('method' in o)) {
      const p = this.pending.get(Number(o.id));
      if (p) {
        this.pending.delete(Number(o.id));
        if (o.error != null) p.reject(new RpcError(o.error));
        else p.resolve(o.result);
      }
      return true;
    }
    onMessage(o);
    return true;
  }

  rejectAll(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  private send(msg: unknown): Promise<void> {
    return this.writeLine(`${JSON.stringify(msg)}\n`);
  }
}
