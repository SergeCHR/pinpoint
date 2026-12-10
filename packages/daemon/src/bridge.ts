import type { ServerWebSocket } from 'bun';
import type { DaemonEvent, DaemonRequestBody, Reply } from '@pinpoint/shared';

const TIMEOUT_MS = 15_000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** The connection to the extension's service worker, used for live tools. */
export class Bridge {
  private socket: ServerWebSocket<unknown> | undefined;
  private pending = new Map<string, Pending>();

  attach(ws: ServerWebSocket<unknown>) {
    this.socket?.close(1000, 'replaced by a newer connection');
    this.socket = ws;
  }

  detach(ws: ServerWebSocket<unknown>) {
    if (this.socket !== ws) return;
    this.socket = undefined;
    for (const [rid, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('extension disconnected'));
      this.pending.delete(rid);
    }
  }

  get connected() {
    return this.socket !== undefined;
  }

  /** A one-way message; dropped when the extension isn't connected, since it asks for the state on connect. */
  notify(event: DaemonEvent) {
    this.socket?.send(JSON.stringify(event));
  }

  request(body: DaemonRequestBody): Promise<unknown> {
    const ws = this.socket;
    if (!ws) {
      return Promise.reject(new Error('The pinpoint extension is not connected. Open the browser with the extension loaded.'));
    }
    const rid = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        reject(new Error('extension did not answer in time'));
      }, TIMEOUT_MS);
      this.pending.set(rid, { resolve, reject, timer });
      ws.send(JSON.stringify({ ...body, rid }));
    });
  }

  settle(reply: Reply) {
    const p = this.pending.get(reply.rid);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(reply.rid);
    if (reply.ok) p.resolve(reply.result);
    else p.reject(new Error(reply.error));
  }
}
