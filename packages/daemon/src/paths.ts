import { homedir } from 'node:os';
import path from 'node:path';

/** What the folder choices depend on, injectable so every OS can be tested from any OS. */
export interface Host {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
}

export const currentHost = (): Host => ({ platform: process.platform, env: process.env, home: homedir() });

/** Path functions for the target OS, not the one running the code. */
export const pathFor = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix);

/** Where batches, screenshots and the daemon log live. `PINPOINT_DATA` overrides it everywhere. */
export function dataDir(host: Host = currentHost()): string {
  const { platform, env, home } = host;
  if (env.PINPOINT_DATA) return env.PINPOINT_DATA;
  const p = pathFor(platform);
  switch (platform) {
    case 'darwin':
      return p.join(home, 'Library', 'Application Support', 'pinpoint');
    case 'win32':
      return p.join(env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'), 'pinpoint');
    default:
      return p.join(env.XDG_DATA_HOME || p.join(home, '.local', 'share'), 'pinpoint');
  }
}
