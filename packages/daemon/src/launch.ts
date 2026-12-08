import { spawn } from 'node:child_process';
import { mkdirSync, openSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { dataDir } from './paths';

const PROBE_TIMEOUT_MS = 2_000;
const START_TIMEOUT_MS = 15_000;
const LOG_MAX_BYTES = 1024 * 1024;

/** A compiled binary runs its entry from Bun's virtual filesystem: `/$bunfs/…`, or `B:\~BUN\…` on Windows. */
export const isCompiled = (main: string) => main.startsWith('/$bunfs/') || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(main);

/** How to run this same CLI again: the binary alone, or `bun <script>` from source. */
export function selfCommand(execPath = process.execPath, main = Bun.main): string[] {
  return isCompiled(main) ? [execPath] : [execPath, main];
}

export const daemonLog = () => join(dataDir(), 'daemon.log');

export type PortState = { kind: 'pinpoint'; pid: number } | { kind: 'free' } | { kind: 'other'; detail: string };

/** What is listening on the port: a pinpoint daemon (it answers /health as one), nothing, or something else. */
export async function probe(port: number): Promise<PortState> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const body = (await res.json().catch(() => undefined)) as { app?: unknown; pid?: unknown } | undefined;
    if (res.ok && body?.app === 'pinpoint') return { kind: 'pinpoint', pid: Number(body.pid) };
    return { kind: 'other', detail: `HTTP ${res.status} on /health` };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ECONNREFUSED' || code === 'ConnectionRefused') return { kind: 'free' };
    return { kind: 'other', detail: (err as Error).message };
  }
}

/** Starts `pinpoint daemon` so it outlives the caller: own session, hidden window on Windows, output to the log. */
export function spawnDaemon(port: number): number | undefined {
  const log = daemonLog();
  mkdirSync(join(log, '..'), { recursive: true });
  let flags = 'a';
  try {
    if (statSync(log).size > LOG_MAX_BYTES) flags = 'w';
  } catch {
    // no log yet
  }
  const fd = openSync(log, flags);
  const [cmd, ...args] = selfCommand();
  const child = spawn(cmd!, [...args, 'daemon', '--port', String(port)], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
    // Not the agent's working directory, which Windows would then refuse to delete.
    cwd: homedir(),
  });
  child.unref();
  return child.pid;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Reuses the daemon on `port` or starts one. When two callers race, both spawn, the loser's
 * daemon fails to bind and exits, and both end up talking to the winner.
 */
export async function ensureDaemon(port: number): Promise<{ started: boolean; pid: number }> {
  const first = await probe(port);
  if (first.kind === 'pinpoint') return { started: false, pid: first.pid };
  if (first.kind === 'other') {
    throw new Error(`port ${port} is in use by something that is not pinpoint (${first.detail}). Stop it, or set PINPOINT_PORT to another port.`);
  }
  spawnDaemon(port);
  const deadline = Date.now() + START_TIMEOUT_MS;
  let last: PortState = first;
  while (Date.now() < deadline) {
    await sleep(100);
    last = await probe(port);
    if (last.kind === 'pinpoint') return { started: true, pid: last.pid };
  }
  const why = last.kind === 'other' ? `port ${port} answers, but not as pinpoint (${last.detail})` : 'it never answered';
  throw new Error(`could not start the pinpoint daemon: ${why}. See ${daemonLog()}`);
}
