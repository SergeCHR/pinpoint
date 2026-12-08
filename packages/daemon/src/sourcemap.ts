import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping';
import type { RawFrame, SourceLocation } from '@pinpoint/shared';

const CACHE_TTL_MS = 10_000;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_BYTES = 40 * 1024 * 1024;

const cache = new Map<string, { at: number; map: Promise<TraceMap | undefined> }>();

async function fetchText(url: string): Promise<{ text: string; headers: Headers } | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return undefined;
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > MAX_BYTES) return undefined;
    return { text: await res.text(), headers: res.headers };
  } catch {
    return undefined;
  }
}

function decodeDataUrl(url: string): string | undefined {
  const comma = url.indexOf(',');
  if (comma < 0) return undefined;
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  return meta.endsWith(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body);
}

async function loadMap(scriptUrl: string): Promise<TraceMap | undefined> {
  const script = await fetchText(scriptUrl);
  if (!script) return undefined;

  let ref = script.headers.get('sourcemap') ?? script.headers.get('x-sourcemap') ?? undefined;
  if (!ref) {
    const matches = [...script.text.matchAll(/[#@]\s*sourceMappingURL=(\S+)\s*$/gm)];
    ref = matches.at(-1)?.[1];
  }
  if (!ref) return undefined;

  if (ref.startsWith('data:')) {
    const json = decodeDataUrl(ref);
    return json ? new TraceMap(json, scriptUrl) : undefined;
  }
  const mapUrl = new URL(ref, scriptUrl).href;
  const map = await fetchText(mapUrl);
  return map ? new TraceMap(map.text, mapUrl) : undefined;
}

function getMap(scriptUrl: string): Promise<TraceMap | undefined> {
  const hit = cache.get(scriptUrl);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.map;
  const map = loadMap(scriptUrl).catch(() => undefined);
  cache.set(scriptUrl, { at: Date.now(), map });
  return map;
}

/** Turn whatever a bundler put in `sources` into a path an agent can open. */
export function normalizeSource(source: string, scriptUrl: string): string {
  let s = source;
  if (s.startsWith('webpack://')) return s.replace(/^webpack:\/\/[^/]*\//, '').replace(/^\.\//, '').replace(/\?.*$/, '');
  if (s.startsWith('turbopack://')) return s.replace(/^turbopack:\/\/\/?(\[project\]\/)?/, '').replace(/\?.*$/, '');
  if (s.startsWith('file://')) return fileURLToPath(s);
  if (/^https?:\/\//.test(s)) {
    const u = new URL(s);
    const script = new URL(scriptUrl);
    if (u.host !== script.host) return s;
    s = decodeURIComponent(u.pathname);
    // Vite serves files outside the root as /@fs/<absolute path>, which on Windows is /@fs/C:/…
    if (s.startsWith('/@fs/')) return s.slice('/@fs'.length).replace(/^\/([A-Za-z]:\/)/, '$1');
    if (existsSync(s)) return s;
    return s.replace(/^\/+/, '');
  }
  return s.replace(/\?.*$/, '');
}

export async function resolveFrame(frame: RawFrame): Promise<SourceLocation | undefined> {
  const map = await getMap(frame.url);
  if (!map) return undefined;
  // Stack traces are 1-based for both; trace-mapping wants a 0-based column.
  const pos = originalPositionFor(map, { line: frame.line, column: Math.max(0, frame.column - 1) });
  if (pos.source == null || pos.line == null) return undefined;
  return { file: normalizeSource(pos.source, frame.url), line: pos.line, column: (pos.column ?? 0) + 1 };
}

export function resolveFrames(frames: RawFrame[]): Promise<(SourceLocation | null)[]> {
  return Promise.all(frames.map((f) => resolveFrame(f).then((r) => r ?? null)));
}
