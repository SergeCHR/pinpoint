import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Batch, markedImagePath, renderBatch, SCHEMA_VERSION, type Snip } from '@pinpoint/shared';
import { decodePng, encodePng, INK_RGB } from './png';
import { startDaemon } from './server';
import { normalizeSource } from './sourcemap';
import { Store } from './store';

const snip = (n: number, extra: Partial<Snip> = {}): Snip => ({
  v: SCHEMA_VERSION,
  id: `s${n}`,
  n,
  kind: 'element',
  createdAt: '2026-10-26T00:00:00Z',
  note: `note ${n}`,
  tabId: 1,
  page: { url: 'http://localhost:5173/', title: 't', viewport: { width: 1280, height: 800 }, dpr: 2, colorScheme: 'light', scroll: { x: 0, y: 0 } },
  element: {
    selector: 'main > button.cta',
    descriptor: 'button.cta',
    ancestors: ['section.hero', 'main'],
    html: '<button class="cta">Go</button>',
    htmlTruncated: false,
    styles: { 'font-size': '14px' },
    box: { padding: [8, 16, 8, 16], border: [0, 0, 0, 0], margin: [0, 0, 0, 0] },
    rect: { x: 10, y: 20, width: 100, height: 40 },
    siblings: { before: [], after: [] },
    react: { components: ['Hero', 'App'], source: { file: 'src/Hero.tsx', line: 12, column: 7 } },
  },
  screenshot: { crop: { x: 0, y: 0, width: 148, height: 88 }, truncated: false, path: '/tmp/x.png' },
  ...extra,
});

const batch = (snips: Snip[], message = ''): Batch => ({ v: SCHEMA_VERSION, id: 'b1', createdAt: '2026-10-26T00:00:00Z', message, snips });

describe('markdown', () => {
  test('orders snips by badge and carries note, source and screenshot path', () => {
    const md = renderBatch(batch([snip(2), snip(1)], 'make these consistent'));
    expect(md.indexOf('## #1')).toBeLessThan(md.indexOf('## #2'));
    expect(md).toContain('> make these consistent');
    expect(md).toContain('**Note:** note 1');
    expect(md).toContain('`src/Hero.tsx:12:7` (in <Hero> ← <App>)');
    expect(md).toContain('- Screenshot: /tmp/x.png');
    expect(md).toContain('padding 8 16 8 16');
    expect(md).toContain('- Ancestors: `main > section.hero`');
  });

  test('points a marked-up snip at the marked image and keeps the original', () => {
    const md = renderBatch(batch([snip(1, { ink: [{ t: 'box', x: 1, y: 1, w: 9, h: 9 }, { t: 'pen', pts: [[0, 0], [5, 5]] }] })]));
    expect(md).toContain('_Screenshot marked up (2 marks)._');
    expect(md).toContain('- Screenshot: /tmp/x.marked.png (marks drawn by the user; original: /tmp/x.png)');
    expect(renderBatch(batch([snip(1, { ink: [] })]))).not.toContain('marked up');
  });

  test('says when the screenshot was never stored', () => {
    const s = snip(1, { screenshot: { crop: { x: 0, y: 0, width: 1, height: 1 }, truncated: true } });
    expect(renderBatch(batch([s]))).toContain('not stored');
    expect(renderBatch(batch([s]), { missingImage: '(attached)' })).toContain('- Screenshot: (attached) (truncated');
  });
});

describe('normalizeSource', () => {
  const script = 'http://localhost:5173/src/App.tsx';
  test.each([
    ['webpack://_N_E/./src/app/page.tsx?abc', 'src/app/page.tsx'],
    ['turbopack:///[project]/src/app/page.tsx', 'src/app/page.tsx'],
    ['http://localhost:5173/src/App.tsx', 'src/App.tsx'],
    ['http://localhost:5173/@fs/home/me/lib/x.tsx', '/home/me/lib/x.tsx'],
    ['http://localhost:5173/@fs/C:/Users/me/lib/x.tsx', 'C:/Users/me/lib/x.tsx'],
    process.platform === 'win32'
      ? ['file:///C:/Users/me/app/src/a.tsx', 'C:\\Users\\me\\app\\src\\a.tsx']
      : ['file:///home/me/app/src/a.tsx', '/home/me/app/src/a.tsx'],
    ['App.tsx', 'App.tsx'],
  ])('%s', (input, out) => expect(normalizeSource(input, script)).toBe(out));
});

describe('store', () => {
  let dir: string;
  beforeAll(async () => (dir = await mkdtemp(join(tmpdir(), 'pinpoint-store-'))));
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test('latest is the batch in the tray, sent or not, and nothing once the tray is cleared', async () => {
    const store = new Store(dir);
    await store.init();
    expect(await store.latest()).toBeUndefined();
    await store.saveBatch(batch([snip(1)]));
    expect((await store.latest())?.sent).toBe(false);
    await store.markSent('b1');
    const latest = await store.latest();
    expect(latest?.sent).toBe(true);
    expect(latest?.batch.sentAt).toBeString();
    // Clear starts a new, empty batch: the sent one must not linger as "latest".
    await store.setCurrent('fresh');
    expect(await store.latest()).toBeUndefined();
    await store.saveBatch({ ...batch([snip(2)]), id: 'fresh' });
    expect((await store.latest())?.batch.snips.map((s) => s.n)).toEqual([2]);
  });

  test('draws marks into a separate PNG and removes it once the marks are cleared', async () => {
    const store = new Store(dir);
    const png = encodePng({ width: 40, height: 20, data: new Uint8Array(40 * 20 * 4).fill(255) });
    const path = await store.saveImage('b2', 's1', Buffer.from(png).toString('base64'));
    // A 2x screenshot of a 20×10 CSS px crop.
    const s = snip(1, { screenshot: { crop: { x: 0, y: 0, width: 20, height: 10 }, truncated: false, path }, ink: [{ t: 'box', x: 2, y: 2, w: 16, h: 6 }] });
    await store.saveBatch({ ...batch([s]), id: 'b2' });
    const marked = decodePng(await readFile(markedImagePath(path)));
    expect([marked.width, marked.height]).toEqual([40, 20]);
    const at = (x: number, y: number) => [...marked.data.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 3)];
    expect(at(4, 10)).toEqual(INK_RGB); // left edge of the box, at 2x
    expect(at(20, 10)).toEqual([255, 255, 255]); // inside stays untouched
    expect(decodePng(await readFile(path)).data.every((c) => c === 255)).toBe(true);

    await store.saveBatch({ ...batch([{ ...s, ink: [] }]), id: 'b2' });
    expect(await Bun.file(markedImagePath(path)).exists()).toBe(false);
  });

  test('rejects ids that could escape the data directory', () => {
    const store = new Store(dir);
    expect(() => store.imagePath('../evil', 'x')).toThrow();
    expect(() => store.imagePath('b1', '../../x')).toThrow();
  });

  test('prunes batches older than 14 days', async () => {
    const store = new Store(dir);
    await store.saveBatch({ ...batch([]), id: 'old' });
    const old = new Date(Date.now() - 15 * 24 * 3600 * 1000);
    await utimes(join(store.batchDir('old'), 'batch.json'), old, old);
    await store.prune();
    expect(await store.loadBatch('old')).toBeUndefined();
    expect(await store.loadBatch('b1')).toBeDefined();
  });
});

describe('server', () => {
  let dir: string;
  let d: Awaited<ReturnType<typeof startDaemon>>;
  const port = 17317;
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pinpoint-srv-'));
    d = await startDaemon({ port, store: new Store(dir) });
  });
  afterAll(async () => {
    d.stop();
    await rm(dir, { recursive: true, force: true });
  });

  test('refuses web origins and foreign Host headers', async () => {
    expect((await fetch(url('/mcp'), { method: 'POST', headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(url('/ws'), { headers: { origin: 'https://evil.example', upgrade: 'websocket' } })).status).toBe(403);
    expect((await fetch(url('/health'), { headers: { host: 'evil.example' } })).status).toBe(403);
  });

  /** The extension's side of the socket: request/reply calls, plus the events the daemon pushes. */
  async function extension() {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: 'chrome-extension://abc' } } as never);
    const events: { t: string; watching?: boolean }[] = [];
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.t !== 'reply') events.push(msg);
    });
    await new Promise((r) => (ws.onopen = r));
    const call = (body: object) =>
      new Promise<{ ok: boolean; result?: any }>((resolve) => {
        const rid = crypto.randomUUID();
        ws.addEventListener('message', function on(e) {
          const msg = JSON.parse(String(e.data));
          if (msg.rid !== rid) return;
          ws.removeEventListener('message', on);
          resolve(msg);
        });
        ws.send(JSON.stringify({ ...body, rid }));
      });
    return { ws, call, events };
  }

  const tool = async (name: string, args: object, signal?: AbortSignal) => {
    const res = await fetch(url('/mcp'), {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    return (await res.json()).result as { isError?: boolean; content: { type: string; text?: string }[] };
  };

  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(10);
    expect(check()).toBe(true);
  };

  test('extension socket stores a batch the MCP tool then returns', async () => {
    const { ws, call } = await extension();
    expect((await call({ t: 'batch:sync', batch: batch([snip(1)]) })).ok).toBe(true);
    expect(await call({ t: 'batch:send', batchId: 'b1' })).toMatchObject({ ok: true, result: { toAgent: false } });
    expect((await call({ t: 'batch:sync', batch: { nope: 1 } })).ok).toBe(false);
    expect(await call({ t: 'snip:image', batchId: 'b1', snipId: 's1', png: 'iVBO' })).toMatchObject({ ok: true });
    expect(await call({ t: 'snip:image:get', batchId: 'b1', snipId: 's1' })).toMatchObject({ ok: true, result: { png: 'iVBO' } });
    expect(await call({ t: 'snip:image:get', batchId: 'b1', snipId: 'nope' })).toMatchObject({ ok: false });

    expect((await tool('get_latest_batch', { include_images: false })).content[0]!.text).toContain('**Note:** note 1');

    // Clear: the new, empty batch replaces the sent one, so the agent never gets a stale batch.
    await call({ t: 'batch:sync', batch: { ...batch([]), id: 'b-empty' } });
    expect((await tool('get_latest_batch', {})).isError).toBe(true);
    expect(await Bun.file(join(dir, 'batches', 'b-empty')).exists()).toBe(false);
    ws.close();
  });

  test('wait_for_batch hands over what the user sends, and says what it already had', async () => {
    const { ws, call, events } = await extension();
    expect((await call({ t: 'hello', version: '0' })).result.watching).toBe(false);
    await call({ t: 'batch:sync', batch: { ...batch([snip(1)]), id: 'w1' } });

    const waiting = tool('wait_for_batch', { include_images: false });
    await until(() => events.some((e) => e.t === 'watch' && e.watching));
    expect(await call({ t: 'batch:send', batchId: 'w1' })).toMatchObject({ ok: true, result: { toAgent: true } });
    const got = (await waiting).content[0]!.text!;
    expect(got).toContain('The user pressed Send');
    expect(got).toContain('Batch id: w1');
    expect(got).not.toContain('already received');

    // Sent while the agent is busy fixing: it waits for the next call instead of being lost.
    await call({ t: 'batch:sync', batch: { ...batch([snip(1), snip(2)]), id: 'w1' } });
    expect(await call({ t: 'batch:send', batchId: 'w1' })).toMatchObject({ result: { toAgent: true } });
    const again = (await tool('wait_for_batch', { include_images: false })).content[0]!.text!;
    expect(again).toContain('You already received #1 unchanged');
    expect(again).toContain('## #2');

    // Cancelling the call ends the watch: the tray goes back to Copy, and a send no longer queues.
    const abort = new AbortController();
    const cancelled = tool('wait_for_batch', {}, abort.signal).catch(() => undefined);
    await Bun.sleep(50);
    abort.abort();
    await cancelled;
    await until(() => events.at(-1)?.watching === false);
    expect(await call({ t: 'batch:send', batchId: 'w1' })).toMatchObject({ result: { toAgent: false } });
    ws.close();
  });
});
