import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { EXTENSION_ZIP_URL, INSTALL_URL } from '@pinpoint/shared';
import { currentHost, type Host, pathFor } from '../paths';
import { claudeCommands, claudeStatus } from './claude';
import { editCodex } from './codex';
import { editCursor } from './cursor';
import { displayCommand, type Invocation, invocation } from './quote';
import type { Edit, ServerSpec } from './spec';

/** Everything setup touches outside itself, so tests can run it against a temp home and fake commands. */
export interface SetupContext extends Host {
  which(cmd: string): string | null;
  run(inv: Invocation): { code: number; output: string };
  confirm(question: string): Promise<boolean>;
  print(line?: string): void;
}

/** One thing setup can do. Agents are steps; so is anything offered after them. */
export interface Step {
  title: string;
  /** Shown after the title: "registered", "not found (…)" and so on. */
  state: string;
  /** Exactly what applying it changes, one line each. Empty when there is nothing to do. */
  preview: string[];
  notes?: string[];
  apply?: () => Promise<void>;
  /** Opt-in: `--yes` leaves it alone unless `--service` is also given. */
  optional?: boolean;
}

const readText = (path: string) => readFile(path, 'utf8').catch(() => undefined);

async function writeAtomic(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.pinpoint-tmp`, text);
  await rename(`${path}.pinpoint-tmp`, path);
}

/** The lines that differ between two versions of a file, for showing what an edit changes. */
export function lineDiff(before: string, after: string): string[] {
  const a = before ? before.split(/\r?\n/) : [];
  const b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) (endA--, endB--);
  return [...a.slice(start, endA).map((l) => `- ${l}`), ...b.slice(start, endB).map((l) => `+ ${l}`)].filter((l) => l.trim() !== '+' && l.trim() !== '-');
}

const STATE = { current: 'already set up', missing: 'not registered yet', stale: 'registered with an old command or URL' } as const;

function tilde(path: string, host: Host) {
  return path.startsWith(host.home) ? `~${path.slice(host.home.length)}` : path;
}

async function fileStep(title: string, path: string, edit: (text: string | undefined) => Edit, host: Host): Promise<Step> {
  const before = await readText(path);
  const result = edit(before);
  const label = `${title} (${tilde(path, host)})`;
  if (result.status === 'manual') {
    return { title: label, state: `left alone: ${result.reason}`, preview: [], notes: ['Add the entry by hand; `pinpoint mcp-config` prints it.'] };
  }
  if (result.status === 'current') return { title: label, state: STATE.current, preview: [] };
  return {
    title: label,
    state: before === undefined ? 'not registered yet (the file will be created)' : STATE[result.status],
    preview: lineDiff(before ?? '', result.text),
    apply: () => writeAtomic(path, result.text),
  };
}

export async function agentSteps(ctx: SetupContext, spec: ServerSpec): Promise<Step[]> {
  const p = pathFor(ctx.platform);
  const steps: Step[] = [];

  const claude = ctx.which('claude');
  if (!claude) steps.push({ title: 'Claude Code', state: 'not found (no `claude` on PATH)', preview: [] });
  else {
    const config = p.join(ctx.env.CLAUDE_CONFIG_DIR || ctx.home, '.claude.json');
    const { status, shadowedIn } = claudeStatus(await readText(config), spec);
    const commands = claudeCommands(status, spec);
    steps.push({
      title: 'Claude Code',
      state: STATE[status],
      preview: commands.map((c) => `run: ${displayCommand(['claude', ...c], ctx.platform)}`),
      notes: shadowedIn.map(
        (dir) => `${dir} has its own pinpoint entry, which wins there. To use this one, run \`claude mcp remove --scope local pinpoint\` in that folder.`,
      ),
      apply: async () => {
        for (const c of commands) {
          const { code, output } = ctx.run(invocation(claude, c, ctx.platform, ctx.env.ComSpec));
          if (code !== 0) throw new Error(`claude ${c.slice(0, 2).join(' ')} failed: ${output.trim()}`);
        }
      },
    });
  }

  const codexHome = ctx.env.CODEX_HOME || p.join(ctx.home, '.codex');
  if (existsSync(codexHome) || ctx.which('codex')) {
    steps.push(await fileStep('Codex', p.join(codexHome, 'config.toml'), (t) => editCodex(t, spec), ctx));
  } else steps.push({ title: 'Codex', state: `not found (no ${tilde(codexHome, ctx)} and no \`codex\` on PATH)`, preview: [] });

  const cursorHome = p.join(ctx.home, '.cursor');
  if (existsSync(cursorHome)) {
    steps.push(await fileStep('Cursor', p.join(cursorHome, 'mcp.json'), (t) => editCursor(t, spec), ctx));
  } else steps.push({ title: 'Cursor', state: `not found (no ${tilde(cursorHome, ctx)})`, preview: [] });

  return steps;
}

export interface SetupOptions {
  yes: boolean;
  dryRun: boolean;
  /** Accept the optional start-at-login step along with --yes. */
  service?: boolean;
}

/** Shows each step, asks before applying it (unless --yes), and never writes under --dry-run. Returns how many changed. */
export async function runSteps(ctx: SetupContext, steps: Step[], { yes, dryRun, service }: SetupOptions): Promise<number> {
  let changed = 0;
  for (const step of steps) {
    ctx.print();
    ctx.print(`${step.title}: ${step.state}`);
    for (const line of step.preview) ctx.print(`    ${line}`);
    for (const note of step.notes ?? []) ctx.print(`  Note: ${note}`);
    if (!step.apply || !step.preview.length || dryRun) continue;
    const accepted = yes && (!step.optional || service);
    if (yes && !accepted) {
      ctx.print('  Skipped (optional; add --service to accept it with --yes).');
      continue;
    }
    if (!accepted && !(await ctx.confirm('  Apply this change? [y/N] '))) {
      ctx.print('  Skipped.');
      continue;
    }
    try {
      await step.apply();
      changed++;
      ctx.print('  Done.');
    } catch (err) {
      ctx.print(`  Failed: ${(err as Error).message}`);
    }
  }
  return changed;
}

export async function setup(ctx: SetupContext, spec: ServerSpec, opts: SetupOptions, extra: Step[] = []) {
  ctx.print(`pinpoint setup: register pinpoint's MCP server with your coding agents${opts.dryRun ? ' (dry run: nothing is changed)' : ''}.`);
  ctx.print(`Agents will start it with: ${displayCommand([spec.command, ...spec.args], ctx.platform)}`);
  const steps = [...(await agentSteps(ctx, spec)), ...extra];
  const changed = await runSteps(ctx, steps, opts);
  ctx.print();
  ctx.print(opts.dryRun ? 'Dry run: nothing was changed.' : changed ? `Changed ${changed} thing${changed === 1 ? '' : 's'}.` : 'Nothing changed.');
  ctx.print(`
Next:
  1. Install the browser extension: download ${EXTENSION_ZIP_URL}, unzip it,
     open chrome://extensions, turn on Developer mode, choose Load unpacked and pick the folder.
     (A Chrome Web Store listing is planned.) More at ${INSTALL_URL}
  2. Restart your agent, snip something on a page, press Send, and ask the agent to
     "call pinpoint's get_latest_batch".`);
}

/** The real machine: PATH lookups, spawned commands, and prompts on the terminal even when stdin is piped. */
export async function systemContext(): Promise<SetupContext & { close(): void }> {
  const { createInterface } = await import('node:readline/promises');
  const { createReadStream } = await import('node:fs');
  let input: NodeJS.ReadableStream | undefined = process.stdin.isTTY ? process.stdin : undefined;
  if (!input && process.platform !== 'win32') {
    // `curl … | sh` leaves stdin as the script; the terminal is still there.
    try {
      const tty = createReadStream('/dev/tty');
      await new Promise((resolve, reject) => tty.once('open', resolve).once('error', reject));
      input = tty;
    } catch {
      // no controlling terminal
    }
  }
  const rl = input ? createInterface({ input, output: process.stdout }) : undefined;
  return {
    ...currentHost(),
    which: (cmd) => Bun.which(cmd),
    run({ file, args, verbatim }) {
      const r = spawnSync(file, args, { encoding: 'utf8', windowsVerbatimArguments: verbatim });
      return { code: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}` };
    },
    async confirm(question) {
      if (!rl) {
        console.log(`${question}(no terminal to ask on: skipped; rerun with --yes to accept)`);
        return false;
      }
      return /^y(es)?$/i.test((await rl.question(question)).trim());
    },
    print: (line = '') => console.log(line),
    close() {
      rl?.close();
      if (input !== process.stdin) (input as { destroy?: () => void } | undefined)?.destroy?.();
    },
  };
}
