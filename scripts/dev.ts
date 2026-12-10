// Runs the whole stack from source: the daemon (restarted on change), the extension in WXT dev mode
// (rebuilt and reloaded on change) and the playground. It uses its own port and data folder, so an
// installed pinpoint and its daemon keep working alongside it.
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const port = process.env.PINPOINT_DEV_PORT ?? '7318';
const data = join(root, '.dev-data');

const procs = [
  { name: 'daemon', color: 35, cmd: ['bun', '--watch', 'packages/daemon/src/cli.ts', 'daemon', '--port', port, '--data', data] },
  { name: 'ext', color: 36, cmd: ['bun', 'run', '--cwd', 'packages/extension', 'dev'], env: { WXT_PINPOINT_PORT: port } },
  { name: 'play', color: 33, cmd: ['bun', 'run', '--cwd', 'playground', 'dev'] },
];

const width = Math.max(...procs.map((p) => p.name.length));

async function pipe(stream: ReadableStream<Uint8Array>, prefix: string) {
  let rest = '';
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    for (const line of lines) process.stdout.write(`${prefix}${line}\n`);
  }
  if (rest) process.stdout.write(`${prefix}${rest}\n`);
}

const children = procs.map(({ name, color, cmd, env }) => {
  const child = Bun.spawn(cmd, {
    cwd: root,
    env: { ...process.env, FORCE_COLOR: '1', ...env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const prefix = `\x1b[${color}m${name.padEnd(width)} │\x1b[0m `;
  void pipe(child.stdout, prefix);
  void pipe(child.stderr, prefix);
  return { name, child };
});

console.log(`\nDev daemon on http://127.0.0.1:${port} (MCP: /mcp), data in ${data}`);
console.log('Load packages/extension/.output/chrome-mv3-dev unpacked; playground on http://localhost:5173\n');

let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const { child } of children) child.kill();
  void Promise.all(children.map(({ child }) => child.exited)).then(() => process.exit(code));
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
// If one part dies, stop the rest rather than leave a half-running stack.
for (const { name, child } of children) {
  void child.exited.then((code) => {
    if (stopping) return;
    console.error(`\n${name} exited with code ${code}; stopping.`);
    stop(code || 1);
  });
}
