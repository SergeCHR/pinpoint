import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import type { FiberInfo, SourceCandidate } from '../lib/messages';

/**
 * Runs in the page's MAIN world: React's fiber expandos on DOM nodes are invisible to the
 * isolated content script. The content script tags nodes with `data-pinpoint-probe`, fires
 * `pinpoint:probe` with the token, and we answer synchronously with `pinpoint:probe-result`.
 */

interface Fiber {
  tag: number;
  type: unknown;
  return: Fiber | null;
  _debugOwner?: Fiber | null;
  _debugStack?: Error | string | null;
  _debugSource?: { fileName: string; lineNumber: number; columnNumber?: number } | null;
}

const SKIP_FN = /^(exports\.)?(jsxDEV|jsxs?|createElement|cloneElement|jsxWithValidation\w*|react[-_]stack[-_](top|bottom)[-_]frame|Object\.react[-_]stack[-_]bottom[-_]frame)$/;
const SKIP_URL = /jsx-dev-runtime|jsx-runtime|react\.development|react-dom\.development|\/node_modules\/(react|react-dom|scheduler)\/|\.vite\/deps\/(react|react-dom|react_jsx)/;
const FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$|^(?:(.*?)@)?(.+?):(\d+):(\d+)\s*$/;

function fiberOf(el: Element): Fiber | undefined {
  for (const key of Object.keys(el)) {
    if (key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')) {
      return (el as unknown as Record<string, Fiber>)[key];
    }
  }
  return undefined;
}

function nameOf(type: unknown): string | undefined {
  if (!type || typeof type === 'string') return undefined;
  const t = type as { displayName?: string; name?: string; render?: unknown; type?: unknown };
  if (typeof type === 'function') return t.displayName || t.name || undefined;
  if (typeof type === 'object') return t.displayName || nameOf(t.render) || nameOf(t.type);
  return undefined;
}

function firstUserFrame(stack: string): SourceCandidate['frame'] {
  for (const line of stack.split('\n')) {
    const m = FRAME.exec(line);
    if (!m) continue;
    const fn = m[1] ?? m[5] ?? '';
    const url = m[2] ?? m[6] ?? '';
    if (SKIP_FN.test(fn) || SKIP_URL.test(url) || !/^(https?|file):/.test(url)) continue;
    return { url, line: Number(m[3] ?? m[7]), column: Number(m[4] ?? m[8]) };
  }
  return undefined;
}

function candidateOf(f: Fiber): SourceCandidate | undefined {
  if (f._debugSource) {
    const s = f._debugSource;
    return { source: { file: s.fileName, line: s.lineNumber, column: s.columnNumber ?? 1 } };
  }
  const stack = f._debugStack;
  const text = typeof stack === 'string' ? stack : stack?.stack;
  const frame = text ? firstUserFrame(text) : undefined;
  return frame ? { frame } : undefined;
}

function inspect(el: Element): FiberInfo | undefined {
  const host = fiberOf(el);
  if (!host) return undefined;

  const components: string[] = [];
  for (let f = host.return; f && components.length < 6; f = f.return) {
    const name = nameOf(f.type);
    if (name && !components.includes(name)) components.push(name);
  }

  // Where this element's JSX was written, then where each owner was rendered: the first one
  // outside node_modules is the place to edit (chosen after source maps are resolved).
  const candidates: SourceCandidate[] = [];
  for (let f: Fiber | null | undefined = host; f && candidates.length < 8; f = f._debugOwner) {
    const c = candidateOf(f);
    if (c) candidates.push(c);
  }
  return { components, candidates };
}

export default defineUnlistedScript(() => {
  const w = window as unknown as { __pinpointFiber?: boolean };
  if (w.__pinpointFiber) return;
  w.__pinpointFiber = true;

  document.addEventListener('pinpoint:probe', (e) => {
    const token = (e as CustomEvent<string>).detail;
    if (typeof token !== 'string') return;
    const els = document.querySelectorAll(`[data-pinpoint-probe^="${CSS.escape(token)}-"]`);
    const out: Record<string, FiberInfo | undefined> = {};
    for (const el of els) {
      const key = el.getAttribute('data-pinpoint-probe')!;
      try {
        out[key] = inspect(el);
      } catch {
        out[key] = undefined;
      }
    }
    document.dispatchEvent(new CustomEvent('pinpoint:probe-result', { detail: JSON.stringify(out) }));
  });
});
