import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isCompiled, selfCommand } from './launch';

const CLI = join(import.meta.dir, 'cli.ts');
const dirs: string[] = [];
const daemons = new Set<number>();

afterAll(async () => {
  for (const pid of daemons) {
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
  }
  // Windows keeps daemon.log locked until the killed daemon has fully exited.
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })));
});

function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const { port } = s;
  s.stop(true);
  return port!;
}

async function env() {
  const data = await mkdtemp(join(tmpdir(), 'pinpoint-relay-'));
  dirs.push(data);
  return { data, port: freePort() };
}

const health = async (port: number) => (await fetch(`http://127.0.0.1:${port}/health`)).json() as Promise<{ app: string; pid: number }>;

/** `pinpoint mcp` as an agent runs it, with line-oriented JSON-RPC on its stdio. */
function launch(port: number, data: string) {
  const proc = Bun.spawn([process.execPath, CLI, 'mcp'], {
    env: { ...process.env, PINPOINT_PORT: String(port), PINPOINT_DATA: data },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const reader = proc.stdout.getReader();
  let buf = '';
  const decoder = new TextDecoder();
  async function next(): Promise<any> {
    for (;;) {
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        return JSON.parse(line);
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('relay closed stdout');
      buf += decoder.decode(value, { stream: true });
    }
  }
  const send = (msg: object) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  async function request(id: number, method: string, params: object = {}) {
    send({ id, method, params });
    return next();
  }
  async function close() {
    proc.stdin.end();
    const code = await proc.exited;
    return { code, stderr: await new Response(proc.stderr).text() };
  }
  return { request, send, close, proc };
}

async function handshake(r: ReturnType<typeof launch>) {
  const init = await r.request(1, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  });
  r.send({ method: 'notifications/initialized' });
  return init;
}

describe('selfCommand', () => {
  test('a compiled binary re-runs itself; from source it is bun + the script', () => {
    expect(isCompiled('/$bunfs/root/pinpoint')).toBe(true);
    expect(isCompiled('B:\\~BUN\\root\\pinpoint.exe')).toBe(true);
    expect(isCompiled('B:/~BUN/root/pinpoint.exe')).toBe(true);
    expect(isCompiled('/home/me/pinpoint/packages/daemon/src/cli.ts')).toBe(false);
    expect(selfCommand('/usr/local/bin/pinpoint', '/$bunfs/root/pinpoint')).toEqual(['/usr/local/bin/pinpoint']);
    expect(selfCommand('/usr/bin/bun', '/src/cli.ts')).toEqual(['/usr/bin/bun', '/src/cli.ts']);
  });
});

describe('pinpoint mcp', () => {
  test(
    'starts a daemon, relays MCP over stdio, and leaves the daemon running; a second relay reuses it',
    async () => {
      const { port, data } = await env();
      const r = launch(port, data);
      const init = await handshake(r);
      expect(init.result.serverInfo.name).toBe('pinpoint');

      const tools = await r.request(2, 'tools/list');
      expect(tools.result.tools.map((t: { name: string }) => t.name)).toContain('get_latest_batch');

      const call = await r.request(3, 'tools/call', { name: 'get_latest_batch', arguments: {} });
      expect(call.result.isError).toBe(true);
      expect(call.result.content[0].text).toContain('No pinpoint batch found');

      const first = await r.close();
      expect(first.code).toBe(0);
      expect(first.stderr).toContain('started the daemon');

      const h = await health(port);
      expect(h.app).toBe('pinpoint');
      daemons.add(h.pid);

      const again = launch(port, data);
      await handshake(again);
      const second = await again.close();
      expect(second.stderr).toContain(`using the daemon (pid ${h.pid})`);
      expect((await health(port)).pid).toBe(h.pid);
    },
    30_000,
  );

  test(
    'two relays starting at once leave exactly one daemon',
    async () => {
      const { port, data } = await env();
      const a = launch(port, data);
      const b = launch(port, data);
      const [ia, ib] = await Promise.all([handshake(a), handshake(b)]);
      expect(ia.result.serverInfo.name).toBe('pinpoint');
      expect(ib.result.serverInfo.name).toBe('pinpoint');
      const results = await Promise.all([a.close(), b.close()]);
      const { pid } = await health(port);
      daemons.add(pid);
      for (const r of results) expect(r.stderr).toContain(`(pid ${pid})`);

      // Every spawned daemon either serves or gives up on the taken port; only one may serve.
      const spawned = results.filter((r) => r.stderr.includes('started the daemon')).length;
      const log = join(data, 'daemon.log');
      let text = '';
      for (let i = 0; i < 100; i++) {
        text = await readFile(log, 'utf8');
        const settled = text.split('pinpoint daemon on').length - 1 + (text.split('already in use').length - 1);
        if (settled >= spawned) break;
        await Bun.sleep(100);
      }
      expect(text.split('pinpoint daemon on').length - 1).toBe(1);
    },
    30_000,
  );

  test(
    'a cancelled wait_for_batch ends in the daemon, and closing stdin ends one without waiting it out',
    async () => {
      const { port, data } = await env();
      const r = launch(port, data);
      await handshake(r);
      daemons.add((await health(port)).pid);

      const watching = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: 'chrome-extension://abc' } } as never);
        await new Promise((ok) => (ws.onopen = ok));
        const reply = new Promise<any>(
          (ok) =>
            (ws.onmessage = (e) => {
              const msg = JSON.parse(String(e.data));
              if (msg.rid === 'h') ok(msg);
            }),
        );
        ws.send(JSON.stringify({ t: 'hello', rid: 'h', version: '0' }));
        const { result } = await reply;
        ws.close();
        return result.watching as boolean;
      };

      r.send({ id: 5, method: 'tools/call', params: { name: 'wait_for_batch', arguments: { timeout_seconds: 60 } } });
      for (let i = 0; i < 50 && !(await watching()); i++) await Bun.sleep(20);
      expect(await watching()).toBe(true);
      r.send({ method: 'notifications/cancelled', params: { requestId: 5 } });
      // No reply comes for the cancelled call: the next line out answers the next request.
      expect((await r.request(6, 'tools/list')).id).toBe(6);
      for (let i = 0; i < 50 && (await watching()); i++) await Bun.sleep(20);
      expect(await watching()).toBe(false);

      r.send({ id: 7, method: 'tools/call', params: { name: 'wait_for_batch', arguments: { timeout_seconds: 60 } } });
      await Bun.sleep(100);
      const started = Date.now();
      expect((await r.close()).code).toBe(0);
      expect(Date.now() - started).toBeLessThan(5_000);
    },
    30_000,
  );

  test(
    'a port held by something else is a clear error, not a hang',
    async () => {
      const { data } = await env();
      const other = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('hello') });
      try {
        const r = launch(other.port!, data);
        const { code, stderr } = await r.close();
        expect(code).toBe(1);
        expect(stderr).toContain('not pinpoint');
      } finally {
        other.stop(true);
      }
    },
    15_000,
  );
});
