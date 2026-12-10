import * as v from 'valibot';
import { type ExtRequest, ExtRequest as ExtRequestSchema, Reply } from '@pinpoint/shared';
import { Bridge } from './bridge';
import { handleMcp } from './mcp';
import { resolveFrames } from './sourcemap';
import { Store } from './store';
import { Watch } from './watch';

const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
const EXTENSION_ORIGIN = /^(chrome|moz)-extension:\/\//;

export interface DaemonOptions {
  port: number;
  store?: Store;
}

export async function startDaemon({ port, store = new Store() }: DaemonOptions) {
  await store.init();
  await store.prune();
  const pruneTimer = setInterval(() => void store.prune(), PRUNE_EVERY_MS);
  const bridge = new Bridge();
  const watch = new Watch((watching) => bridge.notify({ t: 'watch', watching }));
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  async function handleExt(msg: ExtRequest): Promise<unknown> {
    switch (msg.t) {
      case 'hello':
        return { dataDir: store.root, watching: watch.watching };
      case 'batch:sync':
        // An untouched batch isn't worth a folder on disk, but it still replaces the last one as the tray's batch.
        if (msg.batch.snips.length || msg.batch.message.trim() || (await store.loadBatch(msg.batch.id))) await store.saveBatch(msg.batch);
        else await store.setCurrent(msg.batch.id);
        return {};
      case 'snip:image':
        return { path: await store.saveImage(msg.batchId, msg.snipId, msg.png) };
      case 'snip:image:get': {
        const png = await store.readImage(store.imagePath(msg.batchId, msg.snipId));
        if (!png) throw new Error('no stored image for this snip');
        return { png };
      }
      case 'resolve':
        return { sources: await resolveFrames(msg.frames) };
      case 'batch:send':
        await store.markSent(msg.batchId);
        return { toAgent: watch.sent(msg.batchId) };
    }
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(req, srv) {
      // DNS rebinding: only answer requests addressed to loopback by name.
      if (!allowedHosts.has(req.headers.get('host') ?? '')) return new Response('bad host', { status: 403 });
      const origin = req.headers.get('origin');
      const url = new URL(req.url);

      if (url.pathname === '/ws') {
        // Web pages can open sockets to 127.0.0.1 too; only the extension may connect.
        if (!origin || !EXTENSION_ORIGIN.test(origin)) return new Response('forbidden', { status: 403 });
        return srv.upgrade(req) ? undefined : new Response('upgrade failed', { status: 400 });
      }
      if (url.pathname === '/mcp') {
        // Agents connect without an Origin; a browser page always sends one.
        if (origin && !EXTENSION_ORIGIN.test(origin)) return new Response('forbidden', { status: 403 });
        // wait_for_batch holds the request open for minutes; Bun would otherwise drop it after 10 idle seconds.
        srv.timeout(req, 0);
        return handleMcp(req, { store, bridge, watch });
      }
      if (url.pathname === '/health') {
        // `app` lets `pinpoint mcp` tell its own daemon from whatever else holds the port.
        return Response.json({ ok: true, app: 'pinpoint', pid: process.pid, extension: bridge.connected, dataDir: store.root });
      }
      return new Response('not found', { status: 404 });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
        bridge.attach(ws);
      },
      close(ws) {
        bridge.detach(ws);
      },
      async message(ws, data) {
        let raw: unknown;
        try {
          raw = JSON.parse(String(data));
        } catch {
          return;
        }
        const reply = v.safeParse(Reply, raw);
        if (reply.success) return bridge.settle(reply.output);

        const req = v.safeParse(ExtRequestSchema, raw);
        const rid = (raw as { rid?: unknown })?.rid;
        if (!req.success) {
          if (typeof rid === 'string') {
            ws.send(JSON.stringify({ t: 'reply', rid, ok: false, error: v.summarize(req.issues) }));
          }
          return;
        }
        try {
          const result = await handleExt(req.output);
          ws.send(JSON.stringify({ t: 'reply', rid: req.output.rid, ok: true, result }));
        } catch (err) {
          ws.send(JSON.stringify({ t: 'reply', rid: req.output.rid, ok: false, error: (err as Error).message }));
        }
      },
    },
  });

  return {
    server,
    store,
    bridge,
    watch,
    stop() {
      clearInterval(pruneTimer);
      watch.stop();
      server.stop(true);
    },
  };
}
