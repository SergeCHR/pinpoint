import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { type Batch, type LiveTarget, markedImagePath, type Rect, renderBatch, renderSnip, type Snip } from '@pinpoint/shared';
import type { Bridge } from './bridge';
import type { Store } from './store';
import { VERSION } from './version';
import type { Watch } from './watch';

export interface McpDeps {
  store: Store;
  bridge: Bridge;
  watch: Watch;
}

const EMPTY = "No pinpoint batch found: the user's tray is empty. Ask them to snip something.";

/** Under the 60 s that Codex and others allow a tool call by default. */
const WAIT_DEFAULT_S = 50;
const WAIT_MAX_S = 300;

type Content = CallToolResult['content'];

const fail = (message: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text: message }] });

const snipArgs = {
  n: z.number().int().positive().describe('Badge number of the snip (#N) in the batch.'),
  batch_id: z.string().optional().describe("Batch id. Defaults to the batch in the user's tray."),
};

function liveTarget(snip: Snip, selector?: string, region?: Rect): LiveTarget {
  if (selector) return { tabId: snip.tabId, url: snip.page.url, selector };
  if (region) return { tabId: snip.tabId, url: snip.page.url, region };
  return { tabId: snip.tabId, url: snip.page.url, selector: snip.element?.selector, region: snip.region?.rect };
}

const WATCH_LOOP =
  'Call wait_for_batch. When it returns a batch, fix each snip in the code; on localhost pages, check each fix with ' +
  'inspect or screenshot. Tell me in a line or two what you changed, then call wait_for_batch again. When it returns ' +
  "without a batch, call it again straight away. Keep going until I tell you to stop.";

function buildServer({ store, bridge, watch }: McpDeps, signal: AbortSignal): McpServer {
  const server = new McpServer(
    { name: 'pinpoint', version: VERSION },
    {
      instructions:
        'pinpoint delivers UI elements the user marked in their browser, each with a note, screenshot, DOM, ' +
        "computed styles and React source location. get_latest_batch returns what is in the user's tray now. " +
        'When the user asks you to watch pinpoint, loop on wait_for_batch: it blocks until they press Send. ' +
        'On localhost pages, use inspect and screenshot to check the current state of a snipped element after you change the code.',
    },
  );

  async function findBatch(batchId?: string): Promise<{ batch: Batch; sent: boolean } | undefined> {
    if (!batchId) return store.latest();
    const batch = await store.loadBatch(batchId);
    return batch ? { batch, sent: Boolean(batch.sentAt) } : undefined;
  }

  async function findSnip(n: number, batchId?: string): Promise<{ batch: Batch; snip: Snip } | string> {
    const found = await findBatch(batchId);
    if (!found) return EMPTY;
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

  /** The batch as the agent reads it: a header line, the markdown, then each screenshot. */
  async function batchContent(batch: Batch, header: string, includeImages: boolean): Promise<Content> {
    const content: Content = [{ type: 'text', text: header + `Batch id: ${batch.id}\n\n` + renderBatch(batch) }];
    if (includeImages) {
      for (const s of [...batch.snips].sort((a, b) => a.n - b.n)) {
        const img = await image(s);
        if (img.length) content.push({ type: 'text', text: `Screenshot #${s.n}:` }, ...img);
      }
    }
    return content;
  }

  const includeImages = z.boolean().optional().describe('Attach screenshots as images. Default true.');

  server.registerTool(
    'get_latest_batch',
    {
      title: 'Get latest pinpoint batch',
      description:
        "Returns the batch of UI snips in the user's pinpoint tray right now, sent or not: their notes, page context, DOM, styles, source locations, and screenshots.",
      inputSchema: { include_images: includeImages },
      annotations: { readOnlyHint: true },
    },
    async ({ include_images = true }) => {
      const found = await store.latest();
      if (!found) return fail(EMPTY);
      const { batch, sent } = found;
      const header = sent ? '' : '(Draft: the user has not pressed Send on this batch yet.)\n\n';
      return { content: await batchContent(batch, header, include_images) };
    },
  );

  server.registerTool(
    'wait_for_batch',
    {
      title: 'Wait for the next pinpoint batch',
      description:
        'Blocks until the user presses Send in the pinpoint tray, then returns that batch like get_latest_batch does. ' +
        'Returns without a batch after timeout_seconds; call it again to keep watching. Use it in a loop when the user ' +
        `asks you to watch pinpoint. If your client gives up on tool calls sooner than ${WAIT_DEFAULT_S} s, pass a smaller timeout.`,
      inputSchema: {
        include_images: includeImages,
        timeout_seconds: z
          .number()
          .int()
          .min(5)
          .max(WAIT_MAX_S)
          .optional()
          .describe(`How long to wait for a send. Default ${WAIT_DEFAULT_S}.`),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ include_images = true, timeout_seconds = WAIT_DEFAULT_S }) => {
      const id = await watch.wait(timeout_seconds * 1000, signal);
      if (!id) {
        return { content: [{ type: 'text', text: 'No batch yet: the user has not pressed Send. Call wait_for_batch again to keep watching.' }] };
      }
      const batch = await store.loadBatch(id);
      if (!batch) return fail(`The user sent batch ${id}, but it could not be read. Call wait_for_batch again.`);
      const old = watch.deliver(batch.id, batch.snips);
      const header =
        'The user pressed Send. Fix each snip, then call wait_for_batch again.\n' +
        (old.length
          ? `You already received ${old.map((s) => `#${s.n}`).join(', ')} unchanged in an earlier send of this batch; work on the rest.\n`
          : '') +
        '\n';
      return { content: await batchContent(batch, header, include_images) };
    },
  );

  server.registerPrompt(
    'watch',
    {
      title: 'Watch pinpoint',
      description: 'Keep picking up and fixing the UI snips the user sends from the browser, until told to stop.',
    },
    () => ({ messages: [{ role: 'user', content: { type: 'text', text: WATCH_LOOP } }] }),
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
export async function handleMcp(req: Request, deps: McpDeps): Promise<Response> {
  // The request's signal aborts when the agent cancels the call or goes away, which ends a wait_for_batch.
  const server = buildServer(deps, req.signal);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  void server.close();
  return res;
}
