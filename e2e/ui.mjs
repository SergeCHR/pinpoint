// UI acceptance test for the in-page tray and overlay, in real headless Chromium.
// Prereqs: same as smoke.mjs (`bun run daemon`, `bun run playground`, `bun run build:ext:e2e`).
// Usage: node e2e/ui.mjs [chromium-path]
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const EXT = new URL('../packages/extension/.output-e2e/chrome-mv3', import.meta.url).pathname;
const PAGE_URL = 'http://localhost:5173/';
const VP = { width: 1280, height: 900 };
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'pinpoint-ui-')), {
  executablePath: process.argv[2] ?? '/usr/bin/chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--headless=new'],
  viewport: VP,
  permissions: ['clipboard-read', 'clipboard-write'],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Accessibility.enable');
const step = (s) => console.log(`✓ ${s}`);
const wait = (ms) => page.waitForTimeout(ms);

async function activate() {
  await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://localhost:5173/*' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['/fiber.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['/overlay.js'] });
    await chrome.storage.session.set({ active: [tab.id] });
    await chrome.tabs.sendMessage(tab.id, { t: 'activate' });
  });
  await wait(400);
  shadow = undefined;
}

// ---------- reaching into the closed shadow root over CDP ----------

let shadow;
async function shadowId() {
  if (shadow) return shadow;
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  let host;
  const walk = (n) => {
    if (n.nodeName === 'PINPOINT-ROOT') host = n;
    for (const c of n.children ?? []) if (!host) walk(c);
  };
  walk(root);
  assert.ok(host, 'overlay is mounted');
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: host.shadowRoots[0].backendNodeId });
  return (shadow = object.objectId);
}

/** Run `fn` with `this` = the overlay's shadow root. */
async function ui(fn, ...args) {
  const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
    objectId: await shadowId(),
    functionDeclaration: fn.toString(),
    arguments: args.map((value) => ({ value })),
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

/** The box once the overlay's entrance animations have finished, so a scale-in (its own or the tray's) doesn't read as movement. */
const settledRect = async (sel) => {
  await ui(function () {
    const finite = this.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
    return Promise.all(finite.map((a) => a.finished));
  });
  return rect(sel);
};

const rect = (sel) =>
  ui(function (sel) {
    const r = this.querySelector(sel).getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right };
  }, sel);

/** Accessible name, role and pressed state, as the browser computes them for assistive tech. */
async function ax(sel) {
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    objectId: await shadowId(),
    functionDeclaration: 'function (sel) { return this.querySelector(sel); }',
    arguments: [{ value: sel }],
  });
  const { node } = await cdp.send('DOM.describeNode', { objectId: result.objectId });
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false });
  const n = nodes[0];
  return { name: n.name?.value, role: n.role?.value, pressed: n.properties?.find((p) => p.name === 'pressed')?.value.value };
}

async function click(sel) {
  const r = await rect(sel);
  await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
}

const focused = () => ui(function () { return this.activeElement ? this.activeElement.className.split(' ')[0] || this.activeElement.localName : null; });

// ---------- seeding the batch through the background's storage + state message ----------

const fakeSnip = (n, selector, extra = {}) => ({
  v: 1,
  id: `e2e-${n}`,
  n,
  kind: 'element',
  createdAt: new Date().toISOString(),
  note: '',
  tabId: 1,
  page: { url: PAGE_URL, title: 'p', viewport: VP, dpr: 1, colorScheme: 'light', scroll: { x: 0, y: 0 } },
  element: {
    selector, descriptor: selector, ancestors: [], html: '', htmlTruncated: false, styles: {},
    box: { padding: [0, 0, 0, 0], border: [0, 0, 0, 0], margin: [0, 0, 0, 0] },
    rect: { x: 0, y: 0, width: 1, height: 1 }, siblings: { before: [], after: [] },
  },
  screenshot: { crop: { x: 0, y: 0, width: 1, height: 1 }, truncated: false },
  ...extra,
});
const TARGETS = ['.hero-title', '.hero-sub', '.menu-trigger', '.card-name', '.card-price', '.card-cta', '.card-features', '.pricing'];
const snips = (count) => Array.from({ length: count }, (_, i) => fakeSnip(i + 1, TARGETS[i % TARGETS.length]));

async function seed(list, extra = {}) {
  await sw.evaluate(
    async ({ list, extra }) => {
      const prev = (await chrome.storage.local.get('batch')).batch;
      const batch = { v: 1, id: prev?.id ?? 'e2e', createdAt: new Date().toISOString(), message: '', ...extra, snips: list };
      await chrome.storage.local.set({ batch });
      const [tab] = await chrome.tabs.query({ url: 'http://localhost:5173/*' });
      await chrome.tabs.sendMessage(tab.id, { t: 'state', state: { batch, thumbs: {}, daemon: true } });
    },
    { list, extra },
  );
  await wait(150);
}
const storedBatch = () => sw.evaluate(async () => (await chrome.storage.local.get('batch')).batch);

// ---------- contrast ----------

const parseRgb = (s) => s.match(/[\d.]+/g).slice(0, 3).map(Number);
const lum = (rgb) => {
  const [r, g, b] = rgb.map((c) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(parseRgb(a)), lum(parseRgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const colours = (sel, bgSel = sel, pseudo = null) =>
  ui(function (sel, bgSel, pseudo) {
    const fg = getComputedStyle(this.querySelector(sel), pseudo).color;
    let el = this.querySelector(bgSel);
    let bg = 'rgba(0, 0, 0, 0)';
    while (el && /rgba\(.*, 0\)$|transparent/.test((bg = getComputedStyle(el).backgroundColor))) el = el.parentElement;
    return { fg, bg };
  }, sel, bgSel, pseudo);

// =====================================================================

await page.goto(PAGE_URL);
await page.waitForSelector('.card-cta');
await activate();
await seed([]);

// ---------- 00 opens collapsed ----------
{
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.pill')).display === 'flex' && getComputedStyle(this.querySelector('.tray')).display === 'none'; }), 'opens as the pill');
  assert.equal((await ax('.pill .expand')).name, 'Expand pinpoint, 0 snips');
  assert.ok(await ui(function () { return this.querySelector('.pill button[aria-label="Copy the batch"]').disabled; }), 'copy is disabled with no snips');
  await click('.pill .expand');
  step('00 opens as the collapsed pill; its expand button opens the tray');
}

// ---------- 01 tray stays on-screen ----------
{
  const inside = async (sel) => {
    const r = await settledRect(sel);
    assert.ok(r.y >= 8 - 0.5 && r.bottom <= VP.height - 8 + 0.5 && r.x >= 8 - 0.5 && r.right <= VP.width - 8 + 0.5, `${sel} inside viewport: ${JSON.stringify(r)}`);
    return r;
  };
  await seed(snips(1));
  const small = await inside('.tray');
  await seed(snips(20));
  const big = await inside('.tray');
  assert.ok(big.height > small.height + 200, `tray grew (${small.height} → ${big.height})`);
  await inside('.foot .primary');
  await seed(snips(1));
  const back = await rect('.tray');
  assert.ok(Math.abs(back.y - small.y) < 1 && Math.abs(back.height - small.height) < 1, 'shrinking returns to the saved position');

  const head = await rect('.tray-head');
  await page.mouse.move(head.x + 120, head.y + 10);
  await page.mouse.down();
  await page.mouse.move(head.x + 120, VP.height - 20, { steps: 6 });
  await page.mouse.up();
  await seed(snips(20));
  await inside('.tray');
  await inside('.foot .primary');

  await click('button[aria-label="Collapse"]');
  await seed(snips(9));
  const p9 = await inside('.pill');
  await seed(snips(10));
  const p10 = await inside('.pill');
  assert.ok(Math.abs(p10.bottom - p9.bottom) < 1 || p10.bottom <= VP.height - 8, 'pill keeps its margin');
  step('01 tray and pill re-clamp as they grow and shrink');
}

// ---------- 02 pill keyboard reachable ----------
{
  // Still collapsed from above, with 10 snips.
  const a = await ax('.pill .expand');
  assert.equal(a.role, 'button');
  assert.equal(a.name, 'Expand pinpoint, 10 snips');

  await page.reload();
  await page.waitForSelector('.card-cta');
  await wait(1200);
  shadow = undefined;
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.pill')).display !== 'none'; }), 'collapsed state survives reload');
  let reached = false;
  for (let i = 0; i < 40 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = (await focused()) === 'expand';
  }
  assert.ok(reached, 'Tab reaches the pill');
  const ring = await ui(function () { const p = this.querySelector('.pill .expand'); return p.matches(':focus-visible') && getComputedStyle(p).outlineStyle; });
  assert.equal(ring, 'solid', 'pill shows a focus ring');
  await page.keyboard.press('Enter');
  await wait(100);
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.tray')).display === 'flex'; }), 'Enter expands');
  assert.equal(await focused(), 'icon', 'focus moves to the Collapse button');
  await page.keyboard.press(' ');
  await wait(100);
  assert.equal(await focused(), 'expand', 'collapsing by keyboard focuses the expand button');
  await page.keyboard.press(' ');
  await wait(100);
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.tray')).display === 'flex'; }), 'Space expands');

  await click('button[aria-label="Pause picking"]');
  await click('button[aria-label="Collapse"]');
  assert.equal((await ax('.pill .expand')).name, 'Expand pinpoint, 10 snips, paused');
  const pillPause = await ax('.pill button.pause');
  assert.deepEqual([pillPause.name, pillPause.pressed], ['Resume picking', 'true'], 'the pill pause mirrors the tray');
  const before = await rect('.pill');
  await page.mouse.move(before.x + 20, before.y + 10);
  await page.mouse.down();
  await page.mouse.move(before.x - 200, before.y - 150, { steps: 6 });
  await page.mouse.up();
  await wait(100);
  const after = await rect('.pill');
  assert.ok(Math.abs(after.x - before.x) > 100, 'drag moves the pill');
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.pill')).display !== 'none'; }), 'drag does not expand');
  assert.equal(await focused(), null, 'a pill drag leaves nothing focused for Space to press');
  await click('.pill .expand');
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.tray')).display === 'flex'; }), 'click expands');
  await click('button[aria-label="Resume picking"]');
  step('02 pill expands by keyboard and mouse, mirrors pause; drag still moves it');
}

// ---------- 03 labelled icon buttons ----------
{
  await seed(snips(3));
  await wait(400); // let the tray's entrance animation (a scale) finish before measuring
  const pause = await ax('.tray-head button.pause');
  assert.deepEqual([pause.name, pause.pressed], ['Pause picking', 'false']);
  assert.equal((await ax('button[title="Collapse"]')).name, 'Collapse');
  assert.equal((await ax('button[title="Close pinpoint on this tab"]')).name, 'Close pinpoint on this tab');
  assert.equal((await ax('.item button[title="Remove"]')).name, 'Remove #1');
  assert.equal((await ax('.item button[data-view]')).name, 'Zoom and mark up #1');
  const icons = await ui(function () {
    return [...this.querySelectorAll('.tray button.icon')].map((b) => {
      const r = b.getBoundingClientRect();
      const svg = b.querySelector('svg').getBoundingClientRect();
      // ::before extends the hit area past the visible box.
      const grow = -parseFloat(getComputedStyle(b, '::before').top) * 2 || 0;
      return { text: b.textContent.trim(), w: r.width + grow, h: r.height + grow, svg: [svg.width, svg.height], title: b.title };
    });
  });
  for (const i of icons) {
    assert.equal(i.text, '', 'no glyph text');
    assert.ok(i.w >= 24 && i.h >= 24, `hit area ≥ 24px (${i.w}×${i.h})`);
    assert.deepEqual(i.svg, [14, 14]);
    assert.ok(i.title, 'tooltip kept');
  }
  const w1 = (await rect('.tray-head button.pause')).width;
  await click('.tray-head button.pause');
  const resumed = await ax('.tray-head button.pause');
  assert.deepEqual([resumed.name, resumed.pressed], ['Resume picking', 'true']);
  assert.equal((await rect('.tray-head button.pause')).width, w1, 'pause toggle keeps its width');
  await click('.tray-head button.pause');
  step('03 icon buttons: SVG, named, pressed state, 24px hit areas');
}

// ---------- 04 space does not re-press buttons ----------
{
  const passthroughWhileSpace = async () => {
    await page.keyboard.down(' ');
    await wait(80);
    const on = await ui(function () { return this.querySelector('.layer').classList.contains('passthrough'); });
    await page.keyboard.up(' ');
    await wait(80);
    return on;
  };
  await click('.tray-head button.pause'); // pause
  await click('.tray-head button.pause'); // resume
  assert.ok(await passthroughWhileSpace(), 'Space after clicking Resume is passthrough');
  assert.equal((await ax('.tray-head button.pause')).pressed, 'false', 'still not paused');

  await click('.foot button:not(.primary)'); // arms "Clear all?"
  await page.keyboard.press(' ');
  await wait(150);
  assert.equal((await storedBatch()).snips.length, 3, 'Space did not confirm Clear all');

  await page.keyboard.press('Escape');
  await ui(function () { this.querySelector('.tray-head button.pause').focus(); });
  await page.keyboard.press('Tab');
  const viaKeyboard = await ui(function () { const b = this.activeElement; return [b?.ariaLabel, b?.matches(':focus-visible')]; });
  assert.deepEqual(viaKeyboard, ['Collapse', true], 'Tab reaches tray buttons with a focus ring');
  await page.keyboard.press('Enter');
  assert.equal(await focused(), 'expand', 'Enter activates');
  await page.keyboard.press('Enter');
  step('04 mouse clicks drop focus; keyboard activation still works (Send checked below)');
}

// ---------- 05 ledger rows, screenshot preview, mark-up viewer ----------
{
  const crop = { x: 0, y: 0, width: 200, height: 100 };
  const withReact = (n, sel, react, extra = {}) => {
    const s = fakeSnip(n, sel, { screenshot: { crop, truncated: false }, ...extra });
    s.element.react = react;
    s.element.rect = { x: 0, y: 0, width: 120, height: 32 };
    return s;
  };
  await seed([
    withReact(1, '.hero-title', { components: ['Hero', 'App'], source: { file: 'src/features/pricing/components/PricingCardFeatureListItemWithAVeryLongName.tsx', line: 142, column: 3 } }),
    withReact(2, '.card-name', { components: ['PricingCard'] }),
    { ...fakeSnip(3, '.pricing'), kind: 'region', element: undefined, region: { rect: { x: 10, y: 10, width: 400, height: 100 }, elements: [], elementsTruncated: false }, screenshot: { crop, truncated: false } },
    withReact(4, '.nope', { components: ['Toast'] }, { page: { ...fakeSnip(0, '').page, url: 'http://localhost:5173/settings' } }),
  ]);
  const row = (n, sel) => ui(function (n, sel) { const el = this.querySelector(`.item[data-item="${n}"] ${sel}`); return el ? { text: el.textContent, clipped: el.scrollWidth > el.clientWidth } : null; }, n, sel);
  assert.equal((await row(1, '.name')).text, 'Hero');
  assert.ok((await row(1, '.loc .file')).clipped, 'a long file name truncates');
  assert.ok(!(await row(1, '.loc .ln')).clipped && (await row(1, '.loc .ln')).text === ':142', 'the line number never does');
  assert.equal((await row(1, '.dims')).text, '120 × 32');
  assert.match((await row(2, '.sub')).text, /No source line/);
  assert.equal((await row(3, '.name')).text, 'Region');
  assert.equal((await row(3, '.sub')).text, '400 × 100', 'a region shows only its size');
  assert.equal((await row(4, '.where')).text, 'on /settings');
  assert.equal((await ax('.item[data-item="1"] .loc')).name, 'Copy source path src/features/pricing/components/PricingCardFeatureListItemWithAVeryLongName.tsx:142');

  // The preview waits for intent, sits beside the tray, and lights the snip's badge.
  const name = await rect('.item[data-item="1"] .name');
  await page.mouse.move(name.x + 5, name.y + 5, { steps: 2 });
  await wait(100);
  assert.ok(!(await ui(function () { return this.querySelector('.peek').classList.contains('show'); })), 'no preview before the intent delay');
  await wait(300);
  assert.ok(await ui(function () { return this.querySelector('.peek').classList.contains('show'); }), 'preview shows after the delay');
  const [peek, tray] = [await rect('.peek'), await rect('.tray')];
  assert.ok(peek.right <= tray.x || peek.x >= tray.right, `preview beside the tray: ${JSON.stringify({ peek, tray })}`);
  const row1 = await rect('.item[data-item="1"]');
  const off = peek.y + peek.height / 2 - (row1.y + row1.height / 2);
  assert.ok(Math.abs(off) < 2 || (off > 0 && Math.abs(peek.y - 8) < 2), `preview centred on its row (off by ${off})`);
  assert.ok(await ui(function () { return [...this.querySelectorAll('.badge[data-lit]')].map((b) => b.textContent).join() === '1'; }), 'hovered row lights its badge');
  const name2 = await rect('.item[data-item="2"] .name');
  await page.mouse.move(name2.x + 5, name2.y + 5, { steps: 2 });
  await wait(40);
  assert.equal(await ui(function () { return this.querySelector('.peek').dataset.item; }), '2', 'once open, the preview switches rows at once');

  // The viewer: modal, focus inside, Pen by default, a stroke is stored, Esc returns focus to the row.
  await click('.item[data-item="1"] [data-view]');
  await wait(400);
  assert.ok(await ui(function () { return !!this.querySelector('.viewer') && this.activeElement === this.querySelector('.vpanel'); }), 'viewer focuses its panel');
  assert.equal((await ax('.vpanel')).role, 'dialog');
  assert.equal((await ax('.tools button[aria-label="Pen (P)"]')).pressed, 'true', 'Pen is the default with no marks');
  const st = await rect('.stage');
  await page.mouse.move(st.x + st.width / 2 - 60, st.y + st.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(st.x + st.width / 2 - 60 + i * 15, st.y + st.height / 2 + (i % 2) * 8);
  await page.mouse.up();
  await page.keyboard.press('b');
  assert.equal((await ax('.tools button[aria-label="Box (B)"]')).pressed, 'true', 'B picks the box tool');
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
  assert.ok(await ui(function () { return this.querySelector('.viewer').contains(this.activeElement); }), 'Tab stays inside the viewer');
  await page.keyboard.press('Escape');
  await wait(600);
  assert.ok(!(await ui(function () { return !!this.querySelector('.viewer'); })), 'Esc closes the viewer');
  assert.equal(await ui(function () { return this.activeElement?.dataset.view; }), '1', 'focus returns to the row');
  const ink = (await storedBatch()).snips.find((x) => x.n === 1).ink;
  assert.equal(ink.length, 1, 'the stroke is stored');
  assert.equal(ink[0].t, 'pen');
  assert.ok(ink[0].pts.every(([x, y]) => x >= 0 && x <= 200 && y >= 0 && y <= 100), `marks are in crop coordinates: ${JSON.stringify(ink[0].pts)}`);
  assert.ok(await ui(function () { return !!this.querySelector('.item[data-item="1"] .marked'); }), 'the row shows it is marked up');
  await page.mouse.move(VP.width - 5, VP.height - 5);
  await ui(function () { this.activeElement?.blur(); });
  step('05 ledger rows, intent-delayed preview, mark-up viewer');
}

// ---------- 06 contrast ----------
{
  await page.mouse.move(40, 30);
  await wait(80);
  const checks = {
    badge: await colours('.badge'),
    'hover label': await colours('.hover-label'),
    send: await colours('.foot .primary'),
    'row number': await colours('.item .tn'),
    'source line': await colours('.item .sub', '.tray'),
    placeholder: await colours('.item textarea', '.tray', '::placeholder'),
    'daemon hint': await colours('.daemon-note', '.tray'),
  };
  for (const [name, { fg, bg }] of Object.entries(checks)) {
    const c = contrast(fg, bg);
    assert.ok(c >= 4.5, `${name} contrast ${c.toFixed(2)} (${fg} on ${bg})`);
  }
  await seed([]);
  const empty = await colours('.empty', '.tray');
  assert.ok(contrast(empty.fg, empty.bg) >= 4.5, 'empty state contrast');
  const mark = await ui(function () { return getComputedStyle(this.querySelector('.hover')).boxShadow; });
  assert.match(mark, /rgb\(214, 59, 0\)/, 'hover ring uses the accent');
  step('06 text contrast ≥ 4.5:1');
}

// ---------- 07 marks loop ----------
{
  await page.mouse.move(VP.width - 5, VP.height - 5);
  await seed(snips(20));
  await wait(200);
  // Test 04 armed "Clear all?"; its 3s timer disarming it isn't an idle frame.
  while (await ui(function () { return !!this.querySelector('[data-armed]'); })) await wait(100);
  const idle = await ui(function () {
    return new Promise((resolve) => {
      const layer = this.querySelector('.layer');
      let mutations = 0;
      const nodes = layer.querySelectorAll('.mark, .badge').length;
      const mo = new MutationObserver((list) => (mutations += list.length));
      mo.observe(layer, { subtree: true, childList: true, attributes: true, characterData: true });
      setTimeout(() => {
        mo.disconnect();
        resolve({ mutations, nodes, after: layer.querySelectorAll('.mark, .badge').length });
      }, 600);
    });
  });
  assert.equal(idle.mutations, 0, 'idle frames write nothing');
  assert.equal(idle.nodes, idle.after);

  await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack', transferMode: 'ReturnAsStream' });
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, 40);
    await wait(30);
  }
  await page.mouse.wheel(0, -400);
  for (const sel of ['.hero-title', '.hero-sub', '.card-name', '.card-price', '.card-cta', '.pricing']) {
    const b = await page.locator(sel).first().boundingBox();
    await page.mouse.move(b.x + 5, b.y + 5, { steps: 3 });
    await wait(40);
  }
  await page.mouse.move(VP.width - 5, VP.height - 5);
  await wait(200);
  const events = await new Promise((resolve) => {
    cdp.once('Tracing.tracingComplete', async ({ stream }) => {
      let data = '';
      for (;;) {
        const chunk = await cdp.send('IO.read', { handle: stream });
        data += chunk.data;
        if (chunk.eof) break;
      }
      resolve(JSON.parse(data).traceEvents ?? JSON.parse(data));
    });
    void cdp.send('Tracing.end');
  });
  // A layout or style recalc that carries a JS stack was forced synchronously by script.
  const forcedBy = (name) => events.filter((e) => e.name === name && (e.args?.beginData ?? e.args?.data)?.stackTrace?.length);
  const describe = (list) => JSON.stringify(list.map((f) => (f.args.beginData ?? f.args.data).stackTrace.map((t) => t.functionName)));
  assert.ok(events.filter((e) => e.name === 'FireAnimationFrame').length > 10, 'the overlay loop ran during the trace');
  assert.equal(forcedBy('Layout').length, 0, `forced layouts: ${describe(forcedBy('Layout'))}`);
  // Hovering lets the page itself dirty style (:hover rules, React opening the menu) before our frame,
  // so the first read may flush that once. The old per-snip read/write loop forced ~1800 here.
  assert.ok(forcedBy('UpdateLayoutTree').length <= 3, `forced style recalcs: ${describe(forcedBy('UpdateLayoutTree'))}`);

  const tracks = async () => {
    const want = await page.evaluate(() => {
      const r = document.querySelector('.hero-title').getBoundingClientRect();
      return { x: r.x, y: r.y };
    });
    const got = await ui(function () {
      const badge = [...this.querySelectorAll('.badge')].find((b) => b.textContent === '1' && !b.hidden);
      const mark = badge.previousElementSibling.getBoundingClientRect();
      return { x: mark.x, y: mark.y };
    });
    assert.ok(Math.abs(want.x - got.x) < 1 && Math.abs(want.y - got.y) < 1, `mark follows its element: ${JSON.stringify({ want, got })}`);
  };
  await page.mouse.wheel(0, 120);
  await wait(150);
  await tracks();
  await page.setViewportSize({ width: 1000, height: 900 });
  await wait(150);
  await tracks();
  await page.setViewportSize(VP);
  const visibleBefore = await ui(function () { return [...this.querySelectorAll('.mark')].filter((m) => !m.hidden).length; });
  // A re-render that swaps the node keeps its mark.
  await page.evaluate(() => {
    const old = document.querySelector('.hero-title');
    old.replaceWith(old.cloneNode(true));
  });
  await wait(100);
  await tracks();
  await page.evaluate(() => document.querySelector('.hero-sub').remove());
  await seed(snips(20));
  const visibleAfter = await ui(function () { return [...this.querySelectorAll('.mark')].filter((m) => !m.hidden).length; });
  assert.ok(visibleAfter < visibleBefore, 'detached element loses its mark');
  await page.reload();
  await page.waitForSelector('.card-cta');
  await wait(1200);
  shadow = undefined;
  step('07 marks: no idle writes, no forced layouts, still track elements');
}

// ---------- 08 toasts + 09 polish, with a real snip ----------
{
  await seed([]);
  const regions = await Promise.all(['.toast[role="status"]', '.toast[role="alert"]'].map((s) => ui(function (s) {
    const el = this.querySelector(s);
    const cs = getComputedStyle(el);
    return { display: cs.display, opacity: cs.opacity, pe: cs.pointerEvents };
  }, s)));
  for (const r of regions) assert.deepEqual(r, { display: 'block', opacity: '0', pe: 'none' }, 'hidden toast stays rendered and click-through');

  // Two stored-less snips: Send copies them with a warning that must go to the alert region.
  await seed(snips(2));
  await click('.foot .primary');
  await wait(300);
  const alert = await ax('.toast[role="alert"]');
  assert.equal(alert.role, 'alert');
  assert.match(await ui(function () { return this.querySelector('[role=alert]').textContent; }), /daemon/);
  assert.equal(await ui(function () { return this.querySelector('[role=status]').textContent; }), '', 'errors are not in the polite region');
  assert.equal(await ui(function () { return getComputedStyle(this.querySelector('[role=alert]')).opacity; }), '1');
  await page.keyboard.press('Space'); // after a mouse click on Send: passthrough, not a re-send
  await wait(300);
  await seed([]);

  // A real snip, then the note box.
  await page.locator('.card-featured .card-cta').click();
  await wait(700);
  const hints = await ui(function () { return this.querySelector('.note-foot').textContent; });
  assert.match(hints, /Save.*New line.*Discard/);
  assert.equal((await ax('.note textarea')).name, 'Note for #1');
  await page.keyboard.type('CTA is taller');
  await page.keyboard.press('Enter');
  await wait(1200);

  const sendW = (await rect('.foot .primary')).width;
  const newW = (await rect('.foot button:not(.primary)')).width;
  const sentAt0 = (await storedBatch()).sentAt;
  await click('.foot .primary');
  await wait(800);
  const sent = await storedBatch();
  assert.ok(sent.sentAt && sent.sentAt !== sentAt0, 'sent');
  assert.match(await ui(function () { return this.querySelector('[role=status]').textContent; }), /Copied 1 snip/);
  assert.equal((await ax('.toast[role="status"]')).role, 'status');
  assert.equal(await ui(function () { return getComputedStyle(this.querySelector('[role=status]')).opacity; }), '1');
  assert.equal((await rect('.foot .primary')).width, sendW, 'Send ↔ Send again keeps width');
  assert.equal((await ax('.foot .primary')).name, 'Copy again');

  await page.keyboard.down(' ');
  await wait(80);
  assert.ok(await ui(function () { return this.querySelector('.layer').classList.contains('passthrough'); }), 'Space after clicking Send is passthrough');
  await page.keyboard.up(' ');
  await wait(500);
  assert.equal((await storedBatch()).sentAt, sent.sentAt, 'Space did not send again');
  step('04 (cont.) Space after clicking Send does not re-send');

  await click('.foot button:not(.primary)');
  assert.equal((await ax('.foot button:not(.primary)')).name, 'Clear all?');
  assert.equal((await rect('.foot button:not(.primary)')).width, newW, 'Clear ↔ Clear all? keeps width');
  assert.equal((await rect('.foot .primary')).width, sendW, 'neighbour does not shift');
  await wait(3200);
  assert.equal(await ui(function () { return getComputedStyle(this.querySelector('[role=status]')).opacity; }), '0', 'toast hides after 3s');

  // Esc in fields blurs and saves.
  await click('.message');
  await wait(200); // the ring transitions in
  const ring = await ui(function () { return getComputedStyle(this.querySelector('.message')).boxShadow; });
  assert.match(ring, /3\.5px/, 'text fields show a focus ring');
  assert.equal((await ax('.message')).name, 'Context for the whole batch');
  await page.keyboard.type('whole batch msg');
  await page.keyboard.press('Escape');
  await wait(300);
  assert.equal(await focused(), null, 'Esc leaves the message box');
  assert.equal((await storedBatch()).message, 'whole batch msg');
  await click('.item textarea');
  assert.equal((await ax('.item textarea')).name, 'Note for #1');
  await page.keyboard.type(' (edited)');
  await page.keyboard.press('Escape');
  await wait(300);
  assert.equal(await focused(), null, 'Esc leaves the snip note');
  assert.equal((await storedBatch()).snips[0].note, 'CTA is taller (edited)');

  assert.equal(await ui(function () { return getComputedStyle(this.querySelector('.pill')).fontVariantNumeric; }), 'tabular-nums');

  // Hover label inside the viewport at the right edge and for very tall elements.
  await page.evaluate(() => {
    for (const [cls, css] of [['edge', 'right: 0; top: 40px; width: 30px; height: 30px'], ['tall', 'left: 100px; top: -100px; width: 300px; height: 2000px']]) {
      const d = document.createElement('div');
      d.className = `${cls} some-quite-long-class-name another-long-class-name`;
      d.style.cssText = `position: fixed; ${css}`;
      document.body.append(d);
    }
  });
  await click('button[aria-label="Collapse"]');
  for (const [x, y] of [[VP.width - 10, 50], [200, 600]]) {
    await page.mouse.move(x, y);
    await wait(120);
    const r = await rect('.hover-label');
    assert.ok(r.x >= 0 && r.y >= 0 && r.right <= VP.width && r.bottom <= VP.height, `hover label inside viewport: ${JSON.stringify(r)}`);
  }
  step('08 toasts are always-rendered status/alert regions; 09 polish');
}

// ---------- 11 a new snip leaves the tray and its rows alone ----------
{
  await page.keyboard.press('Escape');
  await seed(snips(2));
  await click('.pill .expand');
  await wait(400);
  await ui(function () {
    const t = this.querySelector('.tray');
    t.e2eEntrances = 0;
    for (const box of [t, this.querySelector('.pill')]) box.addEventListener('animationstart', (e) => e.target === box && t.e2eEntrances++);
    for (const r of this.querySelectorAll('.item')) r.e2eOld = true;
    t.e2eBlinked = false;
    const watch = () => {
      if (getComputedStyle(t).visibility !== 'visible') t.e2eBlinked = true;
      if (!t.e2eStop) requestAnimationFrame(watch);
    };
    watch();
  });
  await page.locator('.hero-title').click();
  await wait(700);
  await page.keyboard.press('Enter');
  await wait(600);
  const after = await ui(function () {
    const t = this.querySelector('.tray');
    t.e2eStop = true;
    return { entrances: t.e2eEntrances, idle: !t.classList.contains('enter') && t.getAnimations().length === 0, blinked: t.e2eBlinked, rows: [...this.querySelectorAll('.item')].map((r) => !!r.e2eOld) };
  });
  assert.equal(after.entrances, 0, 'the tray entrance does not replay');
  assert.ok(after.idle, 'the tray carries no lingering animation that a display toggle could restart');
  // Whatever display:nones the overlay for a frame (a top-layer re-raise, a page script) must not replay it either.
  const replays = await ui(async function () {
    const t = this.querySelector('.tray');
    t.e2eEntrances = 0;
    this.host.hidePopover();
    getComputedStyle(t).display;
    await new Promise(requestAnimationFrame);
    this.host.showPopover();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return t.e2eEntrances;
  });
  assert.equal(replays, 0, 'hiding and re-showing the overlay does not replay the tray entrance');
  assert.ok(!after.blinked, 'the tray stays visible while a snip away from it is captured');
  assert.deepEqual(after.rows, [true, true, false], 'existing rows are kept, only the new one is added');

  // A region right beside the tray would catch it in the crop: then it does hide.
  await ui(function () {
    const t = this.querySelector('.tray');
    t.e2eBlinked = false;
    t.e2eStop = false;
    const watch = () => {
      if (getComputedStyle(t).visibility !== 'visible') t.e2eBlinked = true;
      if (!t.e2eStop) requestAnimationFrame(watch);
    };
    watch();
  });
  const tr = await rect('.tray');
  await page.mouse.move(tr.x - 70, tr.y + 40);
  await page.mouse.down();
  await page.mouse.move(tr.x - 20, tr.y + 90, { steps: 4 });
  await page.mouse.up();
  await wait(700);
  assert.ok(await ui(function () { const t = this.querySelector('.tray'); t.e2eStop = true; return t.e2eBlinked; }), 'the tray hides when it would be in the shot');
  await page.keyboard.press('Escape');
  step('11 a new snip leaves the tray and its existing rows alone');
}

// ---------- 10 presses on the tray never reach the page ----------
{
  await seed(snips(3));
  await wait(400);
  // A page with an open menu: it closes on any press outside it and on focus leaving its input.
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.className = 'e2e-menu-input';
    input.style.cssText = 'position: fixed; left: 20px; top: 300px;';
    document.body.append(input);
    input.focus();
    window.__seen = [];
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      document.addEventListener(t, (e) => window.__seen.push(`document capture ${e.type}`), true);
      document.addEventListener(t, (e) => window.__seen.push(`document ${e.type}`));
      window.addEventListener(t, (e) => window.__seen.push(`window ${e.type}`));
    }
    input.addEventListener('blur', () => window.__seen.push('input blur'));
  });
  for (const label of ['Pause picking', 'Resume picking', 'Pause picking']) await click(`button[aria-label="${label}"]`);
  assert.equal((await ax('.tray-head button.pause')).pressed, 'true', 'the pause button still works');
  const head = await rect('.tray-head');
  await page.mouse.move(head.x + 120, head.y + 10);
  await page.mouse.down();
  await page.mouse.move(head.x + 60, head.y + 60, { steps: 4 });
  await page.mouse.up();
  assert.ok(Math.abs((await rect('.tray-head')).x - head.x) > 30, 'the tray still drags');
  assert.deepEqual(await page.evaluate(() => window.__seen), [], 'the page saw none of it');
  assert.ok(await page.evaluate(() => document.activeElement?.className === 'e2e-menu-input'), 'the page keeps its focus');
  await click('button[aria-label="Resume picking"]');
  step('10 presses on the tray never reach the page or take its focus');
}

// ---------- 13 freeze holds a hover menu still and pauses animations ----------
{
  await page.evaluate(() => document.querySelector('.e2e-menu-input')?.remove());
  await seed([]);
  const box = await ui(function () { return getComputedStyle(this.querySelector('.pill')).display === 'flex' ? '.pill' : '.tray'; });
  const item = () =>
    page.evaluate(() => {
      const li = document.querySelectorAll('.menu li')[1];
      return li ? getComputedStyle(li).backgroundColor : null;
    });
  await page.locator('.menu-trigger').hover();
  await page.locator('.menu li').nth(1).hover();
  await wait(300);
  const hovered = await item();
  assert.notEqual(hovered, 'rgba(0, 0, 0, 0)', 'the item shows its :hover background');
  await page.evaluate(() => {
    window.__pulse = document.querySelector('.hero-sub').animate([{ opacity: 1 }, { opacity: 0.2 }], { duration: 4000, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' });
    window.__seen = [];
    for (const t of ['mouseout', 'pointerout', 'mouseover', 'mousemove', 'pointermove', 'focusin']) document.addEventListener(t, (e) => window.__seen.push(e.type));
  });

  await page.keyboard.press('f');
  assert.equal((await ax(`${box} .freeze`)).pressed, 'true', 'F freezes, and the button says so');
  // Leave the menu: across the page, then onto our UI.
  await page.mouse.move(300, 700, { steps: 8 });
  const ours = await rect(box);
  await page.mouse.move(ours.x + 16, ours.y + 16, { steps: 8 });
  await wait(250);
  assert.equal(await item(), hovered, 'the JS hover menu stays open and the item keeps its :hover style');
  assert.deepEqual(await page.evaluate(() => window.__seen), [], 'the page saw no hover, move or focus event');
  const paused = await page.evaluate(() => [__pulse.playState, __pulse.currentTime]);
  await wait(200);
  assert.equal(paused[0], 'paused', 'the page animation is paused');
  assert.deepEqual(await page.evaluate(() => [__pulse.playState, __pulse.currentTime]), paused, 'and stays where it was');
  const first = await page.locator('.menu li').first().boundingBox();
  await page.mouse.move(first.x + 10, first.y + 10, { steps: 3 });
  await wait(250);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.menu li')).backgroundColor), 'rgba(0, 0, 0, 0)', 'nothing else takes :hover while frozen');

  await page.locator('.hero-sub').click();
  await wait(700);
  await page.keyboard.press('Enter');
  await wait(400);
  const s = (await storedBatch()).snips.at(-1);
  assert.equal(s.frozen, true, 'the snip records the freeze');
  const a = s.element.animations?.[0];
  assert.ok(a, 'the snip lists the animation');
  assert.deepEqual([a.kind, a.playState, a.iterations, a.direction, a.easing, a.duration], ['web-animation', 'paused', 'infinite', 'alternate', 'ease-in-out', 4000]);
  assert.deepEqual(a.keyframes.map((k) => k.values.opacity), ['1', '0.2']);

  await page.keyboard.press('f');
  await wait(250);
  assert.equal((await ax(`${box} .freeze`)).pressed, 'false');
  assert.equal(await item(), null, 'unfrozen, the menu closes: the page learns the pointer left it');
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-pinpoint-hover]').length), 0, 'the held hover is released');
  assert.equal(await page.evaluate(() => __pulse.playState), 'running', 'the animation plays again');
  await page.evaluate(() => __pulse.cancel());
  step('13 freeze holds a hover menu and pauses animations; snips record both; unfreezing catches the page up');
}

// ---------- 12 daemon offline ----------
{
  const DAEMON = 'http://127.0.0.1:7317/health';
  const health = await (await fetch(DAEMON)).json();
  const note = () =>
    ui(function () {
      const n = this.querySelector('.daemon-note');
      return { offline: n.classList.contains('offline'), text: n.textContent, fits: n.scrollHeight <= n.clientHeight && n.scrollWidth <= n.clientWidth };
    });
  const until = async (what, ok, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await ok()) return;
    assert.fail(`timed out waiting for ${what}`);
  };
  const collapsed = () => ui(function () { return getComputedStyle(this.querySelector('.pill')).display === 'flex'; });
  const trayBoxes = () => Promise.all(['.tray', '.list', '.foot .primary', '.daemon-note'].map(settledRect));
  const restart = () =>
    spawn('bun', ['packages/daemon/src/cli.ts', 'daemon', '--data', health.dataDir], {
      cwd: new URL('..', import.meta.url).pathname,
      detached: true,
      stdio: 'ignore',
    }).unref();

  if (await collapsed()) await click('.pill .expand');
  await seed(snips(2));
  const online = await note();
  assert.ok(!online.offline && online.fits, 'online, the note is a hint that fits its two lines');
  const trayBefore = await trayBoxes();
  await click('button[aria-label="Collapse"]');
  const pillBefore = await settledRect('.pill');
  assert.ok(!(await ui(function () { return this.querySelector('.pill .expand').classList.contains('offline'); })), 'no mark on the strip while connected');

  let options;
  process.kill(health.pid);
  try {
    await until('the strip to show the daemon is down', () => ui(function () { return this.querySelector('.pill .expand').classList.contains('offline'); }));
    assert.deepEqual(await settledRect('.pill'), pillBefore, 'the strip does not move or resize');
    assert.match((await ax('.pill .expand')).name, /daemon not running$/, 'the mark is named');
    await click('.pill .expand');
    const off = await note();
    assert.ok(off.offline, 'the tray shows the daemon is down');
    assert.match(off.text, /daemon isn’t running\. Copy still works\. Run pinpoint daemon, or see setup\./);
    assert.ok(off.fits, 'the offline note fits the same two lines');
    assert.deepEqual(await trayBoxes(), trayBefore, 'the tray does not move or resize');

    await click('.foot .primary');
    await wait(300);
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /## #1[\s\S]*## #2/, 'Copy still copies the batch');
    assert.match(copied, /not saved \(the pinpoint daemon was not running\)/);
    assert.match(await ui(function () { return this.querySelector('[role=alert]').textContent; }), /without their screenshots/);

    options = await ctx.newPage();
    await options.goto(`chrome-extension://${new URL(sw.url()).host}/options.html`);
    await options.waitForFunction(() => /isn’t running/.test(document.getElementById('daemon').textContent));
    assert.match(await options.locator('#daemon a').getAttribute('href'), /#setup$/, 'options page links to the install instructions');
  } finally {
    // The suite's prerequisite is a running daemon: put one back even when an assertion above failed.
    restart();
  }
  await options.waitForFunction(() => /Daemon connected/.test(document.getElementById('daemon').textContent), null, { timeout: 10_000 });
  await options.close();
  await page.bringToFront();
  await until('the tray note to go once the daemon is back', async () => !(await note()).offline);
  assert.deepEqual(await trayBoxes(), trayBefore, 'still no movement after reconnecting');
  await click('button[aria-label="Collapse"]');
  assert.ok(!(await ui(function () { return this.querySelector('.pill .expand').classList.contains('offline'); })), 'the strip mark is gone');
  assert.deepEqual(await settledRect('.pill'), pillBefore);
  step('12 daemon offline: explained in strip, tray and options page; copy works; gone on reconnect, nothing moves');
}

await ctx.close();
console.log('all good');
