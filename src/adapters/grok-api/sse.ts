/** One accumulated xAI / OpenAI chat-completions SSE stream. */
export interface ToolCallAcc { id: string; name: string; arguments: string }

export interface SseAcc {
  text: string;
  tools: ToolCallAcc[];
  finish: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
  error: string | null;
}

export function emptyAcc(): SseAcc {
  return { text: '', tools: [], finish: null, usage: null, error: null };
}

/** Pulls complete SSE events out of a byte buffer. `rest` is the unfinished tail. */
export function takeSseEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  let rest = buffer.replace(/\r\n/g, '\n');
  for (;;) {
    const i = rest.indexOf('\n\n');
    if (i < 0) break;
    const block = rest.slice(0, i);
    rest = rest.slice(i + 2);
    const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (data) events.push(data);
  }
  return { events, rest };
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Applies one `data:` payload. Returns the new assistant text, if any. */
export function applySseData(acc: SseAcc, data: string): string {
  if (data.trim() === '[DONE]') return '';
  let j: unknown;
  try { j = JSON.parse(data); } catch { return ''; }
  if (!j || typeof j !== 'object') return '';
  const o = j as { choices?: unknown; usage?: unknown; error?: unknown };
  if (o.error) {
    const e = o.error;
    acc.error = typeof e === 'string' ? e : e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : 'stream error';
  }
  const usage = o.usage && typeof o.usage === 'object' ? o.usage as { prompt_tokens?: unknown; completion_tokens?: unknown; input_tokens?: unknown; output_tokens?: unknown } : null;
  if (usage) {
    const input = num(usage.prompt_tokens ?? usage.input_tokens);
    const output = num(usage.completion_tokens ?? usage.output_tokens);
    if (input !== null || output !== null) acc.usage = { inputTokens: input ?? 0, outputTokens: output ?? 0 };
  }
  const choice = Array.isArray(o.choices) ? o.choices[0] : null;
  if (!choice || typeof choice !== 'object') return '';
  const c = choice as { delta?: unknown; finish_reason?: unknown; message?: unknown };
  if (typeof c.finish_reason === 'string') acc.finish = c.finish_reason;
  const delta = (c.delta && typeof c.delta === 'object' ? c.delta : c.message && typeof c.message === 'object' ? c.message : null) as { content?: unknown; tool_calls?: unknown } | null;
  if (!delta) return '';
  let text = '';
  if (typeof delta.content === 'string' && delta.content) {
    acc.text += delta.content;
    text = delta.content;
  }
  if (Array.isArray(delta.tool_calls)) {
    for (const raw of delta.tool_calls) {
      if (!raw || typeof raw !== 'object') continue;
      const t = raw as { index?: unknown; id?: unknown; function?: unknown };
      const index = typeof t.index === 'number' ? t.index : acc.tools.length;
      while (acc.tools.length <= index) acc.tools.push({ id: '', name: '', arguments: '' });
      const slot = acc.tools[index]!;
      if (typeof t.id === 'string' && t.id) slot.id = t.id;
      const fn = t.function && typeof t.function === 'object' ? t.function as { name?: unknown; arguments?: unknown } : null;
      if (fn && typeof fn.name === 'string' && fn.name) slot.name = fn.name;
      if (fn && typeof fn.arguments === 'string') slot.arguments += fn.arguments;
    }
  }
  return text;
}

export function finishToolCalls(acc: SseAcc): void {
  acc.tools.forEach((t, i) => { if (!t.id) t.id = `call_${i}`; });
}

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

/** Reads an SSE body, calling `onText` for each content delta. Aborts with `AbortError`. */
export async function consumeSse(stream: ReadableStream<Uint8Array>, signal: AbortSignal, onText: (delta: string) => void): Promise<SseAcc> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  const acc = emptyAcc();
  let buf = '';
  const stop = () => { void reader.cancel().catch(() => {}); };
  if (signal.aborted) { stop(); throw abortError(); }
  signal.addEventListener('abort', stop, { once: true });
  const apply = (data: string) => {
    const delta = applySseData(acc, data);
    if (delta && !signal.aborted) onText(delta);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const taken = takeSseEvents(buf);
      buf = taken.rest;
      for (const data of taken.events) apply(data);
    }
    buf += dec.decode();
    if (buf.trim()) for (const data of takeSseEvents(`${buf}\n\n`).events) apply(data);
    if (signal.aborted) throw abortError();
    finishToolCalls(acc);
    return acc;
  } catch (e) {
    if (signal.aborted) throw abortError();
    throw e;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
