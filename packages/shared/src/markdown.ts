import { type Batch, type Edges, markedImagePath, type NodeSummary, type ReactInfo, type Rect, type Snip } from './schema';

export const PREAMBLE =
  'The user marked these UI elements in the browser and left a note on each. ' +
  'Screenshots are at the paths below; #N badges in the images match the sections.';

const px = (n: number) => `${Math.round(n)}`;
const size = (r: Rect) => `${px(r.width)}×${px(r.height)}`;
const at = (r: Rect) => `${size(r)} at (${px(r.x)}, ${px(r.y)})`;
const edges = (e: Edges) => (e.every((n) => n === e[0]) ? px(e[0]) : e.map(px).join(' '));

function summary(n: NodeSummary): string {
  const text = n.text ? ` "${n.text}"` : '';
  const layout = n.layout ? ` {${n.layout}}` : '';
  return `\`${n.descriptor}\`${text} ${at(n.rect)}${layout}`;
}

function source(react: ReactInfo | undefined): string | undefined {
  if (!react) return undefined;
  const chain = react.components.length ? ` (in ${react.components.map((c) => `<${c}>`).join(' ← ')})` : '';
  if (react.source) return `\`${react.source.file}:${react.source.line}:${react.source.column}\`${chain}`;
  if (react.frame) return `\`${react.frame.url}:${react.frame.line}:${react.frame.column}\` (unresolved)${chain}`;
  return react.components.length ? chain.trim() : undefined;
}

function heading(s: Snip): string {
  if (s.kind === 'region') return `## #${s.n} — region ${s.region ? size(s.region.rect) : ''}`.trimEnd();
  return `## #${s.n} — \`${s.element?.descriptor ?? 'element'}\``;
}

export interface RenderOptions {
  /** Skip the preamble, e.g. when rendering a single snip for MCP. */
  preamble?: boolean;
  /** Used when a snip has no stored PNG yet (single-snip clipboard fallback). */
  missingImage?: string;
}

export function renderSnip(s: Snip, opts: RenderOptions = {}): string {
  const out: string[] = [heading(s), ''];
  out.push(`**Note:** ${s.note.trim() || '(no note)'}`, '');
  // Only the daemon draws marks, so without a stored image there is no marked one to point at.
  const marks = s.screenshot.path ? (s.ink?.length ?? 0) : 0;
  if (marks) out.push(`_Screenshot marked up (${marks} mark${marks === 1 ? '' : 's'})._`, '');

  const p = s.page;
  out.push(`- Page: ${p.url} — viewport ${p.viewport.width}×${p.viewport.height} @${p.dpr}x, ${p.colorScheme}`);
  const stored = s.screenshot.path && (marks ? `${markedImagePath(s.screenshot.path)} (marks drawn by the user; original: ${s.screenshot.path})` : s.screenshot.path);
  const shot = stored || (opts.missingImage ?? '(not stored — daemon was not running)');
  out.push(`- Screenshot: ${shot}${s.screenshot.truncated ? ' (truncated: element extends past the viewport)' : ''}`);

  if (s.element) {
    const e = s.element;
    const src = source(e.react);
    if (src) out.push(`- Source: ${src}`);
    out.push(`- Selector: \`${e.selector}\``);
    if (e.ancestors.length) out.push(`- Ancestors: \`${[...e.ancestors].reverse().join(' > ')}\``);
    out.push(
      `- Box: ${at(e.rect)} · padding ${edges(e.box.padding)} · border ${edges(e.box.border)} · margin ${edges(e.box.margin)}`,
    );
    if (e.parent) out.push(`- Parent: ${summary(e.parent)}`);
    for (const sib of e.siblings.before) out.push(`- Sibling before: ${summary(sib)}`);
    for (const sib of e.siblings.after) out.push(`- Sibling after: ${summary(sib)}`);

    const styles = Object.entries(e.styles);
    if (styles.length) {
      out.push('', 'Computed styles (non-default):', '```css', ...styles.map(([k, val]) => `${k}: ${val};`), '```');
    }
    out.push('', `HTML${e.htmlTruncated ? ' (truncated)' : ''}:`, '```html', e.html, '```');
  }

  if (s.region) {
    const r = s.region;
    out.push(`- Region: ${at(r.rect)} (page coordinates)`);
    out.push('', `Elements in region${r.elementsTruncated ? ' (truncated)' : ''}:`);
    for (const m of r.elements) {
      const src = source(m.react);
      const text = m.text ? ` "${m.text}"` : '';
      out.push(`- \`${m.selector}\`${text} ${at(m.rect)}${src ? ` — ${src}` : ''}`);
    }
  }
  return out.join('\n');
}

export function renderBatch(batch: Batch, opts: RenderOptions = {}): string {
  const out: string[] = [];
  if (opts.preamble !== false) out.push(PREAMBLE, '');
  if (batch.message.trim()) out.push(...batch.message.trim().split('\n').map((l) => `> ${l}`), '');
  for (const s of [...batch.snips].sort((a, b) => a.n - b.n)) out.push(renderSnip(s, opts), '');
  return out.join('\n').trimEnd() + '\n';
}
