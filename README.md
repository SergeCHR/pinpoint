# pinpoint

Point at the UI that feels off and hand it to your coding agent, instead of describing it and hoping.

Click an element, or drag over a region, and type a note. pinpoint captures:

- a screenshot with the element outlined and numbered
- the DOM, the computed styles that matter, and the box model
- the parent and siblings, with their sizes and positions
- the **React component and `file:line` where the JSX was written**, resolved through the dev server's source maps

Collect several snips into a batch and press **Copy** to paste it into any agent. Or tell your agent to watch pinpoint once, and every **Send** goes straight to it over MCP.

## Setup

You need a Chromium-based browser (Chrome, Edge, Brave, Arc…).

**1. Install the CLI.** On macOS or Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/SergeCHR/pinpoint/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/SergeCHR/pinpoint/main/install.ps1 | iex
```

This downloads the binary for your system from the latest release, checks it against `SHA256SUMS`, puts it in `~/.local/bin` (Windows: `%LOCALAPPDATA%\pinpoint\bin`, added to your PATH), and runs `pinpoint setup`. Set `PINPOINT_VERSION=0.1.0` to install a particular release.

`setup` finds Claude Code, Codex and Cursor, shows exactly what it will change for each, and asks first (`--yes` accepts all, `--dry-run` only shows; pass them as `| sh -s -- --yes`). It registers `pinpoint mcp`, which speaks MCP over stdio: it uses the daemon if one is running, and otherwise starts one in the background that keeps running after the agent exits (its output goes to `daemon.log` in the data folder). Running it again is safe; it only updates entries that are out of date. To register by hand, `pinpoint mcp-config` prints the entry for each agent, plus the HTTP form for a daemon you keep running yourself:

```sh
claude mcp add --transport http pinpoint http://127.0.0.1:7317/mcp
```

**2. Load the extension.** Until it's on the Chrome Web Store: download [`pinpoint-extension.zip`](https://github.com/SergeCHR/pinpoint/releases/latest/download/pinpoint-extension.zip) and unzip it, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and select the unzipped folder.

That's it. Ask your agent to watch pinpoint (see [Watch mode](#watch-mode)), snip something and press **Send**. Or press **Copy** and paste.

### Start at login

Agents start the daemon when they need it. To have the extension connected from login, before any agent runs, `setup` offers this as its last step (default No), or:

```sh
pinpoint service install      # also: service status, service uninstall
```

| | |
|---|---|
| **Linux** | A systemd user unit, `~/.config/systemd/user/pinpoint.service`, enabled and started. Logs: `journalctl --user -u pinpoint`. Without a systemd user session, start `pinpoint daemon` from your desktop's autostart. |
| **macOS** | A LaunchAgent, `~/Library/LaunchAgents/pinpoint.daemon.plist`, loaded with `launchctl` and kept alive. Logs go to `daemon.log` in the data folder. |
| **Windows** | A `pinpoint` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, which needs no admin rights. It starts `pinpointw.exe`, a copy of the binary marked as a GUI program so no console window opens, kept in the data folder. The install script refreshes it when you update. |

Installing stops a daemon an agent already started, so the service owns the port.

## Using it

| | |
|---|---|
| **Toolbar icon** | Turn pick mode on or off for this tab. There's no shortcut by default; you can set one at `chrome://extensions/shortcuts`. |
| **Side strip** | pinpoint opens as a small strip on the right edge: snip count, pause, copy, and **‹** to expand the full tray. Drag it anywhere; the tray's **−** collapses back to it. |
| **Click** | Snip the highlighted element. The page's own click handlers don't fire. |
| **Drag** | Snip a region: every element inside it, or the element that contains it. |
| `[` / `]` | Move the highlight to the parent or child. |
| **Hold `Space`** | Use the page normally while held, e.g. to open a modal. The strip and tray also have a pause button. |
| `F` | Freeze the page: what's hovered stays hovered, the page stops hearing about the pointer (so hover menus stay open while you snip inside them), and CSS and Web Animations pause where they are. `F` again releases it. The strip and tray also have a freeze button. |
| **Enter / Esc** | Save or discard the note. |
| **Hover a row** | Preview the screenshot beside the tray. The snip's badge on the page lights up. |
| **Zoom & mark up** | The row's zoom button (or a click on the preview) opens the screenshot. Draw on it with the pen (`P`) or box (`B`), pan with `V`, Space or scroll, zoom with ⌘/Ctrl+scroll, `+`/`−`, `0` to fit. |
| **Copy** / **Send** | Copy the batch as markdown. While an agent is watching, the button reads **Send** and also hands the batch to the agent; it still copies. |

Hover states survive snipping: hover the menu open, then click the item. For a menu or tooltip that closes when the pointer heads for the tray, press `F` while it's open.

A snip records the animations running on the element and its ancestors: what's animating, from and to which values, duration, easing, and how far along it is. Freeze first to catch one mid-flight. Animations driven from JavaScript frame by frame (springs, `requestAnimationFrame` loops) aren't seen and keep running when frozen; Web Animations, which some libraries use for transforms and opacity, are. Hover is held through the page's stylesheets, so rules in a stylesheet loaded from another origin keep following the pointer.

Right-click the icon for **Disable on this site** or **Disable in this tab**. On a disabled site pinpoint injects nothing and the icon is greyed out. Manage blocked sites on the extension's options page.

When the daemon isn't running, the tray and the options page say so and how to start it, and the strip's expand button carries a mark. Copy still works; a batch of several snips is copied without its screenshots.

On `localhost` and `127.0.0.1`, pick mode comes back after a reload or hot-reload. Snips whose element is gone are marked *detached*. The batch is stored in the extension and the daemon, so a reload never loses it.

## MCP tools

| Tool | |
|---|---|
| `get_latest_batch` | The batch in your tray right now, sent or not: markdown plus screenshots. Empty after **Clear**. |
| `wait_for_batch(timeout_seconds?)` | Blocks until you press **Send**, then returns that batch. Returns empty-handed after 50 s by default, so the agent calls it again. |
| `get_snip(n)` | One snip as rendered markdown, its full JSON, and its screenshot (marked up, then the original). |
| `inspect(n, selector?)` | The element's live computed styles, box model and DOM (localhost only). |
| `screenshot(n, selector?, region?)` | A fresh screenshot of the live page (localhost only), to check a fix. |

Live tools only work on `localhost` and `127.0.0.1`. The tab must be visible, and you must have clicked the pinpoint icon on it since it loaded, because Chrome only allows screenshots after a user gesture (`activeTab`).

### Watch mode

Ask your agent to **watch pinpoint**, or in Claude Code run `/mcp__pinpoint__watch` (the server's `watch` prompt). The agent then loops: it calls `wait_for_batch`, fixes what you send, checks the fix on localhost with `inspect` and `screenshot`, and waits again until you tell it to stop.

While it watches, the tray says so and Copy becomes **Send**. A batch you send while the agent is busy waits for its next call. If you send the same batch again with more snips, the agent is told which ones it already had. Cancelling the agent's call (Esc, Ctrl+C) ends the watch; so does 10 minutes without a call. If two agents watch at once, both get each batch.

`wait_for_batch` returns after 50 s by default, under the 60 s tool timeout of Codex and similar clients. Each empty return shows up as a short tool call in the agent's transcript.

## Layout

```
packages/shared     snip schema (valibot), daemon protocol, markdown renderer
packages/daemon     Bun: WebSocket for the extension, MCP at /mcp, source-map resolution, storage
packages/extension  WXT / MV3: background worker, in-page overlay (closed shadow DOM, top layer), MAIN-world fiber reader
playground          a Vite + React page with deliberately off UI, for trying things out
e2e/smoke.mjs       headless Chromium end-to-end test
```

Marks drawn in the viewer are stored on the snip (`ink`, in CSS px from the crop's corner). The daemon draws them into `<snip>.marked.png` next to the original. The markdown and the MCP tools point the agent at the marked image and keep the original path alongside.

Snips are stored in `batches/<id>/` inside the data folder and deleted after 14 days. The data folder is `$XDG_DATA_HOME/pinpoint` (default `~/.local/share/pinpoint`) on Linux, `~/Library/Application Support/pinpoint` on macOS and `%LOCALAPPDATA%\pinpoint` on Windows; `PINPOINT_DATA` overrides it. The daemon listens on `127.0.0.1:7317` (override with `PINPOINT_PORT`). It only accepts WebSocket connections from extension origins, and only MCP requests without a web `Origin`.

## Development

Needs Bun ≥ 1.4.

```sh
bun install
bun run dev
```

`dev` runs everything from source in one terminal, each line prefixed with where it came from:

- **daemon**: on port `7318`, with data in `.dev-data/`, restarted when its code changes. An installed pinpoint keeps its own daemon on `7317`, so both can run at once. Set `PINPOINT_DEV_PORT` to use another port.
- **ext**: the extension in WXT dev mode, built into `packages/extension/.output/chrome-mv3-dev` and pointed at the dev daemon. Load that folder once with **Load unpacked**. After that, it rebuilds and reloads itself when you save. It shows up as **pinpoint (dev)**. Turn off the installed extension while you work, so that only one of them reacts on the page.
- **play**: the playground on http://localhost:5173.

To see what the extension is doing: on `chrome://extensions`, click **service worker** under pinpoint (dev) to see the background's console. The overlay and the fiber reader log to the page's own DevTools console. When the extension reloads, reload the page too, because the old overlay is cut off from the new extension.

To point an agent at the dev daemon instead of the installed one:

```sh
claude mcp add --transport http pinpoint-dev http://127.0.0.1:7318/mcp
```

To use a source checkout as your everyday pinpoint instead, without the dev servers:

```sh
bun run build:ext                                  # → packages/extension/.output/chrome-mv3, load it unpacked
bun packages/daemon/src/cli.ts setup               # registers `bun …/cli.ts mcp` with your agents
```

```sh
bun test                          # daemon, markdown and overlay unit tests
bun run typecheck
bun run daemon & bun run playground &
bun run build:ext:e2e && bun run e2e && bun run e2e:ui
```

The e2e build adds `<all_urls>` because headless Chromium has no toolbar to click, so it can't get `activeTab`. Never load that build day to day.

`bun run build:bin` cross-compiles the CLI into standalone binaries for Linux, macOS (x64 and arm64) and Windows x64, with a `SHA256SUMS`, in `dist/bin/`. `bun scripts/build-bin.ts linux-x64` builds just one.

To release, bump `version` in `packages/daemon/package.json` and `packages/extension/package.json`, then push a tag `v<version>`. The release workflow runs the tests on Linux, macOS and Windows, builds the binaries and the extension zip, and attaches them with `SHA256SUMS` to a GitHub Release. CI runs the same tests on every push and pull request.

To try the install scripts against a local build, point `PINPOINT_BASE_URL` at it: `PINPOINT_BASE_URL=file://$PWD/dist/bin sh install.sh` (`install.ps1` also takes a folder path).

## Not yet

- Logic that relates snips to each other, such as gaps and alignment deltas between them. Page-coordinate rects are already stored for it.
- Forcing `:hover`/`:focus` and freezing the page.
- Stitched screenshots of elements taller than the viewport. For now these are marked `truncated`.
- An expanded mode with the matched CSS rules and their source files.
- Firefox.
