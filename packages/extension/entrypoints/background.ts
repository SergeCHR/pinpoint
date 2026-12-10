import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import {
  type Batch,
  type DaemonRequest,
  INSTALL_URL,
  isLiveUrl,
  type LiveTarget,
  type RawFrame,
  type ReactInfo,
  renderBatch,
  SCHEMA_VERSION,
  type Snip,
  type SourceLocation,
} from '@pinpoint/shared';
import { DaemonClient } from '../lib/daemon';
import { crop } from '../lib/image';
import { type Envelope, type FiberInfo, type LivePrepared, listen, type SendResult, type ToBackground, type ToContent, type TrayPos, type UiState } from '../lib/messages';

const MENU_SITE = 'disable-site';
const MENU_TAB = 'disable-tab';
const DEFAULT_TRAY: TrayPos = { x: 1, y: 0.5, collapsed: true };

const local = browser.storage.local;
const session = browser.storage.session;

// ---------- small storage helpers ----------

async function get<T>(area: typeof local, key: string, fallback: T): Promise<T> {
  const r = await area.get(key);
  return (r[key] as T | undefined) ?? fallback;
}
const set = (area: typeof local, key: string, value: unknown) => area.set({ [key]: value });

const shortId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

function newBatch(): Batch {
  return { v: SCHEMA_VERSION, id: `${Date.now().toString(36)}-${shortId().slice(0, 6)}`, createdAt: new Date().toISOString(), message: '', snips: [] };
}

async function loadBatch(): Promise<Batch> {
  const b = await get<Batch | null>(local, 'batch', null);
  if (b) return b;
  const fresh = newBatch();
  await set(local, 'batch', fresh);
  return fresh;
}

// Every batch mutation goes through one queue so concurrent messages can't clobber each other.
let queue: Promise<unknown> = Promise.resolve();
function mutate<T>(fn: (b: Batch) => Promise<T> | T): Promise<T> {
  const run = queue.then(async () => {
    const b = await loadBatch();
    const out = await fn(b);
    await set(local, 'batch', b);
    return out;
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---------- tabs: active / disabled ----------

const siteOf = (url?: string) => {
  try {
    return url ? new URL(url).host : undefined;
  } catch {
    return undefined;
  }
};

async function activeTabs(): Promise<Set<number>> {
  return new Set(await get<number[]>(session, 'active', []));
}
async function setActive(tabId: number, on: boolean) {
  const s = await activeTabs();
  if (on) s.add(tabId);
  else s.delete(tabId);
  await set(session, 'active', [...s]);
}

async function isDisabled(tab: Browser.tabs.Tab): Promise<{ site: boolean; tab: boolean }> {
  const blocked = await get<string[]>(local, 'blocked', []);
  const tabs = await get<number[]>(session, 'disabledTabs', []);
  const site = siteOf(tab.url);
  return { site: !!site && blocked.includes(site), tab: tab.id !== undefined && tabs.includes(tab.id) };
}

async function refreshAction(tab: Browser.tabs.Tab) {
  if (tab.id === undefined) return;
  const d = await isDisabled(tab);
  if (d.site || d.tab) await browser.action.disable(tab.id);
  else await browser.action.enable(tab.id);
  if (tab.active) {
    await browser.contextMenus.update(MENU_SITE, { checked: d.site, enabled: !!siteOf(tab.url) }).catch(() => {});
    await browser.contextMenus.update(MENU_TAB, { checked: d.tab }).catch(() => {});
  }
}

/** captureVisibleTab only works where the user clicked the icon (activeTab) since the page loaded. */
async function captureTab(windowId: number): Promise<string> {
  try {
    return await browser.tabs.captureVisibleTab(windowId, { format: 'png' });
  } catch (err) {
    if (/activeTab|all_urls/.test(String(err))) {
      throw new Error('Chrome only lets pinpoint capture a tab after its toolbar icon was clicked there. Click the pinpoint icon on that tab once; it stays allowed until the tab leaves the site.');
    }
    throw err;
  }
}

async function send<T = unknown>(tabId: number, msg: ToContent): Promise<T> {
  const res = (await browser.tabs.sendMessage(tabId, msg)) as Envelope<T> | undefined;
  if (!res) throw new Error('page did not answer');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

async function inject(tabId: number) {
  await browser.scripting.executeScript({ target: { tabId }, files: ['/fiber.js'], world: 'MAIN' });
  await browser.scripting.executeScript({ target: { tabId }, files: ['/overlay.js'] });
}

async function activate(tabId: number) {
  await inject(tabId);
  await setActive(tabId, true);
  await send(tabId, { t: 'activate' });
}

async function deactivate(tabId: number) {
  await setActive(tabId, false);
  await send(tabId, { t: 'deactivate' }).catch(() => {});
}

// ---------- daemon ----------

/** Whether an agent is watching for sends, as the daemon last said. */
let watching = false;

const daemon = new DaemonClient(
  handleDaemon,
  (connected) => {
    watching = false;
    if (connected) {
      void daemon
        .request<{ watching?: boolean }>({ t: 'hello', version: browser.runtime.getManifest().version })
        .then((r) => {
          watching = Boolean(r.watching);
          void broadcast();
        })
        .catch(() => {});
      void flush();
    }
    void broadcast();
  },
  (event) => {
    watching = event.watching;
    void broadcast();
  },
);

async function uiState(): Promise<UiState> {
  const batch = await loadBatch();
  const keys = batch.snips.map((s) => `thumb:${s.id}`);
  const stored = keys.length ? await local.get(keys) : {};
  const thumbs: Record<string, string> = {};
  for (const s of batch.snips) {
    const t = stored[`thumb:${s.id}`];
    if (typeof t === 'string') thumbs[s.id] = t;
  }
  return { batch, thumbs, daemon: daemon.connected, watching: daemon.connected && watching };
}

async function broadcast() {
  const state = await uiState();
  for (const tabId of await activeTabs()) void send(tabId, { t: 'state', state }).catch(() => {});
}

interface PendingSources {
  fibers: (FiberInfo | undefined)[];
}

function pickSource(fiber: FiberInfo, resolved: Map<string, SourceLocation | null>): ReactInfo {
  const key = (f: RawFrame) => `${f.url}:${f.line}:${f.column}`;
  const located = fiber.candidates.map((c) => ({ frame: c.frame, source: c.source ?? (c.frame ? resolved.get(key(c.frame)) ?? undefined : undefined) }));
  const best =
    located.find((c) => c.source && !c.source.file.includes('node_modules')) ?? located.find((c) => c.source) ?? located[0];
  return { components: fiber.components, frame: best?.frame, source: best?.source };
}

async function applySources(snip: Snip, fibers: (FiberInfo | undefined)[]): Promise<boolean> {
  const frames = fibers.flatMap((f) => f?.candidates.flatMap((c) => (c.frame && !c.source ? [c.frame] : [])) ?? []);
  const resolved = new Map<string, SourceLocation | null>();
  let complete = frames.length === 0;
  if (frames.length && daemon.connected) {
    try {
      const { sources } = await daemon.request<{ sources: (SourceLocation | null)[] }>({ t: 'resolve', frames });
      frames.forEach((f, i) => resolved.set(`${f.url}:${f.line}:${f.column}`, sources[i] ?? null));
      complete = true;
    } catch {
      // keep unresolved frames; retried on the next flush
    }
  }
  if (snip.element && fibers[0]) snip.element.react = pickSource(fibers[0], resolved);
  if (snip.region) {
    snip.region.elements.forEach((m, i) => {
      const f = fibers[i];
      if (f) m.react = pickSource(f, resolved);
    });
  }
  return complete;
}

/** Push whatever the daemon is missing: images, unresolved sources, then the batch itself. */
function flush(): Promise<void> {
  return mutate(async (batch) => {
    if (!daemon.connected) return;
    for (const snip of batch.snips) {
      const pending = await get<PendingSources | null>(local, `src:${snip.id}`, null);
      if (pending && (await applySources(snip, pending.fibers))) await local.remove(`src:${snip.id}`);
      if (!snip.screenshot.path) {
        const png = await get<string | null>(local, `img:${snip.id}`, null);
        if (!png) continue;
        try {
          const { path } = await daemon.request<{ path: string }>({ t: 'snip:image', batchId: batch.id, snipId: snip.id, png });
          // The local copy stays: the screenshot viewer reads it without a round trip to the daemon.
          snip.screenshot.path = path;
        } catch {
          // retried on the next flush
        }
      }
    }
    await daemon.request({ t: 'batch:sync', batch }).catch(() => {});
  }).then(broadcast);
}

async function findLiveTab(target: LiveTarget): Promise<Browser.tabs.Tab> {
  const want = new URL(target.url);
  const same = (t: Browser.tabs.Tab, path: boolean) => {
    if (!t.url || !isLiveUrl(t.url)) return false;
    const u = new URL(t.url);
    return u.origin === want.origin && (!path || u.pathname === want.pathname);
  };
  const byId = await browser.tabs.get(target.tabId).catch(() => undefined);
  if (byId && same(byId, true)) return byId;
  const tabs = await browser.tabs.query({});
  const tab = tabs.find((t) => same(t, true)) ?? (byId && same(byId, false) ? byId : tabs.find((t) => same(t, false)));
  if (!tab?.id) {
    if (!isLiveUrl(target.url)) throw new Error(`Live tools only work on localhost and 127.0.0.1; this snip is from ${want.host}.`);
    throw new Error(`No open tab for ${want.origin}${want.pathname}. Ask the user to open it.`);
  }
  if ((await isDisabled(tab)).site) throw new Error('pinpoint is disabled on this site.');
  return tab;
}

async function handleDaemon(req: DaemonRequest): Promise<unknown> {
  const tab = await findLiveTab(req.target);
  const tabId = tab.id!;
  await inject(tabId);
  if (req.t === 'live:inspect') {
    if (!req.target.selector) throw new Error('This is a region snip; pass a selector to inspect.');
    return send(tabId, { t: 'live:inspect', selector: req.target.selector });
  }
  if (!tab.active) throw new Error('The tab is not the visible tab in its window, so it cannot be captured. Ask the user to switch to it.');
  const prepared = await send<LivePrepared>(tabId, { t: 'live:prepare', selector: req.target.selector, region: req.target.region });
  try {
    const { png } = await crop(await captureTab(tab.windowId), prepared.req);
    return { png, truncated: prepared.truncated };
  } finally {
    await send(tabId, { t: 'live:done' }).catch(() => {});
  }
}

// ---------- content messages ----------

async function handleContent(msg: ToBackground, sender: Browser.runtime.MessageSender): Promise<unknown> {
  const tab = sender.tab;
  daemon.connect();
  switch (msg.t) {
    case 'state':
      return uiState();
    case 'reserve':
      return mutate((b) => {
        // A tab holds at most one unsaved snip, so a new reservation replaces whatever it discarded.
        if (tab?.id !== undefined) reserved.delete(tab.id);
        const n = Math.max(0, ...b.snips.map((s) => s.n), ...reserved.values()) + 1;
        if (tab?.id !== undefined) reserved.set(tab.id, n);
        return { id: shortId(), n };
      });
    case 'capture': {
      if (!tab) throw new Error('no tab');
      return crop(await captureTab(tab.windowId), msg.req);
    }
    case 'snip:add': {
      if (tab?.id === undefined) throw new Error('no tab');
      const snip: Snip = { ...msg.snip, tabId: tab.id };
      await local.set({ [`thumb:${snip.id}`]: msg.thumb, [`img:${snip.id}`]: msg.png });
      const complete = await applySources(snip, msg.fibers);
      if (!complete) await set(local, `src:${snip.id}`, { fibers: msg.fibers } satisfies PendingSources);
      await mutate((b) => {
        b.snips.push(snip);
        reserved.delete(snip.tabId);
      });
      await flush();
      return {};
    }
    case 'snip:note':
      await mutate((b) => {
        const s = b.snips.find((x) => x.id === msg.id);
        if (s) s.note = msg.note;
      });
      await flush();
      return {};
    case 'snip:ink':
      await mutate((b) => {
        const s = b.snips.find((x) => x.id === msg.id);
        if (s) s.ink = msg.ink;
      });
      await flush();
      return {};
    case 'snip:image': {
      const png = await get<string | null>(local, `img:${msg.id}`, null);
      if (png) return png;
      // Snips stored before the local copy was kept only exist in the daemon.
      const batch = await loadBatch();
      if (!daemon.connected) throw new Error('The screenshot is stored by the daemon, which is not running.');
      return (await daemon.request<{ png: string }>({ t: 'snip:image:get', batchId: batch.id, snipId: msg.id })).png;
    }
    case 'snip:delete':
      await mutate((b) => {
        b.snips = b.snips.filter((x) => x.id !== msg.id);
      });
      await local.remove([`thumb:${msg.id}`, `img:${msg.id}`, `src:${msg.id}`]);
      await flush();
      return {};
    case 'batch:message':
      await mutate((b) => {
        b.message = msg.message;
      });
      await flush();
      return {};
    case 'batch:new': {
      const old = await loadBatch();
      await local.remove(old.snips.flatMap((s) => [`thumb:${s.id}`, `img:${s.id}`, `src:${s.id}`]));
      await mutate((b) => Object.assign(b, newBatch()));
      reserved.clear();
      await flush();
      return {};
    }
    case 'batch:send':
      return sendBatch();
    case 'tray:get': {
      const site = siteOf(tab?.url);
      return site ? get<TrayPos>(local, `tray:${site}`, DEFAULT_TRAY) : DEFAULT_TRAY;
    }
    case 'tray:set': {
      const site = siteOf(tab?.url);
      if (site) await set(local, `tray:${site}`, msg.pos);
      return {};
    }
    case 'help':
      await browser.tabs.create({ url: INSTALL_URL });
      return {};
    case 'close':
      if (tab?.id !== undefined) await setActive(tab.id, false);
      return {};
  }
}

/** Badge numbers handed to snips that are still open in a note box, by tab, so two tabs can't get the same one. */
const reserved = new Map<number, number>();

async function sendBatch(): Promise<SendResult> {
  await flush();
  const batch = await loadBatch();
  if (!batch.snips.length) return { markdown: '', error: 'Nothing to send yet: snip an element first.' };
  const stored = batch.snips.every((s) => s.screenshot.path);
  if (daemon.connected && stored) {
    const { toAgent } = await daemon.request<{ toAgent?: boolean }>({ t: 'batch:send', batchId: batch.id });
    await mutate((b) => {
      b.sentAt = new Date().toISOString();
    });
    void broadcast();
    return { markdown: renderBatch(batch), toAgent };
  }
  if (batch.snips.length === 1) {
    const only = batch.snips[0]!;
    const png = await get<string | undefined>(local, `img:${only.id}`, undefined);
    return { markdown: renderBatch(batch, { missingImage: '(attached to this message)' }), png };
  }
  // Copy still works without the daemon; only the screenshots can't be included.
  const n = batch.snips.length;
  return daemon.connected
    ? {
        markdown: renderBatch(batch, { missingImage: 'not saved yet' }),
        warning: `Copied ${n} snips, but the daemon is still saving some screenshots. Copy again in a moment to include them.`,
      }
    : {
        markdown: renderBatch(batch, { missingImage: 'not saved (the pinpoint daemon was not running)' }),
        warning: `Copied ${n} snips without their screenshots: the pinpoint daemon isn't running. Start it with \`pinpoint daemon\`, then copy again.`,
      };
}

// ---------- wiring ----------

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.removeAll(() => {
      browser.contextMenus.create({ id: MENU_SITE, title: 'Disable on this site', type: 'checkbox', contexts: ['action'] });
      browser.contextMenus.create({ id: MENU_TAB, title: 'Disable in this tab', type: 'checkbox', contexts: ['action'] });
    });
  });

  browser.alarms.create('reconnect', { periodInMinutes: 0.5 });
  browser.alarms.onAlarm.addListener(() => daemon.connect());
  daemon.connect();

  browser.action.onClicked.addListener(async (tab) => {
    if (tab.id === undefined) return;
    const d = await isDisabled(tab);
    if (d.site || d.tab) return;
    if ((await activeTabs()).has(tab.id)) await deactivate(tab.id);
    else await activate(tab.id).catch(() => setActive(tab.id!, false));
  });

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    if (!tab?.id) return;
    if (info.menuItemId === MENU_SITE) {
      const site = siteOf(tab.url);
      if (!site) return;
      const blocked = new Set(await get<string[]>(local, 'blocked', []));
      if (info.checked) blocked.add(site);
      else blocked.delete(site);
      await set(local, 'blocked', [...blocked]);
    } else if (info.menuItemId === MENU_TAB) {
      const tabs = new Set(await get<number[]>(session, 'disabledTabs', []));
      if (info.checked) tabs.add(tab.id);
      else tabs.delete(tab.id);
      await set(session, 'disabledTabs', [...tabs]);
    }
    if (info.checked) await deactivate(tab.id);
    void refreshAction(tab);
  });

  browser.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes.blocked) for (const t of await browser.tabs.query({})) void refreshAction(t);
  });

  browser.tabs.onActivated.addListener(async ({ tabId }) => {
    void refreshAction(await browser.tabs.get(tabId));
  });

  browser.tabs.onUpdated.addListener(async (tabId, info, tab) => {
    if (info.url || info.status) void refreshAction(tab);
    if (info.status !== 'complete' || !(await activeTabs()).has(tabId)) return;
    const d = await isDisabled(tab);
    // Only local dev pages come back by themselves after a reload or navigation.
    if (isLiveUrl(tab.url) && !d.site && !d.tab) await activate(tabId).catch(() => setActive(tabId, false));
    else await setActive(tabId, false);
  });

  browser.tabs.onRemoved.addListener(async (tabId) => {
    await setActive(tabId, false);
    const tabs = (await get<number[]>(session, 'disabledTabs', [])).filter((id) => id !== tabId);
    await set(session, 'disabledTabs', tabs);
  });

  // Tabs send everything; our options page only asks for the state, to show the daemon's status.
  listen<ToBackground>((msg, sender) => (sender.tab || msg.t === 'state' ? handleContent(msg, sender) : undefined));
});
