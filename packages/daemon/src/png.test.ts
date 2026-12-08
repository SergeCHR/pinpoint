import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { decodePng, drawInk, encodePng, type Image, INK_RGB } from './png';

const white = (width: number, height: number): Image => ({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
const px = (img: Image, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

describe('png', () => {
  test('round-trips RGBA pixels', () => {
    const img = white(3, 2);
    img.data.set([10, 20, 30, 40], 4);
    const back = decodePng(encodePng(img));
    expect([back.width, back.height]).toEqual([3, 2]);
    expect([...back.data]).toEqual([...img.data]);
  });

  test('decodes RGB rows with every filter type', () => {
    // 2×5 RGB, one row per filter (None, Sub, Up, Average, Paeth), each decoding to the same pixels.
    const want = [100, 150, 200, 110, 160, 210];
    const rows = [
      [0, ...want],
      [1, 100, 150, 200, 10, 10, 10],
      [2, 0, 0, 0, 0, 0, 0],
      [3, 50, 75, 100, 5, 5, 5], // avg(left, up): 100 = 50 + (0+100)/2, 110 = 5 + (100+110)/2
      [4, 0, 0, 0, 0, 0, 0],
    ].flat();
    const chunk = (type: string, body: Uint8Array) => {
      const out = new Uint8Array(12 + body.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, body.length);
      out.set(new TextEncoder().encode(type), 4);
      out.set(body, 8);
      return out; // CRC is not checked by the decoder
    };
    const ihdr = new Uint8Array(13);
    new DataView(ihdr.buffer).setUint32(0, 2);
    new DataView(ihdr.buffer).setUint32(4, 5);
    ihdr.set([8, 2, 0, 0, 0], 8);
    const file = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(Uint8Array.from(rows))),
      chunk('IEND', new Uint8Array()),
    ]);
    const img = decodePng(file);
    for (let y = 0; y < 5; y++) expect([...px(img, 0, y), ...px(img, 1, y)]).toEqual([100, 150, 200, 255, 110, 160, 210, 255]);
  });

  test('draws pen strokes in image pixels, scaled from CSS px', () => {
    const img = white(40, 40);
    drawInk(img, [{ t: 'pen', pts: [[2, 10], [18, 10]] }], 2);
    expect(px(img, 20, 20).slice(0, 3)).toEqual(INK_RGB);
    expect(px(img, 20, 30)).toEqual([255, 255, 255, 255]);
    expect(px(img, 2, 20).slice(0, 3)).not.toEqual([255, 255, 255]); // round cap reaches past the end point
  });

  test('a single-point stroke still leaves a dot, and marks off the image are clipped', () => {
    const img = white(10, 10);
    drawInk(img, [{ t: 'pen', pts: [[5, 5]] }, { t: 'box', x: -50, y: -50, w: 200, h: 200 }], 1);
    expect(px(img, 5, 5).slice(0, 3)).toEqual(INK_RGB);
  });
});
