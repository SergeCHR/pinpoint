import { deflateSync, inflateSync } from 'node:zlib';
import type { InkMark } from '@pinpoint/shared';

/** 8-bit RGBA, row-major. */
export interface Image {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The overlay's accent, oklch(0.58 0.2 37), so marks look the same as they did in the viewer. */
export const INK_RGB = [214, 59, 0];
/** Stroke width in CSS px. A little heavier than on screen, so marks survive the agent downscaling the image. */
const INK_WIDTH = 3;

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Decodes the PNGs Chrome's canvas produces: 8-bit RGB or RGBA, not interlaced. Anything else throws. */
export function decodePng(file: Uint8Array): Image {
  if (!SIGNATURE.every((b, i) => file[i] === b)) throw new Error('not a PNG');
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  for (let at = 8; at < file.length; ) {
    const len = dv.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    const body = file.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(at + 8);
      height = dv.getUint32(at + 12);
      const [depth, colour, , , interlace] = body.subarray(8, 13);
      channels = colour === 6 ? 4 : colour === 2 ? 3 : 0;
      if (depth !== 8 || !channels || interlace) throw new Error(`unsupported PNG (depth ${depth}, colour type ${colour}, interlace ${interlace})`);
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const up = y ? rows.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels]! : 0;
      const b = up[i]!;
      const c = i >= channels ? up[i - channels]! : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = (src[i]! + pred) & 0xff;
    }
  }
  if (channels === 4) return { width, height, data: rows };
  const data = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    data.set(rows.subarray(p * 3, p * 3 + 3), p * 4);
    data[p * 4 + 3] = 255;
  }
  return { width, height, data };
}

export function encodePng({ width, height, data }: Image): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, body.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(body, 8);
    dv.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Uint8Array.from(SIGNATURE), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}

type Segment = [number, number, number, number];

function segments(m: InkMark, scale: number): Segment[] {
  if (m.t === 'box') {
    const [x0, y0, x1, y1] = [m.x, m.y, m.x + m.w, m.y + m.h].map((v) => v * scale) as [number, number, number, number];
    return [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
  }
  const pts = m.pts.map(([x, y]) => [x * scale, y * scale] as const);
  if (pts.length === 1) return [[pts[0]![0], pts[0]![1], pts[0]![0], pts[0]![1]]];
  return pts.slice(1).map((p, i) => [pts[i]![0], pts[i]![1], p[0], p[1]]);
}

/**
 * Draws marks (CSS px from the crop's corner) onto `img` in place, `scale` image px per CSS px.
 * Each mark is one antialiased coverage mask, so overlapping segments of a stroke don't darken where they meet.
 */
export function drawInk(img: Image, ink: InkMark[], scale: number) {
  const half = (INK_WIDTH * scale) / 2;
  for (const mark of ink) {
    const segs = segments(mark, scale);
    const xs = segs.flatMap((s) => [s[0], s[2]]);
    const ys = segs.flatMap((s) => [s[1], s[3]]);
    const left = Math.max(0, Math.floor(Math.min(...xs) - half - 1));
    const top = Math.max(0, Math.floor(Math.min(...ys) - half - 1));
    const right = Math.min(img.width, Math.ceil(Math.max(...xs) + half + 1));
    const bottom = Math.min(img.height, Math.ceil(Math.max(...ys) + half + 1));
    if (right <= left || bottom <= top) continue;
    const mw = right - left;
    const mask = new Float32Array(mw * (bottom - top));
    for (const [ax, ay, bx, by] of segs) {
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const x0 = Math.max(left, Math.floor(Math.min(ax, bx) - half - 1));
      const x1 = Math.min(right, Math.ceil(Math.max(ax, bx) + half + 1));
      const y0 = Math.max(top, Math.floor(Math.min(ay, by) - half - 1));
      const y1 = Math.min(bottom, Math.ceil(Math.max(ay, by) + half + 1));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const px = x + 0.5 - ax;
          const py = y + 0.5 - ay;
          const t = len2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / len2)) : 0;
          const d = Math.hypot(px - t * dx, py - t * dy);
          const cov = Math.min(1, Math.max(0, half + 0.5 - d));
          const i = (y - top) * mw + (x - left);
          if (cov > mask[i]!) mask[i] = cov;
        }
      }
    }
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const cov = mask[(y - top) * mw + (x - left)]!;
        if (!cov) continue;
        const p = (y * img.width + x) * 4;
        for (let c = 0; c < 3; c++) img.data[p + c] = Math.round(img.data[p + c]! * (1 - cov) + INK_RGB[c]! * cov);
        img.data[p + 3] = Math.round(img.data[p + 3]! + (255 - img.data[p + 3]!) * cov);
      }
    }
  }
}
