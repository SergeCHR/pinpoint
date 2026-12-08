import { afterAll, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeCommands, claudeStatus } from './claude';
import { editCodex } from './codex';
import { editCursor } from './cursor';
import { runSteps, type SetupContext, setup, type Step } from './index';
import { displayCommand, invocation } from './quote';
import { type Edit, type ServerSpec, serverSpec } from './spec';

const fixture = (name: string) => readFile(join(import.meta.dir, 'fixtures', name), 'utf8');
const spec: ServerSpec = { command: '/home/me/.local/bin/pinpoint', args: ['mcp'] };
const SPACED: ServerSpec[] = [
  { command: 'C:\\Users\\Jane Doe\\AppData\\Local\\pinpoint\\bin\\pinpoint.exe', args: ['mcp'] },
  { command: '/Users/Jane Doe/.local/bin/pinpoint', args: ['mcp'] },
  { command: 'C:\\Program Files\\bun\\bun.exe', args: ['C:\\Users\\Jane Doe\\src\\pin point\\cli.ts', 'mcp'] },
];

function changed(edit: Edit): string {
  if (edit.status !== 'missing' && edit.status !== 'stale') throw new Error(`expected a change, got ${JSON.stringify(edit)}`);
  return edit.text;
}

const toml = (text: string) => Bun.TOML.parse(text) as { mcp_servers: Record<string, Record<string, unknown>> };

describe('serverSpec', () => {
  test('binary or bun + script, then mcp; the port only when not the default', () => {
    expect(serverSpec(7317, ['/bin/pinpoint'])).toEqual({ command: '/bin/pinpoint', args: ['mcp'] });
    expect(serverSpec(7400, ['/bin/bun', '/src/cli.ts'])).toEqual({ command: '/bin/bun', args: ['/src/cli.ts', 'mcp', '--port', '7400'] });
  });
});

describe('codex config.toml', () => {
  test('creates the table when the file does not exist', () => {
    const edit = editCodex(undefined, spec);
    expect(edit.status).toBe('missing');
    expect(changed(edit)).toBe('[mcp_servers.pinpoint]\ncommand = "/home/me/.local/bin/pinpoint"\nargs = ["mcp"]\n');
  });

  test('appends to a file with other servers, leaving every existing line alone', async () => {
    const before = await fixture('codex-other-servers.toml');
    const after = changed(editCodex(before, spec));
    expect(after.startsWith(before.trimEnd() + '\n\n[mcp_servers.pinpoint]\n')).toBe(true);
    expect(toml(after).mcp_servers.github).toEqual({ command: 'github-mcp', args: ['--stdio'] });
  });

  test('updates a stale HTTP entry in place, keeping comments, other keys, its env table and other servers', async () => {
    const before = await fixture('codex-stale.toml');
    const edit = editCodex(before, spec);
    expect(edit.status).toBe('stale');
    const after = changed(edit);
    expect(after).toBe(`model = "gpt-5-codex"

# pinpoint, the old HTTP way
[mcp_servers.pinpoint]
command = "/home/me/.local/bin/pinpoint"
args = ["mcp"]
startup_timeout_sec = 20 # the user's own setting

[mcp_servers.pinpoint.env]
FOO = "bar"

[mcp_servers.other]
command = "other" # untouched
`);
    expect(toml(after).mcp_servers.pinpoint).toEqual({ command: spec.command, args: ['mcp'], startup_timeout_sec: 20, env: { FOO: 'bar' } });
  });

  test('an up-to-date entry is left as is, so a second run changes nothing', async () => {
    const once = changed(editCodex(await fixture('codex-stale.toml'), spec));
    expect(editCodex(once, spec)).toEqual({ status: 'current' });
  });

  test('a path change makes it stale again', () => {
    const once = changed(editCodex(undefined, spec));
    expect(editCodex(once, { command: '/opt/pinpoint', args: ['mcp'] }).status).toBe('stale');
  });

  test('forms it does not edit, and broken files, are left for the user', async () => {
    expect(editCodex(await fixture('codex-inline.toml'), spec).status).toBe('manual');
    expect(editCodex('this is = = not toml', spec).status).toBe('manual');
  });

  test('keeps CRLF line endings', () => {
    const after = changed(editCodex('model = "x"\r\n', spec));
    expect(after).toBe('model = "x"\r\n\r\n[mcp_servers.pinpoint]\r\ncommand = "/home/me/.local/bin/pinpoint"\r\nargs = ["mcp"]\r\n');
  });

  test.each(SPACED)('paths with spaces and backslashes round-trip: %p', (s) => {
    const after = changed(editCodex(undefined, s));
    expect(toml(after).mcp_servers.pinpoint).toEqual({ command: s.command, args: s.args });
  });
});

describe('cursor mcp.json', () => {
  test('creates the file content when it does not exist', () => {
    const after = changed(editCursor(undefined, spec));
    expect(JSON.parse(after)).toEqual({ mcpServers: { pinpoint: spec } });
  });

  test('updates a stale entry, keeping other servers, other keys, env and the 4-space indent', async () => {
    const before = await fixture('cursor-stale.json');
    const edit = editCursor(before, spec);
    expect(edit.status).toBe('stale');
    const after = changed(edit);
    expect(JSON.parse(after)).toEqual({
      mcpServers: {
        github: { command: 'github-mcp', args: ['--stdio'] },
        pinpoint: { env: { FOO: 'bar' }, command: spec.command, args: ['mcp'] },
      },
      otherSetting: true,
    });
    expect(after).toContain('\n    "mcpServers": {\n        "github"');
    expect(editCursor(after, spec)).toEqual({ status: 'current' });
  });

  test('adds to an existing file without pinpoint', () => {
    const after = changed(editCursor('{ "mcpServers": { "a": { "command": "a" } } }', spec));
    expect(Object.keys(JSON.parse(after).mcpServers)).toEqual(['a', 'pinpoint']);
  });

  test('JSON with comments is left for the user', () => {
    expect(editCursor('{ // hi\n "mcpServers": {} }', spec).status).toBe('manual');
  });

  test.each(SPACED)('paths with spaces and backslashes round-trip: %p', (s) => {
    expect(JSON.parse(changed(editCursor(undefined, s))).mcpServers.pinpoint).toEqual(s);
  });
});

describe('claude code', () => {
  test('reads the user-scope entry and notices project entries that shadow it', () => {
    expect(claudeStatus(undefined, spec)).toEqual({ status: 'missing', shadowedIn: [] });
    const http = JSON.stringify({
      mcpServers: { pinpoint: { type: 'http', url: 'http://127.0.0.1:7317/mcp' } },
      projects: { '/w/app': { mcpServers: { pinpoint: { type: 'http', url: 'x' } } }, '/w/other': { mcpServers: {} } },
    });
    expect(claudeStatus(http, spec)).toEqual({ status: 'stale', shadowedIn: ['/w/app'] });
    const ok = JSON.stringify({ mcpServers: { pinpoint: { type: 'stdio', command: spec.command, args: ['mcp'], env: {} } } });
    expect(claudeStatus(ok, spec).status).toBe('current');
  });

  test('adds at user scope with the command after --, removing a stale entry first', () => {
    const add = ['mcp', 'add', '--scope', 'user', 'pinpoint', '--', spec.command, 'mcp'];
    expect(claudeCommands('missing', spec)).toEqual([add]);
    expect(claudeCommands('stale', spec)).toEqual([['mcp', 'remove', '--scope', 'user', 'pinpoint'], add]);
    expect(claudeCommands('current', spec)).toEqual([]);
  });
});

describe('quoting', () => {
  test('display commands quote only what needs it', () => {
    expect(displayCommand(['claude', '--', '/Users/Jane Doe/bin/pinpoint', 'mcp'], 'darwin')).toBe("claude -- '/Users/Jane Doe/bin/pinpoint' mcp");
    expect(displayCommand(["/it's/here"], 'linux')).toBe(`'/it'\\''s/here'`);
    expect(displayCommand(['claude', 'C:\\Users\\Jane Doe\\pinpoint.exe', 'mcp'], 'win32')).toBe('claude "C:\\Users\\Jane Doe\\pinpoint.exe" mcp');
    expect(displayCommand(['C:\\Users\\me\\pinpoint.exe'], 'win32')).toBe('C:\\Users\\me\\pinpoint.exe');
  });

  test('a Windows .cmd shim runs through cmd.exe with every argument quoted; anything else runs directly', () => {
    const args = ['mcp', 'add', 'pinpoint', '--', 'C:\\Users\\Jane Doe\\pinpoint.exe', 'mcp'];
    expect(invocation('/usr/bin/claude', args, 'linux')).toEqual({ file: '/usr/bin/claude', args, verbatim: false });
    expect(invocation('C:\\bin\\claude.exe', args, 'win32')).toEqual({ file: 'C:\\bin\\claude.exe', args, verbatim: false });
    expect(invocation('C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\claude.cmd', args, 'win32', 'C:\\Windows\\system32\\cmd.exe')).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: [
        '/d',
        '/s',
        '/c',
        '""C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\\claude.cmd" "mcp" "add" "pinpoint" "--" "C:\\Users\\Jane Doe\\pinpoint.exe" "mcp""',
      ],
      verbatim: true,
    });
  });
});

describe('setup', () => {
  const dirs: string[] = [];
  afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

  /** A temp home with Codex and Cursor folders, and a fake `claude` that records its user-scope entry the way the real one does. */
  async function machine(answer = true) {
    const home = await mkdtemp(join(tmpdir(), 'pinpoint-setup-'));
    dirs.push(home);
    await mkdir(join(home, '.codex'));
    await mkdir(join(home, '.cursor'));
    const runs: string[][] = [];
    const lines: string[] = [];
    const ctx: SetupContext = {
      platform: process.platform,
      env: {},
      home,
      which: (cmd) => (cmd === 'claude' ? '/fake/claude' : null),
      run({ args }) {
        runs.push(args);
        if (args[1] === 'add') {
          const [command, ...rest] = args.slice(args.indexOf('--') + 1);
          writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { pinpoint: { type: 'stdio', command, args: rest } } }));
        }
        return { code: 0, output: '' };
      },
      confirm: async () => answer,
      print: (line = '') => lines.push(line),
    };
    return { home, ctx, runs, lines };
  }

  const files = async (home: string) => ({
    codex: await readFile(join(home, '.codex', 'config.toml'), 'utf8').catch(() => undefined),
    cursor: await readFile(join(home, '.cursor', 'mcp.json'), 'utf8').catch(() => undefined),
  });

  test('registers every agent found, and a second run makes no change', async () => {
    const { home, ctx, runs, lines } = await machine();
    await setup(ctx, spec, { yes: false, dryRun: false });
    expect(runs).toEqual([['mcp', 'add', '--scope', 'user', 'pinpoint', '--', spec.command, 'mcp']]);
    const first = await files(home);
    expect(toml(first.codex!).mcp_servers.pinpoint).toEqual({ ...spec });
    expect(JSON.parse(first.cursor!).mcpServers.pinpoint).toEqual(spec);
    expect(lines).toContain('Changed 3 things.');

    lines.length = 0;
    await setup(ctx, spec, { yes: false, dryRun: false });
    expect(runs.length).toBe(1);
    expect(await files(home)).toEqual(first);
    expect(lines.filter((l) => l.endsWith('already set up')).length).toBe(3);
    expect(lines).toContain('Nothing changed.');
  });

  test('--dry-run only prints the plan', async () => {
    const { home, ctx, runs, lines } = await machine();
    await setup(ctx, spec, { yes: true, dryRun: true });
    expect(runs).toEqual([]);
    expect(await files(home)).toEqual({ codex: undefined, cursor: undefined });
    expect(lines).toContain('    + command = "/home/me/.local/bin/pinpoint"');
    expect(lines).toContain(`    run: claude mcp add --scope user pinpoint -- ${spec.command} mcp`);
  });

  test('answering no changes nothing; --yes skips the questions', async () => {
    const no = await machine(false);
    await setup(no.ctx, spec, { yes: false, dryRun: false });
    expect(no.runs).toEqual([]);
    expect(await files(no.home)).toEqual({ codex: undefined, cursor: undefined });

    const yes = await machine(false);
    await setup(yes.ctx, spec, { yes: true, dryRun: false });
    expect(yes.runs.length).toBe(1);
    expect((await files(yes.home)).codex).toBeString();
  });

  test('an optional step defaults to no: --yes skips it unless --service is given; a prompt can still accept it', async () => {
    const { ctx, lines } = await machine(true);
    let applied = 0;
    const step: Step = { title: 'Start pinpoint at login (optional)', state: 'off', preview: ['run: pinpoint service install'], optional: true, apply: async () => void applied++ };
    expect(await runSteps(ctx, [step], { yes: true, dryRun: false })).toBe(0);
    expect(lines).toContain('  Skipped (optional; add --service to accept it with --yes).');
    expect(await runSteps(ctx, [step], { yes: true, dryRun: false, service: true })).toBe(1);
    expect(await runSteps(ctx, [step], { yes: false, dryRun: false })).toBe(1);
    expect(await runSteps({ ...ctx, confirm: async () => false }, [step], { yes: false, dryRun: false })).toBe(0);
    expect(applied).toBe(2);
  });

  test('agents that are not installed are reported, not configured', async () => {
    const { home, ctx, lines } = await machine();
    await rm(join(home, '.cursor'), { recursive: true });
    await writeFile(join(home, 'unrelated'), '');
    await setup({ ...ctx, which: () => null }, spec, { yes: true, dryRun: false });
    expect(lines).toContain('Claude Code: not found (no `claude` on PATH)');
    expect(lines.some((l) => l.startsWith('Cursor: not found'))).toBe(true);
    expect((await files(home)).cursor).toBeUndefined();
  });

  test('the CLI runs it against the real machine shape, here a temp home with nothing installed', async () => {
    const { home } = await machine();
    const proc = Bun.spawnSync([process.execPath, join(import.meta.dir, '..', 'cli.ts'), 'setup', '--dry-run'], {
      env: { HOME: home, USERPROFILE: home, PATH: '' },
      stdin: 'ignore',
    });
    const out = proc.stdout.toString();
    expect(proc.exitCode).toBe(0);
    expect(out).toContain('Dry run: nothing was changed.');
    // Shown with the OS's own separators: ~\.codex\config.toml on Windows.
    expect(out).toContain(`Codex (${join('~', '.codex', 'config.toml')}): not registered yet (the file will be created)`);
    expect(await files(home)).toEqual({ codex: undefined, cursor: undefined });
  });
});
