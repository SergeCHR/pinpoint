import { describe, expect, test } from 'bun:test';
import { type AnimationCapture, renderSnip, type Snip } from '@pinpoint/shared';

const snip = (animations?: AnimationCapture[], frozen?: boolean): Snip => ({
  v: 1,
  id: 's1',
  n: 1,
  kind: 'element',
  createdAt: '2026-12-10T00:00:00.000Z',
  note: 'Menu feels heavy on the way in',
  tabId: 1,
  page: { url: 'http://localhost:5173/', title: 'p', viewport: { width: 1280, height: 800 }, dpr: 2, colorScheme: 'light', scroll: { x: 0, y: 0 } },
  element: {
    selector: '.menu li:nth-child(2)',
    descriptor: 'li',
    ancestors: [],
    html: '<li>Changelog</li>',
    htmlTruncated: false,
    styles: {},
    box: { padding: [6, 8, 6, 8], border: [0, 0, 0, 0], margin: [0, 0, 0, 0] },
    rect: { x: 0, y: 0, width: 140, height: 30 },
    siblings: { before: [], after: [] },
    animations,
  },
  screenshot: { crop: { x: 0, y: 0, width: 1, height: 1 }, truncated: false },
  frozen,
});

const base = { delay: 0, iterations: 1, direction: 'normal', fill: 'auto', playState: 'paused' } as const;

describe('renderSnip animations', () => {
  test('a two-keyframe animation reads as from → to per property, with where it is', () => {
    const md = renderSnip(
      snip(
        [
          {
            ...base,
            kind: 'animation',
            name: 'menu-in',
            on: 'ul.menu',
            duration: 180,
            easing: 'ease-in',
            progress: 0.4,
            keyframes: [
              { offset: 0, values: { opacity: '0', transform: 'translateY(-6px) scale(0.96)' } },
              { offset: 1, values: {} },
            ],
          },
        ],
        true,
      ),
    );
    expect(md).toContain('_Snipped with the page frozen: hover states held, animations paused._');
    expect(md).toContain('Animations at the moment of the snip:');
    expect(md).toContain('- animation `menu-in` — 180ms ease-in; paused 72ms in (40%) · on `ul.menu`');
    expect(md).toContain('  - opacity: 0 → (underlying)');
    expect(md).toContain('  - transform: translateY(-6px) scale(0.96) → (underlying)');
  });

  test('more keyframes get a line each; repeats and pseudo-elements are named', () => {
    const md = renderSnip(
      snip([
        {
          ...base,
          kind: 'web-animation',
          pseudo: '::before',
          duration: 2000,
          easing: 'linear',
          delay: 100,
          iterations: 'infinite',
          direction: 'alternate',
          playState: 'running',
          playbackRate: 0.25,
          progress: 0.5,
          iteration: 2,
          keyframes: [
            { offset: 0, easing: 'ease-out', values: { scale: '1' } },
            { offset: 0.5, values: { scale: '1.1' } },
            { offset: 1, values: { scale: '1' } },
          ],
        },
      ]),
    );
    expect(md).not.toContain('page frozen');
    expect(md).toContain('- web-animation — 2000ms linear, delay 100ms, infinite, alternate, playback rate 0.25; running 1000ms in (50%) of iteration 3 · on `::before`');
    expect(md).toContain('  - 0%: scale: 1 (ease-out)');
    expect(md).toContain('  - 50%: scale: 1.1');
  });

  test("a transition's fill is the browser's, not the author's, so it is left out", () => {
    const md = renderSnip(snip([{ ...base, kind: 'transition', name: 'opacity', duration: 200, easing: 'ease-out', fill: 'backwards', keyframes: [] }]));
    expect(md).toContain('- transition `opacity` — 200ms ease-out; paused');
    expect(md).not.toContain('fill');
  });

  test('no animations, no section', () => {
    expect(renderSnip(snip())).not.toContain('Animations');
  });
});
