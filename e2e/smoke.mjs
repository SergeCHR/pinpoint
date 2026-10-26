// End-to-end smoke test: real Chromium + the extension + daemon + playground.
// Prereqs: `bun run daemon` and `bun run playground` running; extension built with `bun run build:ext:e2e`.
// Usage: node e2e/smoke.mjs [chromium-path]
import { chromium } from 'playwright-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const EXT = new URL('../packages/extension/.output-e2e/chrome-mv3', import.meta.url).pathname;
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'pinpoint-e2e-')), {
  executablePath: process.argv[2] ?? '/usr/bin/chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--headless=new'],
  viewport: { width: 1280, height: 800 },
  permissions: ['clipboard-read', 'clipboard-write'],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const page = await ctx.newPage();
const step = (s) => console.log(`✓ ${s}`);
await page.goto('http://localhost:5173/');
await page.waitForSelector('.card-cta');

// Headless has no toolbar, so do what the icon click does.
await sw.evaluate(async () => {
  const [tab] = await chrome.tabs.query({ url: 'http://localhost:5173/*' });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['/fiber.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['/overlay.js'] });
  await chrome.storage.session.set({ active: [tab.id] });
  await chrome.tabs.sendMessage(tab.id, { t: 'activate' });
});
await page.waitForTimeout(500);

let clicks = 0;
await page.exposeFunction('countClick', () => clicks++);
await page.evaluate(() => document.querySelector('.card-featured .card-cta').addEventListener('click', () => window.countClick()));

async function note(text) {
  await page.waitForTimeout(700);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1000);
}

await page.locator('.card-featured .card-cta').click();
await note('Button looks taller than the other two cards');
assert.equal(clicks, 0, 'page click handler must not fire in pick mode');
step('element snip; page handlers blocked');

await page.locator('.menu-trigger').hover();
await page.locator('.menu li').nth(1).hover();
await page.locator('.menu li').nth(1).click();
await note('Menu items feel cramped');
step('hover-state snip');

const a = await page.locator('.card-price').first().boundingBox();
const b = await page.locator('.card-price').last().boundingBox();
await page.mouse.move(a.x - 6, a.y - 6);
await page.mouse.down();
await page.mouse.move(b.x + b.width + 40, b.y + b.height + 6, { steps: 8 });
await page.mouse.up();
await note('Prices do not share a baseline');
step('region snip (drag ending over the tray)');

const batch = await sw.evaluate(async () => (await chrome.storage.local.get('batch')).batch);
assert.equal(batch.snips.length, 3);
const [s1, s2, s3] = batch.snips;
assert.equal(s1.element.react.source.file, 'src/PricingCard.tsx');
assert.equal(s2.element.react.source.file, 'src/App.tsx');
assert.equal(s3.region.elements.length, 3);
assert.ok(batch.snips.every((s) => s.screenshot.path), 'every screenshot stored by the daemon');
step(`sources resolved: ${batch.snips.map((s) => { const r = s.element?.react ?? s.region.elements[0].react; return `${r.source.file}:${r.source.line}`; }).join(', ')}`);

// Send lives in a closed shadow root; CDP can still find it.
const cdp = await ctx.newCDPSession(page);
const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
let send;
const walk = (n) => {
  const text = (m) => (m.nodeValue ?? '') + (m.children ?? []).map(text).join('');
  if (!send && n.nodeName === 'BUTTON' && text(n).startsWith('Send')) send = n;
  for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(c);
};
walk(root);
const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: send.backendNodeId });
await page.mouse.click((model.content[0] + model.content[4]) / 2, (model.content[1] + model.content[5]) / 2);
await page.waitForTimeout(800);
const clip = await page.evaluate(() => navigator.clipboard.readText());
assert.match(clip, /## #3 — region/);
step('Send copied the batch markdown');

const mcp = async (name, args) => {
  const res = await fetch('http://127.0.0.1:7317/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (await res.json()).result;
};
const latest = await mcp('get_latest_batch', {});
assert.equal(latest.content.filter((c) => c.type === 'image').length, 3);
const live = await mcp('inspect', { n: 1 });
assert.ok(!live.isError, live.content[0].text);
const shot = await mcp('screenshot', { n: 3 });
assert.equal(shot.content.at(-1).type, 'image');
step('MCP: get_latest_batch, inspect, screenshot');

await page.reload();
await page.waitForTimeout(1500);
assert.ok(await page.evaluate(() => !!document.querySelector('pinpoint-root')));
step('pick mode resumes after reload on localhost');

await ctx.close();
console.log('all good');
