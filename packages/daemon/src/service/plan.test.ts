import { describe, expect, test } from 'bun:test';
import {
  backgroundExe,
  daemonArgv,
  linuxCommands,
  macCommands,
  macLog,
  plist,
  plistPath,
  RUN_KEY,
  setGuiSubsystem,
  systemdArg,
  systemdUnit,
  unitPath,
  winArg,
  winCommandLine,
  winCommands,
  winLog,
} from './plan';

const linux = { platform: 'linux' as const, env: {}, home: '/home/jane' };
const mac = { platform: 'darwin' as const, env: {}, home: '/Users/Jane Doe' };
const win = { platform: 'win32' as const, env: { LOCALAPPDATA: 'C:\\Users\\Jane Doe\\AppData\\Local' }, home: 'C:\\Users\\Jane Doe' };

describe('daemon command', () => {
  test('adds the port only when it is not the default', () => {
    expect(daemonArgv(['/bin/pinpoint'], 7317)).toEqual(['/bin/pinpoint', 'daemon']);
    expect(daemonArgv(['/bin/bun', '/src/cli.ts'], 7400, ['--data', '/d'])).toEqual(['/bin/bun', '/src/cli.ts', 'daemon', '--port', '7400', '--data', '/d']);
  });
});

describe('linux systemd unit', () => {
  test('lives in XDG_CONFIG_HOME, else ~/.config', () => {
    expect(unitPath(linux)).toBe('/home/jane/.config/systemd/user/pinpoint.service');
    expect(unitPath({ ...linux, env: { XDG_CONFIG_HOME: '/cfg' } })).toBe('/cfg/systemd/user/pinpoint.service');
  });

  test('quotes spaces and escapes systemd specifiers and variables', () => {
    expect(systemdArg('/home/jane/.local/bin/pinpoint')).toBe('/home/jane/.local/bin/pinpoint');
    expect(systemdArg('/home/jane/my apps/pinpoint')).toBe('"/home/jane/my apps/pinpoint"');
    expect(systemdArg('/opt/100%/$HOME')).toBe('/opt/100%%/$$HOME');
    expect(systemdArg('a "b" \\c')).toBe('"a \\"b\\" \\\\c"');
  });

  test('runs the daemon, restarts on failure and starts with the user session', () => {
    const unit = systemdUnit(['/home/jane/my apps/pinpoint', 'daemon', '--port', '7400']);
    expect(unit).toContain('ExecStart="/home/jane/my apps/pinpoint" daemon --port 7400\n');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('WantedBy=default.target');
  });

  test('systemctl calls', () => {
    expect(linuxCommands.start.map((c) => c.args.join(' '))).toEqual(['--user daemon-reload', '--user enable pinpoint.service', '--user restart pinpoint.service']);
    expect(linuxCommands.uninstall[0]).toEqual({ file: 'systemctl', args: ['--user', 'disable', '--now', 'pinpoint.service'], mayFail: true });
  });
});

describe('macOS LaunchAgent', () => {
  test('plist path and log in the data folder', () => {
    expect(plistPath(mac)).toBe('/Users/Jane Doe/Library/LaunchAgents/pinpoint.daemon.plist');
    expect(macLog(mac)).toBe('/Users/Jane Doe/Library/Application Support/pinpoint/daemon.log');
  });

  test('plist runs at load, stays alive, logs to the data folder, and escapes XML', () => {
    const out = plist(['/Users/Jane Doe/bin/pin&point', 'daemon'], '/Users/Jane Doe/Library/Application Support/pinpoint/daemon.log');
    expect(out).toContain('<string>pinpoint.daemon</string>');
    expect(out).toContain('    <string>/Users/Jane Doe/bin/pin&amp;point</string>\n    <string>daemon</string>');
    expect(out).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(out).toContain('<key>KeepAlive</key>\n  <true/>');
    expect(out).toContain('<key>StandardErrorPath</key>\n  <string>/Users/Jane Doe/Library/Application Support/pinpoint/daemon.log</string>');
    // Well-formed: one opening tag per closing tag.
    for (const tag of ['dict', 'array', 'plist']) expect(out.split(`<${tag}`).length).toBe(out.split(`</${tag}>`).length);
  });

  test('launchctl: boot out any old copy, enable, bootstrap into the GUI domain', () => {
    const cmds = macCommands(501, '/Users/Jane Doe/Library/LaunchAgents/pinpoint.daemon.plist');
    expect(cmds.stop).toEqual([{ file: 'launchctl', args: ['bootout', 'gui/501/pinpoint.daemon'], mayFail: true }]);
    expect(cmds.start).toEqual([
      { file: 'launchctl', args: ['enable', 'gui/501/pinpoint.daemon'] },
      { file: 'launchctl', args: ['bootstrap', 'gui/501', '/Users/Jane Doe/Library/LaunchAgents/pinpoint.daemon.plist'] },
    ]);
    expect(cmds.uninstall[0]!.args).toEqual(['bootout', 'gui/501/pinpoint.daemon']);
  });
});

describe('windows Run entry', () => {
  test('the windowless copy and the log live in the data folder', () => {
    expect(backgroundExe(win, 'C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\bin\\pinpoint.exe')).toBe(
      'C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\bin\\pinpointw.exe',
    );
    expect(backgroundExe(win, 'C:\\Program Files\\bun\\bun.exe')).toBe('C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\bin\\bunw.exe');
    expect(winLog(win)).toBe('C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\daemon.log');
  });

  test.each([
    ['C:\\bin\\pinpointw.exe', 'C:\\bin\\pinpointw.exe'],
    ['C:\\Users\\Jane Doe\\pinpointw.exe', '"C:\\Users\\Jane Doe\\pinpointw.exe"'],
    ['C:\\Users\\Jane Doe\\data\\', '"C:\\Users\\Jane Doe\\data\\\\"'],
    ['say "hi"', '"say \\"hi\\""'],
    ['', '""'],
  ])('quotes %p as %p', (arg, quoted) => expect(winArg(arg)).toBe(quoted));

  test('reg add writes the whole command line as one REG_SZ value', () => {
    const value = winCommandLine(['C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\bin\\pinpointw.exe', 'daemon', '--log', 'C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\daemon.log']);
    expect(value).toBe('"C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\bin\\pinpointw.exe" daemon --log "C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\daemon.log"');
    const cmds = winCommands(value);
    expect(cmds.add).toEqual({ file: 'reg', args: ['add', RUN_KEY, '/v', 'pinpoint', '/t', 'REG_SZ', '/d', value, '/f'] });
    expect(RUN_KEY).toBe('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run');
    expect(cmds.query.args).toEqual(['query', RUN_KEY, '/v', 'pinpoint']);
    expect(cmds.delete).toEqual({ file: 'reg', args: ['delete', RUN_KEY, '/v', 'pinpoint', '/f'], mayFail: true });
  });

  /** The smallest header chain setGuiSubsystem reads: MZ, e_lfanew, PE signature, optional header magic, subsystem. */
  function fakePe(magic: number, subsystem = 3): Uint8Array {
    const buf = new Uint8Array(0x200);
    const dv = new DataView(buf.buffer);
    dv.setUint16(0, 0x5a4d, true);
    dv.setUint32(0x3c, 0x80, true);
    dv.setUint32(0x80, 0x00004550, true);
    dv.setUint16(0x80 + 24, magic, true);
    dv.setUint16(0x80 + 24 + 68, subsystem, true);
    return buf;
  }

  test.each([0x20b, 0x10b])('flips the subsystem from console to GUI and refreshes the checksum (magic %p), nothing else', (magic) => {
    const before = fakePe(magic);
    const after = setGuiSubsystem(before);
    const dv = new DataView(after.buffer);
    expect(dv.getUint16(0x80 + 24 + 68, true)).toBe(2);
    expect(new DataView(before.buffer).getUint16(0x80 + 24 + 68, true)).toBe(3);
    // Words: MZ 0x5a4d, e_lfanew 0x80, "PE" 0x4550, magic, subsystem 2; plus the 0x200-byte length.
    expect(dv.getUint32(0x80 + 24 + 64, true)).toBe(0x5a4d + 0x80 + 0x4550 + magic + 2 + 0x200);
    const diff = [...after].flatMap((b, i) => (b === before[i] ? [] : [i]));
    expect(diff.every((i) => i === 0x80 + 24 + 68 || (i >= 0x80 + 24 + 64 && i < 0x80 + 24 + 68))).toBe(true);
  });

  test('refuses anything that is not a PE file', () => {
    expect(() => setGuiSubsystem(new TextEncoder().encode('#!/bin/sh\n'.padEnd(0x100)))).toThrow('no MZ header');
    const noPe = fakePe(0x20b);
    noPe[0x80] = 0;
    expect(() => setGuiSubsystem(noPe)).toThrow('no PE header');
  });
});
