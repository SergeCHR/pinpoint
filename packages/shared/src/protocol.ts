import * as v from 'valibot';
import { Batch, RawFrame, Rect } from './schema';

export const DEFAULT_PORT = 7317;

/** Hosts where the agent may drive the tab live (inspect / screenshot) and pick mode auto-resumes after reload. */
export const LIVE_HOSTS = ['localhost', '127.0.0.1'];

export function isLiveUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && LIVE_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

// Extension -> daemon

export const ExtRequest = v.variant('t', [
  v.object({ t: v.literal('hello'), rid: v.string(), version: v.string() }),
  v.object({ t: v.literal('batch:sync'), rid: v.string(), batch: Batch }),
  v.object({
    t: v.literal('snip:image'),
    rid: v.string(),
    batchId: v.string(),
    snipId: v.string(),
    /** Base64 PNG, no data: prefix. */
    png: v.string(),
  }),
  /** The stored PNG for a snip, for the extension's screenshot viewer. Replies `{ png }` (base64) or an error. */
  v.object({ t: v.literal('snip:image:get'), rid: v.string(), batchId: v.string(), snipId: v.string() }),
  v.object({ t: v.literal('resolve'), rid: v.string(), frames: v.array(RawFrame) }),
  v.object({ t: v.literal('batch:send'), rid: v.string(), batchId: v.string() }),
]);
export type ExtRequest = v.InferOutput<typeof ExtRequest>;

// Daemon -> extension

/** Where a live tool should look: copied from the stored snip, so old batches still work. */
export const LiveTarget = v.object({
  tabId: v.number(),
  url: v.string(),
  selector: v.optional(v.string()),
  /** Page coordinates. Used when there is no selector. */
  region: v.optional(Rect),
});
export type LiveTarget = v.InferOutput<typeof LiveTarget>;

export const DaemonRequest = v.variant('t', [
  v.object({ t: v.literal('live:inspect'), rid: v.string(), target: LiveTarget }),
  v.object({ t: v.literal('live:screenshot'), rid: v.string(), target: LiveTarget }),
]);
export type DaemonRequest = v.InferOutput<typeof DaemonRequest>;

/** Daemon -> extension, no reply expected. `watching`: an agent is waiting in wait_for_batch, so Send reaches it. */
export const DaemonEvent = v.variant('t', [v.object({ t: v.literal('watch'), watching: v.boolean() })]);
export type DaemonEvent = v.InferOutput<typeof DaemonEvent>;

export const Reply = v.variant('ok', [
  v.object({ t: v.literal('reply'), rid: v.string(), ok: v.literal(true), result: v.unknown() }),
  v.object({ t: v.literal('reply'), rid: v.string(), ok: v.literal(false), error: v.string() }),
]);
export type Reply = v.InferOutput<typeof Reply>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ExtRequestBody = DistributiveOmit<ExtRequest, 'rid'>;
export type DaemonRequestBody = DistributiveOmit<DaemonRequest, 'rid'>;
