import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { currentHost, dataDir, type Host } from '../paths';
import { probe, selfCommand } from '../launch';
import type { Step } from '../setup';
import {
  backgroundExe,
  type Cmd,
  daemonArgv,
  linuxCommands,
  macCommands,
  macLog,
  plist,
  plistPath,
  setGuiSubsystem,
  systemdUnit,
  unitPath,
  winCommandLine,
  winCommands,
  winLog,
} from './plan';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function run(cmd: Cmd): { code: number; output: string } {
  const r = spawnSync(cmd.file, cmd.args, { encoding: 'utf8', windowsHide: true });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}`.trim();
  if (r.status !== 0 && !cmd.mayFail) throw new Error(`${cmd.file} ${cmd.args.join(' ')} failed: ${output}`);
  return { code: r.status ?? 1, output };
}

const runAll = (cmds: Cmd[]) => cmds.forEach((c) => run(c));

/** Stops whatever pinpoint daemon holds the port (a service or one an agent started), so the service can own it. */
async function stopRunning(port: number): Promise<number | undefined> {
  const state = await probe(port);
  if (state.kind !== 'pinpoint') return undefined;
  try {
    process.kill(state.pid);
  } catch {
    return undefined;
  }
  for (let i = 0; i < 50 && (await probe(port)).kind === 'pinpoint'; i++) await sleep(100);
  return state.pid;
}

/** Extra daemon arguments: a data folder set through PINPOINT_DATA has to survive into the service's environment. */
function dataArgs(host: Host): string[] {
  return host.env.PINPOINT_DATA ? ['--data', host.env.PINPOINT_DATA] : [];
}

export type Support = { ok: true; where: string } | { ok: false; reason: string };

export function support(host: Host = currentHost()): Support {
  switch (host.platform) {
    case 'linux': {
      const r = spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' });
      return r.status === 0
        ? { ok: true, where: unitPath(host) }
        : { ok: false, reason: 'systemd user services are not available here. Start `pinpoint daemon` from your session’s autostart instead.' };
    }
    case 'darwin':
      return { ok: true, where: plistPath(host) };
    case 'win32':
      return { ok: true, where: 'HKCU\\…\\CurrentVersion\\Run, value "pinpoint"' };
    default:
      return { ok: false, reason: `starting at login isn't supported on ${host.platform}. Run \`pinpoint daemon\` yourself.` };
  }
}

export function isInstalled(host: Host = currentHost()): boolean {
  switch (host.platform) {
    case 'linux':
      return existsSync(unitPath(host));
    case 'darwin':
      return existsSync(plistPath(host));
    case 'win32':
      return run({ ...winCommands('').query, mayFail: true }).code === 0;
    default:
      return false;
  }
}

/** Registers the daemon to start at login and starts it now. Returns lines describing what happened. */
export async function installService(port: number, host: Host = currentHost(), self = selfCommand()): Promise<string[]> {
  const sup = support(host);
  if (!sup.ok) throw new Error(sup.reason);
  const done: string[] = [];
  const stopped = async () => {
    const pid = await stopRunning(port);
    if (pid) done.push(`Stopped the daemon that was already running (pid ${pid}), so the service owns the port.`);
  };

  if (host.platform === 'linux') {
    const path = unitPath(host);
    runAll(linuxCommands.stop);
    await stopped();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, systemdUnit(daemonArgv(self, port, dataArgs(host))));
    runAll(linuxCommands.start);
    done.push(`Wrote ${path} and started it (systemctl --user status pinpoint; logs: journalctl --user -u pinpoint).`);
  } else if (host.platform === 'darwin') {
    const path = plistPath(host);
    const cmds = macCommands(process.getuid!(), path);
    runAll(cmds.stop);
    await stopped();
    await mkdir(dirname(path), { recursive: true });
    await mkdir(dataDir(host), { recursive: true }); // launchd opens the log there before the daemon runs
    await writeFile(path, plist(daemonArgv(self, port, dataArgs(host)), macLog(host)));
    runAll(cmds.start);
    done.push(`Wrote ${path} and loaded it with launchctl. Logs: ${macLog(host)}`);
  } else {
    await stopped(); // also unlocks an older windowless copy so it can be replaced
    const [exe, ...rest] = self;
    const copy = backgroundExe(host, exe!);
    await mkdir(dirname(copy), { recursive: true });
    await writeFile(copy, setGuiSubsystem(await readFile(exe!)));
    const argv = daemonArgv([copy, ...rest], port, [...dataArgs(host), '--log', winLog(host)]);
    run(winCommands(winCommandLine(argv)).add);
    const [file, ...args] = argv;
    spawn(file!, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    done.push(`Added "pinpoint" to HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run and started ${copy}. Logs: ${winLog(host)}`);
  }

  for (let i = 0; i < 100; i++) {
    if ((await probe(port)).kind === 'pinpoint') return done;
    await sleep(100);
  }
  done.push(`The daemon hasn't answered on port ${port} yet; check \`pinpoint service status\` in a moment.`);
  return done;
}

export async function uninstallService(port: number, host: Host = currentHost(), self = selfCommand()): Promise<string[]> {
  const done: string[] = [];
  if (host.platform === 'linux') {
    const path = unitPath(host);
    runAll(linuxCommands.uninstall);
    await rm(path, { force: true });
    run({ file: 'systemctl', args: ['--user', 'daemon-reload'], mayFail: true });
    done.push(`Stopped and removed ${path}.`);
  } else if (host.platform === 'darwin') {
    const path = plistPath(host);
    runAll(macCommands(process.getuid!(), path).uninstall);
    await rm(path, { force: true });
    done.push(`Unloaded and removed ${path}.`);
  } else if (host.platform === 'win32') {
    run(winCommands('').delete);
    // The windowless copy can't be deleted while it runs; agents restart a daemon when they next need one.
    const pid = await stopRunning(port);
    if (pid) done.push(`Stopped the running daemon (pid ${pid}).`);
    await rm(backgroundExe(host, self[0]!), { force: true, maxRetries: 10, retryDelay: 200 });
    done.push('Removed the Run entry and the windowless copy.');
  }
  return done;
}

export async function serviceStatus(port: number, host: Host = currentHost()): Promise<string[]> {
  const sup = support(host);
  const state = await probe(port);
  const daemon =
    state.kind === 'pinpoint'
      ? `The daemon is answering on port ${port} (pid ${state.pid}).`
      : state.kind === 'free'
        ? `No daemon is answering on port ${port}.`
        : `Port ${port} is held by something that is not pinpoint (${state.detail}).`;
  if (!sup.ok) return [sup.reason, daemon];
  return [isInstalled(host) ? `Installed: starts at login (${sup.where}).` : 'Not installed: the daemon does not start at login.', daemon];
}

/** The optional last step of `pinpoint setup`. */
export function serviceStep(port: number, print: (line: string) => void, host: Host = currentHost()): Step {
  const title = 'Start pinpoint at login (optional)';
  const sup = support(host);
  if (!sup.ok) return { title, state: `not available: ${sup.reason}`, preview: [] };
  if (isInstalled(host)) return { title, state: 'already set up', preview: [] };
  return {
    title,
    state: 'off. Agents start the daemon when they need it; turn this on to have the extension connected from login',
    preview: [`run: pinpoint service install  (${sup.where})`],
    optional: true,
    apply: async () => (await installService(port, host)).forEach((l) => print(`  ${l}`)),
  };
}
