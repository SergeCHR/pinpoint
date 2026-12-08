import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { type Batch, type LiveTarget, markedImagePath, type Rect, renderBatch, renderSnip, type Snip } from '@pinpoint/shared';
import type { Bridge } from './bridge';
import type { Store } from './store';
import { VERSION } from './version';

type Content = CallToolResult['content'];

const fail = (message: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text: message }] });

const snipArgs = {
  n: z.number().int().positive().describe('Badge number of the snip (#N) in the batch.'),
  batch_id: z.string().optional().describe('Batch id. Defaults to the latest batch.'),
};

function liveTarget(snip: Snip, selector?: string, region?: Rect): LiveTarget {
  if (selector) return { tabId: snip.tabId, url: snip.page.url, selector };
  if (region) return { tabId: snip.tabId, url: snip.page.url, region };
  return { tabId: snip.tabId, url: snip.page.url, selector: snip.element?.selector, region: snip.region?.rect };
}

function buildServer(store: Store, bridge: Bridge): McpServer {
  const server = new McpServer(
    { name: 'pinpoint', version: VERSION },
    {
      instructions:
        'pinpoint delivers UI elements the user marked in their browser, each with a note, screenshot, DOM, ' +
        'computed styles and React source location. Start with get_latest_batch. On localhost pages, use ' +
        'inspect and screenshot to check the current state of a snipped element after you change the code.',
    },
  );

  async function findBatch(batchId?: string): Promise<{ batch: Batch; sent: boolean } | undefined> {
    if (!batchId) return store.latest();
    const batch = await store.loadBatch(batchId);
    return batch ? { batch, sent: Boolean(batch.sentAt) } : undefined;
  }

  async function findSnip(n: number, batchId?: string): Promise<{ batch: Batch; snip: Snip } | string> {
    const found = await findBatch(batchId);
    if (!found) return 'No pinpoint batch found. Ask the user to snip something and press Send.';
    const snip = found.batch.snips.find((s) => s.n === n);
    if (!snip) return `Batch ${found.batch.id} has no snip #${n}. Available: ${found.batch.snips.map((s) => `#${s.n}`).join(', ')}`;
    return { batch: found.batch, snip };
  }

  /** The screenshot as the user left it: with their marks drawn in, when there are any. */
  async function image(snip: Snip, original = false): Promise<Content> {
    const path = snip.screenshot.path;
    if (!path) return [];
    const marked = !original && snip.ink?.length ? await store.readImage(markedImagePath(path)) : undefined;
    const data = marked ?? (await store.readImage(path));
    return data ? [{ type: 'image', data, mimeType: 'image/png' }] : [];
  }

  server.registerTool(
    'get_latest_batch',
    {
      title: 'Get latest pinpoint batch',
      description:
        'Returns the batch of UI snips the user most recently sent from the browser (or the one in progress if nothing was sent yet): their notes, page context, DOM, styles, source locations, and screenshots.',
      inputSchema: {
        include_images: z.boolean().optional().describe('Attach screenshots as images. Default true.'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ include_images = true }) => {
      const found = await store.latest();
      if (!found) return fail('No pinpoint batch found. Ask the user to snip something and press Send.');
      const { batch, sent } = found;
      const header = sent ? '' : '(Draft: the user has not pressed Send on this batch yet.)\n\n';
      const content: Content = [{ type: 'text', text: header + `Batch id: ${batch.id}\n\n` + renderBatch(batch) }];
      if (include_images) {
        for (const s of [...batch.snips].sort((a, b) => a.n - b.n)) {
          const img = await image(s);
          if (img.length) content.push({ type: 'text', text: `Screenshot #${s.n}:` }, ...img);
        }
      }
      return { content };
    },
  );

  server.registerTool(
    'get_snip',
    {
      title: 'Get one snip',
      description:
        'Returns one snip by its #N badge number, with its full captured data as JSON and its screenshot. ' +
        'If the user marked up the screenshot, the marked image comes first, then the original.',
      inputSchema: snipArgs,
      annotations: { readOnlyHint: true },
    },
    async ({ n, batch_id }) => {
      const found = await findSnip(n, batch_id);
      if (typeof found === 'string') return fail(found);
      const { snip } = found;
      return {
        content: [
          { type: 'text', text: renderSnip(snip) },
          { type: 'text', text: '```json\n' + JSON.stringify(snip, null, 2) + '\n```' },
          ...(await image(snip)),
          ...(snip.ink?.length ? [{ type: 'text' as const, text: 'Original screenshot, without the marks:' }, ...(await image(snip, true))] : []),
        ],
      };
    },
  );

  server.registerTool(
    'inspect',
    {
      title: 'Inspect live element',
      description:
        "Reads the snipped element's current DOM, computed styles and box model from the live page (localhost only). " +
        'Use it after changing code to check the effect. Pass `selector` to inspect a different element on the same page.',
      inputSchema: { ...snipArgs, selector: z.string().optional().describe('CSS selector; defaults to the snip\'s own selector.') },
      annotations: { readOnlyHint: true },
    },
    async ({ n, batch_id, selector }) => {
      const found = await findSnip(n, batch_id);
      if (typeof found === 'string') return fail(found);
      try {
        const result = await bridge.request({ t: 'live:inspect', target: liveTarget(found.snip, selector) });
        return { content: [{ type: 'text', text: '```json\n' + JSON.stringify(result, null, 2) + '\n```' }] };
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  server.registerTool(
    'screenshot',
    {
      title: 'Screenshot live element',
      description:
        'Takes a fresh screenshot of the snipped element (or a selector / page-coordinate region) on the live page (localhost only). ' +
        'The tab must be the visible tab in its window. Compare it with the original snip screenshot to verify a fix.',
      inputSchema: {
        ...snipArgs,
        selector: z.string().optional().describe('CSS selector; defaults to the snip\'s own element or region.'),
        region: z
          .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
          .optional()
          .describe('Page-coordinate rectangle to capture instead of an element.'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ n, batch_id, selector, region }) => {
      const found = await findSnip(n, batch_id);
      if (typeof found === 'string') return fail(found);
      try {
        const result = (await bridge.request({ t: 'live:screenshot', target: liveTarget(found.snip, selector, region) })) as {
          png: string;
          truncated: boolean;
        };
        return {
          content: [
            ...(result.truncated ? [{ type: 'text' as const, text: 'Truncated: the target extends past the viewport.' }] : []),
            { type: 'image', data: result.png, mimeType: 'image/png' },
          ],
        };
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  return server;
}

/** Stateless Streamable HTTP: a fresh server and transport per request. */
export async function handleMcp(req: Request, store: Store, bridge: Bridge): Promise<Response> {
  const server = buildServer(store, bridge);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  void server.close();
  return res;
}
