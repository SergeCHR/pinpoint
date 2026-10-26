#!/usr/bin/env bun
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT } from '@pinpoint/shared';
import { startDaemon } from './server';

const USAGE = `pinpoint <command>

  daemon [--port N]   Run the daemon (WebSocket for the extension, MCP at /mcp)
  install-service     Write a systemd user unit for the daemon
  mcp-config          Print how to register the MCP server with agents
`;

function port(args: string[]): number {
  const i = args.indexOf('--port');
  const raw = i >= 0 ? args[i + 1] : process.env.PINPOINT_PORT;
  const n = raw ? Number(raw) : DEFAULT_PORT;
  if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid port: ${raw}`);
  return n;
}

const [cmd = 'daemon', ...args] = process.argv.slice(2);

switch (cmd) {
  case 'daemon': {
    const p = port(args);
    const d = await startDaemon({ port: p });
    console.log(`pinpoint daemon on http://127.0.0.1:${p} (MCP: /mcp) — data in ${d.store.root}`);
    break;
  }
  case 'install-service': {
    const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user');
    const unit = join(dir, 'pinpoint.service');
    await mkdir(dir, { recursive: true });
    await writeFile(
      unit,
      `[Unit]
Description=pinpoint daemon (browser snips for coding agents)

[Service]
ExecStart=${process.execPath} ${import.meta.path} daemon --port ${port(args)}
Restart=on-failure

[Install]
WantedBy=default.target
`,
    );
    console.log(`Wrote ${unit}\nEnable it with:\n  systemctl --user daemon-reload && systemctl --user enable --now pinpoint`);
    break;
  }
  case 'mcp-config': {
    const url = `http://127.0.0.1:${port(args)}/mcp`;
    console.log(`Claude Code:
  claude mcp add --transport http pinpoint ${url}

Codex (~/.codex/config.toml):
  [mcp_servers.pinpoint]
  url = "${url}"

Cursor (.cursor/mcp.json):
  { "mcpServers": { "pinpoint": { "url": "${url}" } } }
`);
    break;
  }
  default:
    console.log(USAGE);
    process.exit(cmd === 'help' || cmd === '--help' ? 0 : 1);
}
