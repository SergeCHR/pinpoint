import type { InkMark, Snip } from '@pinpoint/shared';
import { toBackground } from './messages';

const NS = 'http://www.w3.org/2000/svg';

/** What a row can honestly say about a snip: a name, and either a source line or only a size. */
export interface Ident {
  name: string;
  /** The name is a CSS descriptor, not a component. */
  mono: boolean;
  descriptor: string;
  dims: string;
  source?: { file: string; line: number; full: string };
  /** React reported the component but not where it was written. */
  unresolved: boolean;
}

export function ident(s: Snip): Ident {
  const rect = s.region?.rect ?? s.element?.rect;
  const dims = rect ? `${Math.round(rect.width)} × ${Math.round(rect.height)}` : '';
  if (s.kind === 'region') return { name: 'Region', mono: false, descriptor: 'region', dims, unresolved: false };
  const descriptor = s.element?.descriptor ?? 'element';
  const react = s.element?.react;
  const comp = react?.components[0];
  if (!comp) return { name: descriptor, mono: true, descriptor, dims, unresolved: false };
  const src = react.source;
  return {
    name: comp,
    mono: false,
    descriptor,
    dims,
    unresolved: !src,
    source: src && { file: src.file.replace(/^.*\//, ''), line: src.line, full: `${src.file}:${src.line}` },
  };
}

/** An SVG covering a crop of `w`×`h` CSS px; marks are in the same units, so it draws at any size. */
export function inkSvg(w: number, h: number): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ink');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

export function drawInk(svg: SVGSVGElement, ink: InkMark[]) {
  svg.replaceChildren(
    ...ink.map((m) => {
      if (m.t === 'box') {
        const r = document.createElementNS(NS, 'rect');
        for (const [k, v] of Object.entries({ x: m.x, y: m.y, width: m.w, height: m.h, rx: 3 })) r.setAttribute(k, String(v));
        return r;
      }
      const p = document.createElementNS(NS, 'path');
      // A lone point still shows as a dot: a zero-length segment with round caps.
      const pts = m.pts.length === 1 ? [m.pts[0]!, m.pts[0]!] : m.pts;
      p.setAttribute('d', pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(''));
      return p;
    }),
  );
}

function blobFromBase64(b64: string, type: string): Blob {
  return new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
}

const bitmaps = new Map<string, Promise<ImageBitmap | null>>();

/**
 * The full-size screenshot, falling back to the small thumbnail. Decoded straight into a bitmap and drawn on a
 * canvas: an <img> with a data: or blob: URL would be subject to the page's CSP.
 */
export function loadShot(id: string, thumb: string | undefined): Promise<ImageBitmap | null> {
  let p = bitmaps.get(id);
  if (p) return p;
  p = toBackground<string>({ t: 'snip:image', id })
    .then((b64) => createImageBitmap(blobFromBase64(b64, 'image/png')))
    .catch(() => {
      bitmaps.delete(id); // retry the full image next time, e.g. once the daemon is back
      const m = thumb?.match(/^data:([^;]+);base64,(.*)$/);
      return m ? createImageBitmap(blobFromBase64(m[2]!, m[1]!)) : null;
    })
    .catch(() => null);
  bitmaps.set(id, p);
  return p;
}

/** Drop decoded screenshots of snips that are gone. */
export function forgetShots(keep: Set<string>) {
  for (const [id, p] of bitmaps) {
    if (keep.has(id)) continue;
    bitmaps.delete(id);
    void p.then((b) => b?.close());
  }
}

/** Fit a crop into a `w`×`h` box, centred, like object-fit: contain. */
export function fitBox(crop: { width: number; height: number }, w: number, h: number) {
  const sc = Math.min(w / crop.width, h / crop.height);
  const width = crop.width * sc;
  const height = crop.height * sc;
  return { x: (w - width) / 2, y: (h - height) / 2, width, height };
}
