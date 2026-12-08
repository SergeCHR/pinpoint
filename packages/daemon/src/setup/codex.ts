import type { Edit, ServerSpec } from './spec';
import { sameSpec } from './spec';

const HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:pinpoint|"pinpoint"|'pinpoint')\s*\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;
/** Keys we own in pinpoint's table; anything else there (env, timeouts) is the user's and stays. */
const OWNED_KEY = /^\s*(?:command|args|url)\s*=/;

/** TOML basic strings use the same escapes as JSON for everything a path can contain. */
const tomlString = (s: string) => JSON.stringify(s);

export function codexBlock(spec: ServerSpec): string[] {
  return [`command = ${tomlString(spec.command)}`, `args = [${spec.args.map(tomlString).join(', ')}]`];
}

/** Brackets opened minus closed outside strings, to find where a multi-line array value ends. */
function depth(line: string): number {
  let d = 0;
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#') break;
    else if (c === '[') d++;
    else if (c === ']') d--;
  }
  return d;
}

function current(text: string): { entry?: Record<string, unknown>; error?: string } {
  try {
    const parsed = Bun.TOML.parse(text) as { mcp_servers?: Record<string, Record<string, unknown>> };
    return { entry: parsed.mcp_servers?.pinpoint };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/**
 * Adds or updates `[mcp_servers.pinpoint]` in a Codex config.toml (undefined: the file doesn't
 * exist yet), changing only that table's command/args/url lines.
 */
export function editCodex(text: string | undefined, spec: ServerSpec): Edit {
  const original = text ?? '';
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const { entry, error } = current(original);
  if (error) return { status: 'manual', reason: `config.toml doesn't parse (${error})` };
  if (entry && sameSpec(entry, spec)) return { status: 'current' };

  const lines = original.split(/\r?\n/);
  let next: string;
  if (!entry) {
    while (lines.length && lines.at(-1)!.trim() === '') lines.pop();
    if (lines.length) lines.push('');
    next = [...lines, '[mcp_servers.pinpoint]', ...codexBlock(spec), ''].join(eol);
  } else {
    const h = lines.findIndex((l) => HEADER.test(l));
    if (h < 0) return { status: 'manual', reason: 'pinpoint is defined there in a form this tool does not edit (inline table or dotted keys)' };
    const kept: string[] = [];
    let i = h + 1;
    for (; i < lines.length && !ANY_HEADER.test(lines[i]!); i++) {
      if (!OWNED_KEY.test(lines[i]!)) {
        kept.push(lines[i]!);
        continue;
      }
      // Skip the rest of a value that spans lines, like a multi-line args array.
      let d = depth(lines[i]!);
      while (d > 0 && i + 1 < lines.length) d += depth(lines[++i]!);
    }
    next = [...lines.slice(0, h + 1), ...codexBlock(spec), ...kept, ...lines.slice(i)].join(eol);
  }

  // Never write something that doesn't read back as exactly what we meant.
  const check = current(next);
  if (!check.entry || !sameSpec(check.entry, spec)) return { status: 'manual', reason: 'the edited file did not read back correctly' };
  return { status: entry ? 'stale' : 'missing', text: next };
}
