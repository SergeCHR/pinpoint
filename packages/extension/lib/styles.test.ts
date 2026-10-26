import { expect, test } from 'bun:test';
import { ACCENT, FIELD_BG, MUTED, ON_ACCENT, SURFACE, SURFACE_HOVER } from './styles';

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

test('text on the accent (badges, hover label, Send) passes AA', () => {
  expect(contrast(ON_ACCENT, ACCENT)).toBeGreaterThanOrEqual(AA);
});

test('muted text (hint, empty state, placeholders) passes AA on the tray and in fields', () => {
  expect(contrast(MUTED, SURFACE)).toBeGreaterThanOrEqual(AA);
  expect(contrast(MUTED, FIELD_BG)).toBeGreaterThanOrEqual(AA);
});

test('accent-coloured text on the tray passes AA, also on hovered buttons', () => {
  expect(contrast(ACCENT, SURFACE)).toBeGreaterThanOrEqual(AA);
  expect(contrast(ACCENT, SURFACE_HOVER)).toBeGreaterThanOrEqual(AA);
});
