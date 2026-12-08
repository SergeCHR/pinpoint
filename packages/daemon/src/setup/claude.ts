import type { ServerSpec } from './spec';
import { sameSpec } from './spec';

type Servers = Record<string, Record<string, unknown>> | undefined;

/**
 * Reads Claude Code's state from its config file (we only read it; changes go through its CLI).
 * `shadowedIn` lists projects with their own local-scope pinpoint entry, which beats the user one there.
 */
export function claudeStatus(text: string | undefined, spec: ServerSpec): { status: 'current' | 'missing' | 'stale'; shadowedIn: string[] } {
  let config: { mcpServers?: Servers; projects?: Record<string, { mcpServers?: Servers }> } = {};
  try {
    if (text) config = JSON.parse(text);
  } catch {
    // unreadable: treat as not registered; `claude mcp add` will say if it disagrees
  }
  const entry = config.mcpServers?.pinpoint;
  const shadowedIn = Object.entries(config.projects ?? {})
    .filter(([, p]) => p?.mcpServers?.pinpoint)
    .map(([path]) => path);
  return { status: !entry ? 'missing' : sameSpec(entry, spec) ? 'current' : 'stale', shadowedIn };
}

/** The `claude` invocations (arguments after `claude`) that bring the user-scope entry up to date. */
export function claudeCommands(status: 'current' | 'missing' | 'stale', spec: ServerSpec): string[][] {
  if (status === 'current') return [];
  const add = ['mcp', 'add', '--scope', 'user', 'pinpoint', '--', spec.command, ...spec.args];
  return status === 'stale' ? [['mcp', 'remove', '--scope', 'user', 'pinpoint'], add] : [add];
}
