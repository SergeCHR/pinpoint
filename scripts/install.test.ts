// install.sh against a fake release folder: a tiny shell script stands in for each binary.
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, '..', 'install.sh');
const ASSETS = ['pinpoint-linux-x64', 'pinpoint-linux-arm64', 'pinpoint-darwin-x64', 'pinpoint-darwin-arm64'];
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function temp() {
  const d = mkdtempSync(join(tmpdir(), 'pinpoint-install-'));
  dirs.push(d);
  return d;
}

/** A release folder whose "binary" records how it was called. */
function release(tamper = false) {
  const dir = temp();
  const body = '#!/bin/sh\necho "$*" >> "$HOME/calls"\n';
  for (const a of ASSETS) writeFileSync(join(dir, a), body);
  const hash = createHash('sha256').update(body).digest('hex');
  writeFileSync(join(dir, 'SHA256SUMS'), ASSETS.map((a) => `${tamper ? '0'.repeat(64) : hash}  ${a}\n`).join(''));
  return dir;
}

function install(base: string, extra: Record<string, string> = {}) {
  const home = temp();
  const proc = Bun.spawnSync(['sh', SCRIPT, '--yes'], {
    env: { HOME: home, PATH: process.env.PATH!, PINPOINT_BASE_URL: `file://${base}`, ...extra },
    stdin: 'ignore',
  });
  return { home, code: proc.exitCode, out: proc.stdout.toString() + proc.stderr.toString() };
}

describe.skipIf(process.platform === 'win32')('install.sh', () => {
  test('installs the verified binary into ~/.local/bin and runs setup with the given arguments', () => {
    const { home, code, out } = install(release());
    expect(code).toBe(0);
    const bin = join(home, '.local', 'bin', 'pinpoint');
    expect(existsSync(bin)).toBe(true);
    expect(out).toContain('is not on your PATH');
    expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('service status\nsetup --yes\n');
  });

  test('a checksum mismatch installs nothing', () => {
    const { home, code, out } = install(release(true));
    expect(code).toBe(1);
    expect(out).toContain('checksum mismatch');
    expect(existsSync(join(home, '.local', 'bin', 'pinpoint'))).toBe(false);
  });

  test('PINPOINT_INSTALL_DIR and PINPOINT_SKIP_SETUP', () => {
    const dir = join(temp(), 'my bin');
    const { home, code } = install(release(), { PINPOINT_INSTALL_DIR: dir, PINPOINT_SKIP_SETUP: '1' });
    expect(code).toBe(0);
    expect(existsSync(join(dir, 'pinpoint'))).toBe(true);
    expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('service status\n');
  });

  test('an unsupported architecture is a clear error', () => {
    const shim = temp();
    writeFileSync(join(shim, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Linux;; -m) echo riscv64;; esac\n');
    chmodSync(join(shim, 'uname'), 0o755);
    const { code, out } = install(release(), { PATH: `${shim}:${process.env.PATH}` });
    expect(code).toBe(1);
    expect(out).toContain('unsupported architecture: riscv64');
  });
});
