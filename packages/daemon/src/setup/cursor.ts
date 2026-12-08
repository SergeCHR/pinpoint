import type { Edit, ServerSpec } from './spec';
import { sameSpec } from './spec';

/** Adds or updates `mcpServers.pinpoint` in Cursor's mcp.json, keeping every other key and the file's indent. */
export function editCursor(text: string | undefined, spec: ServerSpec): Edit {
  let root: Record<string, unknown> = {};
  if (text?.trim()) {
    try {
      root = JSON.parse(text);
    } catch (err) {
      return { status: 'manual', reason: `mcp.json isn't plain JSON (${(err as Error).message})` };
    }
    if (!root || typeof root !== 'object' || Array.isArray(root)) return { status: 'manual', reason: 'mcp.json is not a JSON object' };
  }
  const servers = (root.mcpServers ?? {}) as Record<string, Record<string, unknown>>;
  if (typeof servers !== 'object' || Array.isArray(servers)) return { status: 'manual', reason: '`mcpServers` is not an object' };
  const entry = servers.pinpoint;
  if (entry && sameSpec(entry, spec)) return { status: 'current' };

  // Switching from the HTTP form: drop its url/type, keep anything else the user set (env…).
  const { url: _url, type: _type, ...rest } = entry ?? {};
  root.mcpServers = { ...servers, pinpoint: { ...rest, command: spec.command, args: spec.args } };
  const indent = text?.match(/^([ \t]+)"/m)?.[1] ?? '  ';
  const eol = text?.includes('\r\n') ? '\r\n' : '\n';
  const out = JSON.stringify(root, null, indent).replace(/\n/g, eol) + eol;
  return { status: entry ? 'stale' : 'missing', text: out };
}
