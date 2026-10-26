import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Batch, renderBatch, SCHEMA_VERSION, type Snip } from '@pinpoint/shared';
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
    ['file:///home/me/app/src/a.tsx', '/home/me/app/src/a.tsx'],
    ['App.tsx', 'App.tsx'],
  ])('%s', (input, out) => expect(normalizeSource(input, script)).toBe(out));
});

describe('store', () => {
  let dir: string;
  beforeAll(async () => (dir = await mkdtemp(join(tmpdir(), 'pinpoint-store-'))));
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test('latest prefers the sent batch and falls back to the current draft', async () => {
    const store = new Store(dir);
    await store.init();
    expect(await store.latest()).toBeUndefined();
    await store.saveBatch(batch([snip(1)]));
    expect((await store.latest())?.sent).toBe(false);
    await store.markSent('b1');
    const latest = await store.latest();
    expect(latest?.sent).toBe(true);
    expect(latest?.batch.sentAt).toBeString();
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

  test('extension socket stores a batch the MCP tool then returns', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: 'chrome-extension://abc' } } as never);
    await new Promise((r) => (ws.onopen = r));
    const call = (body: object) =>
      new Promise<{ ok: boolean }>((resolve) => {
        const rid = crypto.randomUUID();
        ws.addEventListener('message', function on(e) {
          const msg = JSON.parse(String(e.data));
          if (msg.rid !== rid) return;
          ws.removeEventListener('message', on);
          resolve(msg);
        });
        ws.send(JSON.stringify({ ...body, rid }));
      });
    expect((await call({ t: 'batch:sync', batch: batch([snip(1)]) })).ok).toBe(true);
    expect((await call({ t: 'batch:send', batchId: 'b1' })).ok).toBe(true);
    expect((await call({ t: 'batch:sync', batch: { nope: 1 } })).ok).toBe(false);
    ws.close();

    const res = await fetch(url('/mcp'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_latest_batch', arguments: { include_images: false } } }),
    });
    const body = await res.json();
    expect(body.result.content[0].text).toContain('**Note:** note 1');
  });
});
