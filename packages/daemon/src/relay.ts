import { ensureDaemon } from './launch';

type Message = {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: { requestId?: string | number; name?: string };
  result?: { protocolVersion?: unknown };
};

const log = (msg: string) => console.error(`pinpoint: ${msg}`);

/** JSON-RPC messages in a Streamable HTTP response: plain JSON (one or a batch) or SSE `data:` lines. */
async function replies(res: Response): Promise<Message[]> {
  if (res.status === 202) return [];
  const type = res.headers.get('content-type') ?? '';
  const text = await res.text();
  try {
    if (type.includes('text/event-stream')) {
      return text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => JSON.parse(l.slice(5)));
    }
    if (type.includes('application/json')) {
      const body = JSON.parse(text);
      return Array.isArray(body) ? body : [body];
    }
  } catch {
    // fall through to the error reply
  }
  return [];
}

const errorReply = (id: Message['id'], message: string) => ({ jsonrpc: '2.0', id, error: { code: -32603, message } });

/**
 * Speaks MCP over stdio to the agent and forwards every message to the daemon's /mcp endpoint,
 * starting the daemon first if needed. Only protocol messages go to stdout.
 */
export async function relay(port: number) {
  const { started, pid } = await ensureDaemon(port);
  log(started ? `started the daemon (pid ${pid}) on port ${port}` : `using the daemon (pid ${pid}) on port ${port}`);

  const url = `http://127.0.0.1:${port}/mcp`;
  let protocolVersion: string | undefined;
  const write = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\n');

  /** In-flight requests by JSON-RPC id, so a cancel from the agent can close the daemon request too. */
  const open = new Map<string | number, AbortController>();

  const post = (msg: Message, signal?: AbortSignal) =>
    fetch(url, {
      signal,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(protocolVersion ? { 'mcp-protocol-version': protocolVersion } : {}),
      },
      body: JSON.stringify(msg),
    });

  async function forward(msg: Message) {
    // The daemon only learns of a cancel through the dropped connection, which is what ends a wait_for_batch.
    if (msg.method === 'notifications/cancelled' && msg.params?.requestId !== undefined) {
      open.get(msg.params.requestId)?.abort();
      return;
    }
    const abort = new AbortController();
    if (msg.id !== undefined && msg.id !== null) open.set(msg.id, abort);
    try {
      await send(msg, abort.signal);
    } finally {
      if (msg.id !== undefined && msg.id !== null && open.get(msg.id) === abort) {
        open.delete(msg.id);
        waits.delete(msg.id);
      }
    }
  }

  async function send(msg: Message, signal: AbortSignal) {
    let res: Response;
    try {
      res = await post(msg, signal);
    } catch {
      if (signal.aborted) return;
      // The daemon went away mid-session (killed, machine slept…): bring it back once.
      try {
        await ensureDaemon(port);
        res = await post(msg, signal);
      } catch (err) {
        if (msg.id !== undefined && !signal.aborted) write(errorReply(msg.id, `pinpoint daemon unreachable: ${(err as Error).message}`));
        return;
      }
    }
    let out: Message[];
    try {
      out = await replies(res);
    } catch {
      return; // cancelled while the body was still arriving
    }
    if (!out.length && msg.id !== undefined && res.status !== 202) {
      write(errorReply(msg.id, `pinpoint daemon answered HTTP ${res.status}`));
    }
    for (const reply of out) {
      const v = msg.method === 'initialize' ? reply.result?.protocolVersion : undefined;
      if (typeof v === 'string') protocolVersion = v;
      write(reply);
    }
  }

  const inflight = new Set<Promise<void>>();
  const waits = new Set<string | number>();
  let buffer = '';
  const decoder = new TextDecoder();
  for await (const chunk of process.stdin) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg: Message;
      try {
        msg = JSON.parse(line);
      } catch {
        log(`ignoring a line that is not JSON: ${line.slice(0, 80)}`);
        continue;
      }
      if (msg.method === 'tools/call' && msg.params?.name === 'wait_for_batch' && msg.id != null) waits.add(msg.id);
      // Requests run concurrently so a slow live screenshot doesn't hold up the rest.
      const p = forward(msg).finally(() => inflight.delete(p));
      inflight.add(p);
      // `initialize` settles the protocol version every later request carries.
      if (msg.method === 'initialize') await p;
    }
  }
  // The agent closed stdin, so nobody is left to read a batch: end any wait instead of holding it for minutes.
  for (const [id, abort] of open) if (waits.has(id)) abort.abort();
  await Promise.all(inflight);
}
