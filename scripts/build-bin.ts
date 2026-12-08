// Cross-compiles the pinpoint CLI (daemon, MCP relay, setup) into standalone binaries, plus SHA256SUMS.
// Usage: bun scripts/build-bin.ts [os-arch …]   e.g. `bun scripts/build-bin.ts linux-x64`
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'windows-x64'] as const;
export const binaryName = (target: string) => `pinpoint-${target}${target.startsWith('windows') ? '.exe' : ''}`;

const ROOT = join(import.meta.dir, '..');
const OUT = join(ROOT, 'dist', 'bin');
const ENTRY = join(ROOT, 'packages', 'daemon', 'src', 'cli.ts');

/** `sha256sum` format, so `sha256sum -c` and the install scripts can check it. */
export function writeSums(dir: string) {
  const lines = readdirSync(dir)
    .filter((f) => f.startsWith('pinpoint-'))
    .sort()
    .map((f) => `${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}  ${f}`);
  writeFileSync(join(dir, 'SHA256SUMS'), lines.join('\n') + '\n');
}

if (import.meta.main) {
  const wanted = process.argv.slice(2);
  const targets = wanted.length ? TARGETS.filter((t) => wanted.includes(t)) : TARGETS;
  if (!targets.length) throw new Error(`unknown target; pick from ${TARGETS.join(', ')}`);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const target of targets) {
    const outfile = join(OUT, binaryName(target));
    const proc = Bun.spawnSync(['bun', 'build', '--compile', '--minify', `--target=bun-${target}`, ENTRY, '--outfile', outfile], {
      stdout: 'inherit',
      stderr: 'inherit',
    });
    if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1);
  }
  writeSums(OUT);
  console.log(`\n${targets.length} binaries and SHA256SUMS in ${OUT}`);
}
