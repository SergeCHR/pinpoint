# pinpoint

Point at the UI that feels off and hand it to your coding agent, instead of describing it and hoping.

Click an element, or drag over a region, and type a note. pinpoint captures:

- a screenshot with the element outlined and numbered
- the DOM, the computed styles that matter, and the box model
- the parent and siblings, with their sizes and positions
- the **React component and `file:line` where the JSX was written**, resolved through the dev server's source maps

Collect several snips into a batch and press **Send**. You can paste the result into any agent, or the agent can fetch it over MCP.

## Setup

Requires Bun ≥ 1.4 and a Chromium-based browser.

```sh
bun install
bun run build:ext                                  # → packages/extension/.output/chrome-mv3
bun packages/daemon/src/cli.ts setup               # registers pinpoint with Claude Code, Codex and Cursor
```

`setup` finds the agents you have, shows exactly what it will change for each, and asks first (`--yes` accepts all, `--dry-run` only shows). It registers `pinpoint mcp`, which speaks MCP over stdio: it uses the daemon if one is running, and otherwise starts one in the background that keeps running after the agent exits (its output goes to `daemon.log` in the data folder). Running it again is safe; it only updates entries that are out of date. To register by hand, `mcp-config` prints the entry for each agent, plus the HTTP form for a daemon you keep running yourself:

```sh
claude mcp add --transport http pinpoint http://127.0.0.1:7317/mcp
```

Load the extension: open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and select `packages/extension/.output/chrome-mv3`.

### Start at login

Agents start the daemon when they need it. To have the extension connected from login, before any agent runs, `setup` offers this as its last step (default No), or:

```sh
pinpoint service install      # also: service status, service uninstall
```

| | |
|---|---|
| **Linux** | A systemd user unit, `~/.config/systemd/user/pinpoint.service`, enabled and started. Logs: `journalctl --user -u pinpoint`. Without a systemd user session, start `pinpoint daemon` from your desktop's autostart. |
| **macOS** | A LaunchAgent, `~/Library/LaunchAgents/pinpoint.daemon.plist`, loaded with `launchctl` and kept alive. Logs go to `daemon.log` in the data folder. |
| **Windows** | A `pinpoint` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, which needs no admin rights. It starts `pinpointw.exe`, a copy of the binary marked as a GUI program so no console window opens, kept in the data folder. Re-run `service install` after updating pinpoint. |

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
| **Enter / Esc** | Save or discard the note. |
| **Hover a row** | Preview the screenshot beside the tray. The snip's badge on the page lights up. |
| **Zoom & mark up** | The row's zoom button (or a click on the preview) opens the screenshot. Draw on it with the pen (`P`) or box (`B`), pan with `V`, Space or scroll, zoom with ⌘/Ctrl+scroll, `+`/`−`, `0` to fit. |
| **Copy** | Copy the batch as markdown, and mark it as the latest batch for MCP. |

Hover states survive snipping: hover the menu open, then click the item.

Right-click the icon for **Disable on this site** or **Disable in this tab**. On a disabled site pinpoint injects nothing and the icon is greyed out. Manage blocked sites on the extension's options page.

On `localhost` and `127.0.0.1`, pick mode comes back after a reload or hot-reload. Snips whose element is gone are marked *detached*. The batch is stored in the extension and the daemon, so a reload never loses it.

## MCP tools

| Tool | |
|---|---|
| `get_latest_batch` | The last batch you sent (or the one in progress): markdown plus screenshots. |
| `get_snip(n)` | One snip as rendered markdown, its full JSON, and its screenshot (marked up, then the original). |
| `inspect(n, selector?)` | The element's live computed styles, box model and DOM (localhost only). |
| `screenshot(n, selector?, region?)` | A fresh screenshot of the live page (localhost only), to check a fix. |

Live tools only work on `localhost` and `127.0.0.1`. The tab must be visible, and you must have clicked the pinpoint icon on it since it loaded, because Chrome only allows screenshots after a user gesture (`activeTab`).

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

```sh
bun test                          # daemon, markdown and overlay unit tests
bun run typecheck
bun run daemon & bun run playground &
bun run build:ext:e2e && bun run e2e && bun run e2e:ui
```

The e2e build adds `<all_urls>` because headless Chromium has no toolbar to click, so it can't get `activeTab`. Never load that build day to day.

`bun run build:bin` cross-compiles the CLI into standalone binaries for Linux, macOS (x64 and arm64) and Windows x64, with a `SHA256SUMS`, in `dist/bin/`. `bun scripts/build-bin.ts linux-x64` builds just one.

To release, bump `version` in `packages/daemon/package.json` and `packages/extension/package.json`, then push a tag `v<version>`. The release workflow runs the tests on Linux, macOS and Windows, builds the binaries and the extension zip, and attaches them with `SHA256SUMS` to a GitHub Release. CI runs the same tests on every push and pull request.

## Not yet

- Logic that relates snips to each other, such as gaps and alignment deltas between them. Page-coordinate rects are already stored for it.
- Forcing `:hover`/`:focus` and freezing the page.
- Stitched screenshots of elements taller than the viewport. For now these are marked `truncated`.
- An expanded mode with the matched CSS rules and their source files.
- Firefox.
