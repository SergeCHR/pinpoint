#!/usr/bin/env bun
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PORT } from '@pinpoint/shared';
import { relay } from './relay';
import { startDaemon } from './server';
import { setup, systemContext } from './setup';
import { codexBlock } from './setup/codex';
import { displayCommand } from './setup/quote';
import { serverSpec } from './setup/spec';
import { VERSION } from './version';

const USAGE = `pinpoint <command>

  daemon [--port N]   Run the daemon (WebSocket for the extension, MCP at /mcp)
  mcp [--port N]      MCP over stdio for agents; starts the daemon if it isn't running
  setup [--yes] [--dry-run]
                      Register pinpoint with Claude Code, Codex and Cursor, asking first
  install-service     Write a systemd user unit for the daemon
  mcp-config          Print how to register the MCP server with agents by hand
  --version           Print the version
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
    let d: Awaited<ReturnType<typeof startDaemon>>;
    try {
      d = await startDaemon({ port: p });
    } catch (err) {
      if ((err as { code?: string }).code !== 'EADDRINUSE') throw err;
      console.error(`pinpoint: port ${p} is already in use`);
      process.exit(1);
    }
    console.log(`pinpoint daemon on http://127.0.0.1:${p} (MCP: /mcp) — data in ${d.store.root}`);
    break;
  }
  case 'mcp': {
    try {
      await relay(port(args));
    } catch (err) {
      console.error(`pinpoint: ${(err as Error).message}`);
      process.exit(1);
    }
    process.exit(0);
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
  case 'setup': {
    const ctx = await systemContext();
    try {
      await setup(ctx, serverSpec(port(args)), { yes: args.includes('--yes') || args.includes('-y'), dryRun: args.includes('--dry-run') });
    } finally {
      ctx.close();
    }
    break;
  }
  case 'mcp-config': {
    const p = port(args);
    const spec = serverSpec(p);
    const url = `http://127.0.0.1:${p}/mcp`;
    console.log(`Over stdio (starts the daemon when needed):

Claude Code:
  ${displayCommand(['claude', 'mcp', 'add', '--scope', 'user', 'pinpoint', '--', spec.command, ...spec.args])}

Codex (~/.codex/config.toml):
  [mcp_servers.pinpoint]
  ${codexBlock(spec).join('\n  ')}

Cursor (~/.cursor/mcp.json):
  { "mcpServers": { "pinpoint": ${JSON.stringify(spec)} } }

Or over HTTP, if you keep the daemon running yourself:

  claude mcp add --transport http pinpoint ${url}

  [mcp_servers.pinpoint]
  url = "${url}"

  { "mcpServers": { "pinpoint": { "url": "${url}" } } }
`);
    break;
  }
  case 'version':
  case '--version':
  case '-v':
    console.log(VERSION);
    break;
  default:
    console.log(USAGE);
    process.exit(cmd === 'help' || cmd === '--help' || cmd === '-h' ? 0 : 1);
}
