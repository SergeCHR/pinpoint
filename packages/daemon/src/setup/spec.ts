import { DEFAULT_PORT } from '@pinpoint/shared';
import { selfCommand } from '../launch';

/** How an agent should launch pinpoint's stdio MCP server. */
export interface ServerSpec {
  command: string;
  args: string[];
}

/**
 * The result of planning one config change: `current` needs nothing; `missing` and `stale` carry the
 * new file text; `manual` means we won't touch the file and say why.
 */
export type Edit =
  | { status: 'current' }
  | { status: 'missing' | 'stale'; text: string }
  | { status: 'manual'; reason: string };

export function serverSpec(port: number, self = selfCommand()): ServerSpec {
  const [command, ...rest] = self;
  return { command: command!, args: [...rest, 'mcp', ...(port === DEFAULT_PORT ? [] : ['--port', String(port)])] };
}

/** An entry that runs exactly this command, and isn't still pointing at an HTTP URL. */
export function sameSpec(entry: Record<string, unknown>, spec: ServerSpec): boolean {
  const args = entry.args;
  return (
    entry.url === undefined &&
    entry.command === spec.command &&
    Array.isArray(args) &&
    args.length === spec.args.length &&
    args.every((a, i) => a === spec.args[i])
  );
}
