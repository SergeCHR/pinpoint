// UI acceptance test for the in-page tray and overlay, in real headless Chromium.
// Prereqs: same as smoke.mjs (`bun run daemon`, `bun run playground`, `bun run build:ext:e2e`).
// Usage: node e2e/ui.mjs [chromium-path]
import { chromium } from 'playwright-core';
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

const focused = () => ui(function () { return this.activeElement ? this.activeElement.className || this.activeElement.localName : null; });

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

// ---------- 01 tray stays on-screen ----------
{
  const inside = async (sel) => {
    const r = await rect(sel);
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
  const a = await ax('.pill');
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
    reached = (await focused()) === 'pill';
  }
  assert.ok(reached, 'Tab reaches the pill');
  const ring = await ui(function () { const p = this.querySelector('.pill'); return p.matches(':focus-visible') && getComputedStyle(p).outlineStyle; });
  assert.equal(ring, 'solid', 'pill shows a focus ring');
  await page.keyboard.press('Enter');
  await wait(100);
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.tray')).display === 'flex'; }), 'Enter expands');
  assert.equal(await focused(), 'icon', 'focus moves to the Collapse button');
  await page.keyboard.press(' ');
  await wait(100);
  assert.equal(await focused(), 'pill', 'collapsing by keyboard focuses the pill');
  await page.keyboard.press(' ');
  await wait(100);
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.tray')).display === 'flex'; }), 'Space expands');

  await click('button[aria-label="Pause picking"]');
  await click('button[aria-label="Collapse"]');
  assert.equal((await ax('.pill')).name, 'Expand pinpoint, 10 snips, paused');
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
  await click('.pill');
  assert.ok(await ui(function () { return getComputedStyle(this.querySelector('.tray')).display === 'flex'; }), 'click expands');
  await click('button[aria-label="Resume picking"]');
  step('02 pill is a focusable, named button; drag still moves it');
}

// ---------- 03 labelled icon buttons ----------
{
  await seed(snips(3));
  const pause = await ax('.tray-head button[aria-pressed]');
  assert.deepEqual([pause.name, pause.pressed], ['Pause picking', 'false']);
  assert.equal((await ax('button[title="Collapse"]')).name, 'Collapse');
  assert.equal((await ax('button[title="Close pinpoint on this tab"]')).name, 'Close pinpoint on this tab');
  assert.equal((await ax('.item button.icon')).name, 'Remove #1');
  const icons = await ui(function () {
    return [...this.querySelectorAll('button.icon')].map((b) => {
      const r = b.getBoundingClientRect();
      const svg = b.querySelector('svg').getBoundingClientRect();
      return { text: b.textContent.trim(), w: r.width, h: r.height, svg: [svg.width, svg.height], title: b.title };
    });
  });
  for (const i of icons) {
    assert.equal(i.text, '', 'no glyph text');
    assert.ok(i.w >= 24 && i.h >= 24, `hit area ≥ 24px (${i.w}×${i.h})`);
    assert.deepEqual(i.svg, [14, 14]);
    assert.ok(i.title, 'tooltip kept');
  }
  const w1 = (await rect('.tray-head button[aria-pressed]')).width;
  await click('.tray-head button[aria-pressed]');
  const resumed = await ax('.tray-head button[aria-pressed]');
  assert.deepEqual([resumed.name, resumed.pressed], ['Resume picking', 'true']);
  assert.equal((await rect('.tray-head button[aria-pressed]')).width, w1, 'pause toggle keeps its width');
  await click('.tray-head button[aria-pressed]');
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
  await click('.tray-head button[aria-pressed]'); // pause
  await click('.tray-head button[aria-pressed]'); // resume
  assert.ok(await passthroughWhileSpace(), 'Space after clicking Resume is passthrough');
  assert.equal((await ax('.tray-head button[aria-pressed]')).pressed, 'false', 'still not paused');

  await click('.foot button:not(.primary)'); // arms "Clear all?"
  await page.keyboard.press(' ');
  await wait(150);
  assert.equal((await storedBatch()).snips.length, 3, 'Space did not confirm Clear all');

  await page.keyboard.press('Escape');
  await ui(function () { this.querySelector('.tray-head button[aria-pressed]').focus(); });
  await page.keyboard.press('Tab');
  const viaKeyboard = await ui(function () { const b = this.activeElement; return [b?.ariaLabel, b?.matches(':focus-visible')]; });
  assert.deepEqual(viaKeyboard, ['Collapse', true], 'Tab reaches tray buttons with a focus ring');
  await page.keyboard.press('Enter');
  assert.equal(await focused(), 'pill', 'Enter activates');
  await page.keyboard.press('Enter');
  step('04 mouse clicks drop focus; keyboard activation still works (Send checked below)');
}

// ---------- 05 stable crumb row ----------
{
  await page.evaluate(() => {
    const tw = 'flex items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-white px-6 py-4 shadow-sm hover:shadow-md transition-all';
    let parent = document.body;
    for (let i = 0; i < 6; i++) {
      const d = document.createElement('div');
      d.id = `deeply-nested-container-${'abc'[i % 3]}-${i}`;
      d.className = tw;
      d.dataset.testid = `long-test-identifier-number-${i}`;
      d.style.cssText = 'position: fixed; left: 20px; width: 600px; height: 60px; padding: 0';
      d.style.top = `${20 + i * 70}px`;
      parent.append(d);
      parent = d;
    }
    const short = document.createElement('span');
    short.className = 'tiny';
    short.textContent = 'x';
    short.style.cssText = 'position: fixed; left: 700px; top: 500px;';
    document.body.append(short);
  });
  const heights = new Set();
  const below = new Set();
  const sample = async () => {
    heights.add((await rect('.crumbs')).height);
    below.add((await rect('.message')).y);
  };
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(40, 30 + i * 70);
    await wait(60);
    await sample();
  }
  await page.mouse.move(702, 505);
  await wait(60);
  await sample();
  const crumbs = await ui(function () {
    return [...this.querySelectorAll('.crumbs button')].map((b) => ({ current: b.classList.contains('current'), clipped: b.scrollWidth > b.clientWidth, title: b.title }));
  });
  await page.mouse.move(40, 30 + 5 * 70);
  await wait(60);
  const deep = await ui(function () {
    return [...this.querySelectorAll('.crumbs button')].map((b) => ({ current: b.classList.contains('current'), clipped: b.scrollWidth > b.clientWidth, title: b.title, w: b.clientWidth }));
  });
  await click('.tray-head button[aria-pressed]');
  await sample();
  await click('.tray-head button[aria-pressed]');
  await page.mouse.move(1000, 880);
  await wait(60);
  await sample();
  assert.equal(heights.size, 1, `crumb row height constant: ${[...heights]}`);
  assert.equal(below.size, 1, `message box never moves: ${[...below]}`);
  assert.ok(crumbs.some((c) => c.current && !c.clipped), 'short current crumb fully visible');
  assert.ok(deep.filter((c) => !c.current).every((c) => c.clipped), 'long ancestors truncate');
  assert.ok(deep.every((c) => c.title.includes('deeply-nested-container')), 'full descriptor on hover');
  const cur = deep.find((c) => c.current);
  assert.ok(cur.w > Math.max(...deep.filter((c) => !c.current).map((c) => c.w)), 'current crumb gets the most room');
  step('05 crumb row keeps one height; ancestors truncate first');
}

// ---------- 06 contrast ----------
{
  await page.mouse.move(40, 30);
  await wait(80);
  const checks = {
    badge: await colours('.badge'),
    'hover label': await colours('.hover-label'),
    send: await colours('.foot .primary'),
    hint: await colours('.hint', '.tray'),
    'snip number': await colours('.item-n', '.tray'),
    'current crumb': await colours('.crumbs .current', '.tray'),
    placeholder: await colours('.item textarea', '.item textarea', '::placeholder'),
  };
  for (const [name, { fg, bg }] of Object.entries(checks)) {
    const c = contrast(fg, bg);
    assert.ok(c >= 4.5, `${name} contrast ${c.toFixed(2)} (${fg} on ${bg})`);
  }
  await seed([]);
  const empty = await colours('.empty', '.tray');
  assert.ok(contrast(empty.fg, empty.bg) >= 4.5, 'empty state contrast');
  const mark = await ui(function () { return getComputedStyle(this.querySelector('.hover')).outlineColor; });
  assert.equal(mark, 'rgb(255, 90, 31)', 'hover outline keeps brand orange');
  step('06 text contrast ≥ 4.5:1');
}

// ---------- 07 marks loop ----------
{
  await page.evaluate(() => document.querySelectorAll('[id^="deeply-nested"], .tiny').forEach((e) => e.remove()));
  await page.mouse.move(VP.width - 5, VP.height - 5);
  await seed(snips(20));
  await wait(200);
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

  // Two stored-less snips: Send fails with an error that must go to the alert region.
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
  const head = await ui(function () { return this.querySelector('.note-head').textContent; });
  assert.match(head, /Enter save · Esc discard/);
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
  assert.equal((await ax('.foot .primary')).name, 'Send again');

  await page.keyboard.down(' ');
  await wait(80);
  assert.ok(await ui(function () { return this.querySelector('.layer').classList.contains('passthrough'); }), 'Space after clicking Send is passthrough');
  await page.keyboard.up(' ');
  await wait(500);
  assert.equal((await storedBatch()).sentAt, sent.sentAt, 'Space did not send again');
  step('04 (cont.) Space after clicking Send does not re-send');

  await click('.foot button:not(.primary)');
  assert.equal((await ax('.foot button:not(.primary)')).name, 'Clear all?');
  assert.equal((await rect('.foot button:not(.primary)')).width, newW, 'New batch ↔ Clear all? keeps width');
  assert.equal((await rect('.foot .primary')).width, sendW, 'neighbour does not shift');
  await wait(3200);
  assert.equal(await ui(function () { return getComputedStyle(this.querySelector('[role=status]')).opacity; }), '0', 'toast hides after 3s');

  // Esc in fields blurs and saves.
  await click('.message');
  const ring = await ui(function () { return getComputedStyle(this.querySelector('.message')).outlineStyle; });
  assert.equal(ring, 'solid', 'text fields show a focus ring');
  assert.equal((await ax('.message')).name, 'Message for the whole batch');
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

await ctx.close();
console.log('all good');
