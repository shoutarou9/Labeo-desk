// Typed calls into main. A failed call (invalid request, internal error) throws, so screens show their error state.
import type { Channel, RequestOf, Responses } from '../shared/ipc/contract';

export class IpcError extends Error {}

export async function call<C extends Channel>(channel: C, req: RequestOf<C>): Promise<Responses[C]> {
  const r = await window.labeo.invoke(channel, req);
  if (!r.ok) throw new IpcError(r.error.kind);
  return r.value;
}
