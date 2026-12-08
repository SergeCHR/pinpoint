// What "start the daemon at login" writes and runs on each OS. Pure, so every OS is unit-tested from any OS.
import { DEFAULT_PORT } from '@pinpoint/shared';
import { dataDir, type Host, pathFor } from '../paths';

export const UNIT = 'pinpoint.service';
export const LABEL = 'pinpoint.daemon';
export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_VALUE = 'pinpoint';

/** A command to run; `mayFail` for cleanup steps that fail when there is nothing to clean up. */
export interface Cmd {
  file: string;
  args: string[];
  mayFail?: boolean;
}

export function daemonArgv(self: string[], port: number, extra: string[] = []): string[] {
  return [...self, 'daemon', ...(port === DEFAULT_PORT ? [] : ['--port', String(port)]), ...extra];
}

// ---------- Linux: a systemd user unit ----------

export const unitPath = (host: Host) =>
  pathFor('linux').join(host.env.XDG_CONFIG_HOME || pathFor('linux').join(host.home, '.config'), 'systemd', 'user', UNIT);

/** ExecStart= splits on spaces, unquotes "…" with C escapes, and expands % specifiers and $ variables. */
export function systemdArg(arg: string): string {
  const escaped = arg.replace(/%/g, '%%').replace(/\$/g, '$$$$');
  if (!/[\s"'\\]/.test(arg) && arg !== '') return escaped;
  return `"${escaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function systemdUnit(argv: string[]): string {
  return `[Unit]
Description=pinpoint daemon (browser snips for coding agents)

[Service]
ExecStart=${argv.map(systemdArg).join(' ')}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

const systemctl = (...args: string[]): Cmd => ({ file: 'systemctl', args: ['--user', ...args] });
export const linuxCommands = {
  stop: [systemctl('stop', UNIT)].map((c) => ({ ...c, mayFail: true })),
  start: [systemctl('daemon-reload'), systemctl('enable', UNIT), systemctl('restart', UNIT)],
  uninstall: [{ ...systemctl('disable', '--now', UNIT), mayFail: true }, systemctl('daemon-reload')],
};

// ---------- macOS: a LaunchAgent ----------

export const plistPath = (host: Host) => pathFor('darwin').join(host.home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
export const macLog = (host: Host) => pathFor('darwin').join(dataDir({ ...host, platform: 'darwin' }), 'daemon.log');

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function plist(argv: string[], log: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

export const macCommands = (uid: number, path: string) => ({
  stop: [{ file: 'launchctl', args: ['bootout', `gui/${uid}/${LABEL}`], mayFail: true }],
  // `enable` undoes an earlier `launchctl disable`, which would make bootstrap fail.
  start: [
    { file: 'launchctl', args: ['enable', `gui/${uid}/${LABEL}`] },
    { file: 'launchctl', args: ['bootstrap', `gui/${uid}`, path] },
  ],
  uninstall: [{ file: 'launchctl', args: ['bootout', `gui/${uid}/${LABEL}`], mayFail: true }],
});

// ---------- Windows: an HKCU Run entry that starts a windowless copy of the binary ----------

/**
 * A console program started from the Run key opens a console window. So the entry points at a copy of
 * the binary marked as a GUI program (see `setGuiSubsystem`), kept in the data folder: `pinpointw.exe`,
 * or `bunw.exe` when running from source.
 */
export function backgroundExe(host: Host, exe: string): string {
  const p = pathFor('win32');
  return p.join(dataDir({ ...host, platform: 'win32' }), 'bin', `${p.basename(exe).replace(/\.exe$/i, '')}w.exe`);
}

export const winLog = (host: Host) => pathFor('win32').join(dataDir({ ...host, platform: 'win32' }), 'daemon.log');

/** Quotes one argument the way Windows programs split their command line (CommandLineToArgvW rules). */
export function winArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const c of arg) {
    if (c === '\\') slashes++;
    else if (c === '"') {
      out += '\\'.repeat(slashes * 2 + 1) + '"';
      slashes = 0;
    } else {
      out += '\\'.repeat(slashes) + c;
      slashes = 0;
    }
  }
  return out + '\\'.repeat(slashes * 2) + '"';
}

export const winCommandLine = (argv: string[]) => argv.map(winArg).join(' ');

export const winCommands = (value: string) => ({
  query: { file: 'reg', args: ['query', RUN_KEY, '/v', RUN_VALUE] },
  add: { file: 'reg', args: ['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', value, '/f'] },
  delete: { file: 'reg', args: ['delete', RUN_KEY, '/v', RUN_VALUE, '/f'], mayFail: true },
});

const IMAGE_SUBSYSTEM_WINDOWS_GUI = 2;

/** The PE image checksum: 16-bit one's-complement-style sum of the file, skipping the field itself, plus the length. */
function peChecksum(buf: Uint8Array, at: number): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i += 2) {
    if (i === at || i === at + 2) continue;
    sum += buf[i]! | ((buf[i + 1] ?? 0) << 8);
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  return ((sum & 0xffff) + (sum >>> 16) + buf.length) >>> 0;
}

/**
 * Marks a PE executable as a GUI program, so Windows starts it without a console window. This is what
 * Bun's own `--windows-hide-console` does to a compiled binary: set the subsystem, refresh the checksum.
 */
export function setGuiSubsystem(exe: Uint8Array): Uint8Array {
  const out = new Uint8Array(exe);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  if (out.length < 0x40 || dv.getUint16(0, true) !== 0x5a4d) throw new Error('not a Windows executable (no MZ header)');
  const pe = dv.getUint32(0x3c, true);
  if (pe + 24 + 70 > out.length || dv.getUint32(pe, true) !== 0x00004550) throw new Error('not a Windows executable (no PE header)');
  const optional = pe + 24;
  const magic = dv.getUint16(optional, true);
  if (magic !== 0x10b && magic !== 0x20b) throw new Error('unknown PE optional header');
  // CheckSum and Subsystem sit at the same offsets in PE32 and PE32+ optional headers.
  dv.setUint16(optional + 68, IMAGE_SUBSYSTEM_WINDOWS_GUI, true);
  dv.setUint32(optional + 64, peChecksum(out, optional + 64), true);
  return out;
}
