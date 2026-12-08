import { expect, test } from 'bun:test';
import { ACCENT, DARK, LIGHT, ON_ACCENT } from './styles';

// WCAG 2.x relative luminance and contrast ratio.
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const AA = 4.5;

test('the contrast helper matches known WCAG values', () => {
  expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 5);
  expect(contrast('#ffffff', '#ff5a1f')).toBeLessThan(3.2);
});

test('numbers on the accent (badges, row numbers, pill) pass AA', () => {
  expect(contrast(ON_ACCENT, ACCENT)).toBeGreaterThanOrEqual(AA);
});

test.each([
  ['light', LIGHT],
  ['dark', DARK],
])('every text tier passes AA on the %s material', (_, t) => {
  for (const ink of [t.ink, t.ink2, t.ink3]) expect(contrast(ink, t.mat)).toBeGreaterThanOrEqual(AA);
});
