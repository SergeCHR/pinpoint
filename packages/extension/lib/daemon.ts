import * as v from 'valibot';
import { DaemonEvent, DaemonRequest, DEFAULT_PORT, type ExtRequestBody, Reply } from '@pinpoint/shared';

// `bun run dev` builds against a dev daemon on another port, so it can run beside an installed one.
const DAEMON_PORT = Number(import.meta.env.WXT_PINPOINT_PORT) || DEFAULT_PORT;
const URL_WS = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
/** What to run when the daemon is down, shown in the tray and on the options page. */
export const START_DAEMON =
  import.meta.env.COMMAND === 'serve' ? 'bun run dev' : DAEMON_PORT === DEFAULT_PORT ? 'pinpoint daemon' : `pinpoint daemon --port ${DAEMON_PORT}`;
const REQUEST_TIMEOUT_MS = 10_000;
// Chrome keeps a service worker alive while its WebSocket has traffic at least every 30s.
const KEEPALIVE_MS = 20_000;

type Handler = (req: DaemonRequest) => Promise<unknown>;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class DaemonClient {
  private ws: WebSocket | undefined;
  private connecting = false;
  private keepalive: ReturnType<typeof setInterval> | undefined;
  private pending = new Map<string, Pending>();

  constructor(
    private handle: Handler,
    private onStatus: (connected: boolean) => void,
    private onEvent: (event: DaemonEvent) => void,
  ) {}

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect() {
    if (this.connected || this.connecting) return;
    this.connecting = true;
    let ws: WebSocket;
    try {
      ws = new WebSocket(URL_WS);
    } catch {
      this.connecting = false;
      return;
    }
    ws.onopen = () => {
      this.connecting = false;
      this.ws = ws;
      this.keepalive = setInterval(() => ws.send('{"t":"ping"}'), KEEPALIVE_MS);
      this.onStatus(true);
    };
    ws.onclose = () => {
      this.connecting = false;
      if (this.ws === ws) {
        this.ws = undefined;
        clearInterval(this.keepalive);
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('daemon disconnected'));
        }
        this.pending.clear();
        this.onStatus(false);
      }
    };
    ws.onmessage = (e) => void this.onMessage(ws, String(e.data));
  }

  private async onMessage(ws: WebSocket, data: string) {
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return;
    }
    const reply = v.safeParse(Reply, raw);
    if (reply.success) {
      const p = this.pending.get(reply.output.rid);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(reply.output.rid);
      if (reply.output.ok) p.resolve(reply.output.result);
      else p.reject(new Error(reply.output.error));
      return;
    }
    const event = v.safeParse(DaemonEvent, raw);
    if (event.success) return this.onEvent(event.output);
    const req = v.safeParse(DaemonRequest, raw);
    if (!req.success) return;
    const { rid } = req.output;
    try {
      const result = await this.handle(req.output);
      ws.send(JSON.stringify({ t: 'reply', rid, ok: true, result }));
    } catch (err) {
      ws.send(JSON.stringify({ t: 'reply', rid, ok: false, error: (err as Error).message }));
    }
  }

  request<T = unknown>(body: ExtRequestBody): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('daemon not connected'));
    const rid = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        reject(new Error('daemon timeout'));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(rid, { resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ ...body, rid }));
    });
  }
}
