#!/usr/bin/env bun
import { appendFileSync } from 'node:fs';
import { format } from 'node:util';
import { DEFAULT_PORT } from '@pinpoint/shared';
import { relay } from './relay';
import { startDaemon } from './server';
import { installService, serviceStatus, serviceStep, uninstallService } from './service';
import { setup, systemContext } from './setup';
import { codexBlock } from './setup/codex';
import { displayCommand } from './setup/quote';
import { serverSpec } from './setup/spec';
import { Store } from './store';
import { VERSION } from './version';

const USAGE = `pinpoint <command>

  daemon [--port N] [--data DIR] [--log FILE]
                      Run the daemon (WebSocket for the extension, MCP at /mcp)
  mcp [--port N]      MCP over stdio for agents; starts the daemon if it isn't running
  setup [--yes] [--dry-run] [--service]
                      Register pinpoint with Claude Code, Codex and Cursor, asking first;
                      then offer to start the daemon at login (--service accepts that with --yes)
  service install|uninstall|status
                      Start the daemon at login (systemd, launchd, or the Windows Run key)
  mcp-config          Print how to register the MCP server with agents by hand
  --version           Print the version
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function port(args: string[]): number {
  const raw = flag(args, '--port') ?? process.env.PINPOINT_PORT;
  const n = raw ? Number(raw) : DEFAULT_PORT;
  if (!Number.isInteger(n) || n <= 0) throw new Error(`invalid port: ${raw}`);
  return n;
}

const [cmd = 'daemon', ...args] = process.argv.slice(2);

switch (cmd) {
  case 'daemon': {
    const p = port(args);
    const log = flag(args, '--log');
    if (log) {
      // A windowless Windows process has no console to write to.
      const write = (...a: unknown[]) => appendFileSync(log, format(...a) + '\n');
      console.log = console.error = write;
    }
    const data = flag(args, '--data');
    let d: Awaited<ReturnType<typeof startDaemon>>;
    try {
      d = await startDaemon({ port: p, store: data ? new Store(data) : undefined });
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
  case 'install-service':
  case 'service': {
    const action = cmd === 'install-service' ? 'install' : args[0];
    const p = port(args);
    try {
      if (action === 'install') console.log((await installService(p)).join('\n'));
      else if (action === 'uninstall') console.log((await uninstallService(p)).join('\n'));
      else if (action === 'status') console.log((await serviceStatus(p)).join('\n'));
      else {
        console.log('pinpoint service install|uninstall|status [--port N]');
        process.exit(1);
      }
    } catch (err) {
      console.error(`pinpoint: ${(err as Error).message}`);
      process.exit(1);
    }
    break;
  }
  case 'setup': {
    const ctx = await systemContext();
    try {
      const p = port(args);
      const opts = { yes: args.includes('--yes') || args.includes('-y'), dryRun: args.includes('--dry-run'), service: args.includes('--service') };
      await setup(ctx, serverSpec(p), opts, [serviceStep(p, ctx.print)]);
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
