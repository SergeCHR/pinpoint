import { describe, expect, test } from 'bun:test';
import { clampToViewport, placeLabel } from './geometry';

const vp = { width: 1440, height: 900 };

describe('clampToViewport', () => {
  test('a box centred on its saved position stays where it is when it fits', () => {
    expect(clampToViewport({ x: 0.5, y: 0.5 }, { width: 320, height: 400 }, vp)).toEqual({ x: 560, y: 250 });
  });

  test('the default right-edge tray at max height keeps its bottom 8px above the viewport edge', () => {
    // 640px tall, centred on 450 would span 130..770; at the right edge x is pushed in to 1440-320-8.
    expect(clampToViewport({ x: 1, y: 0.5 }, { width: 320, height: 640 }, vp)).toEqual({ x: 1112, y: 130 });
  });

  test('a tray dragged near the bottom is pushed up as it grows', () => {
    expect(clampToViewport({ x: 1, y: 0.95 }, { width: 320, height: 640 }, vp)).toEqual({ x: 1112, y: 252 });
  });

  test('a box taller than the viewport pins to the top margin', () => {
    expect(clampToViewport({ x: 0, y: 0.5 }, { width: 320, height: 1000 }, vp)).toEqual({ x: 8, y: 8 });
  });
});

describe('placeLabel', () => {
  const label = { width: 200, height: 20 };

  test('sits just above the element when there is room', () => {
    expect(placeLabel({ x: 100, y: 300, width: 50, height: 40 }, label, vp)).toEqual({ x: 100, y: 278 });
  });

  test('drops below an element at the top of the viewport', () => {
    expect(placeLabel({ x: 100, y: 10, width: 50, height: 40 }, label, vp)).toEqual({ x: 100, y: 54 });
  });

  test('is pulled left for an element at the right edge', () => {
    expect(placeLabel({ x: 1400, y: 300, width: 40, height: 40 }, label, vp)).toEqual({ x: 1236, y: 278 });
  });

  test('goes inside the top of an element taller than the viewport', () => {
    expect(placeLabel({ x: 0, y: -200, width: 1440, height: 2000 }, label, vp)).toEqual({ x: 4, y: 4 });
  });

  test('goes inside the top of an element that runs off the bottom', () => {
    expect(placeLabel({ x: 100, y: 10, width: 300, height: 1000 }, label, vp)).toEqual({ x: 100, y: 14 });
  });
});
