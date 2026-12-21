/**
 * Map exporters. Mermaid needs only the graph; draw.io and SVG take the laid-out map (absolute
 * positions from the browser's ELK layout plus any dragged positions), so an export looks like
 * what's on screen. The SVG is self-contained (no external fonts or images), which also makes it
 * the source for PNG export and large-format printing.
 */
import type { MapEdge, MapGraph, MapNode } from './map.js';

export interface LaidOutNode extends MapNode {
  /** Absolute position of the top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaidOutMap {
  title: string;
  nodes: LaidOutNode[];
  edges: MapEdge[];
}

export interface ExportOptions {
  /** Text for an edge label (lets the UI format lengths in the user's units). */
  edgeLabel?: (e: MapEdge) => string | null;
  theme?: 'light' | 'dark';
}

const defaultLabel = (e: MapEdge) => e.label;

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const isDashed = (e: MapEdge) =>
  e.state !== 'installed' || e.kind === 'policy' || e.kind === 'mesh' || e.kind === 'radio';
const isDirected = (e: MapEdge) => e.kind === 'policy' || e.kind === 'route';

/** Depth in the container tree, so parents are drawn before (under) their children. */
function depthOf(nodes: MapNode[]): Map<string, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depth = new Map<string, number>();
  const get = (id: string, guard = 0): number => {
    if (depth.has(id)) return depth.get(id)!;
    const p = byId.get(id)?.parentId;
    const d = p && byId.has(p) && guard < 32 ? get(p, guard + 1) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  for (const n of nodes) get(n.id);
  return depth;
}

const hasChildren = (nodes: MapNode[], id: string) => nodes.some((n) => n.parentId === id);
/** Drawn as a container: holds nodes, or is a group that is empty or collapsed (an unused VLAN). */
const isBox = (nodes: MapNode[], n: MapNode) => n.kind === 'group' || hasChildren(nodes, n.id);

// ------------------------------------------------------------------------------------ Mermaid

/** A Mermaid flowchart with one subgraph per container. Paste into any Mermaid renderer. */
export function toMermaid(g: Pick<MapGraph, 'nodes' | 'edges'>, opts: ExportOptions = {}): string {
  const label = opts.edgeLabel ?? defaultLabel;
  const ids = new Map(g.nodes.map((n, i) => [n.id, `n${i}`]));
  const text = (s: string) => s.replace(/"/g, '#quot;').replace(/[\r\n]+/g, ' ');
  const lines = ['flowchart TB'];
  const emit = (parent: string | null, indent: string) => {
    for (const n of g.nodes.filter((x) => (x.parentId ?? null) === parent)) {
      const id = ids.get(n.id)!;
      const body = [n.label, n.sublabel]
        .filter(Boolean)
        .map((s) => text(s!))
        .join('<br/>');
      if (hasChildren(g.nodes, n.id)) {
        const head = [n.label, ...n.details].map(text).join(' · ');
        lines.push(`${indent}subgraph ${id}["${head}"]`);
        emit(n.id, indent + '  ');
        lines.push(`${indent}end`);
      } else if (n.kind === 'internet') lines.push(`${indent}${id}(("${body}"))`);
      else if (n.kind === 'vlan' || n.kind === 'group') lines.push(`${indent}${id}[["${body}"]]`);
      else lines.push(`${indent}${id}["${body}"]`);
    }
  };
  // Nodes whose parent isn't in the graph are emitted at the top level.
  const known = new Set(g.nodes.map((n) => n.id));
  const orphans = g.nodes.filter((n) => n.parentId && !known.has(n.parentId));
  emit(null, '  ');
  for (const n of orphans) lines.push(`  ${ids.get(n.id)}["${text(n.label)}"]`);
  for (const e of g.edges) {
    const a = ids.get(e.source);
    const b = ids.get(e.target);
    if (!a || !b) continue;
    const arrow = isDirected(e) ? (isDashed(e) ? '-.->' : '-->') : isDashed(e) ? '-.-' : '---';
    const l = label(e);
    lines.push(`  ${a} ${arrow}${l ? `|"${text(l)}"|` : ''} ${b}`);
  }
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------------------------ draw.io

/** A draw.io (diagrams.net) file. Containers become container shapes; children move with them. */
export function toDrawio(m: LaidOutMap, opts: ExportOptions = {}): string {
  const label = opts.edgeLabel ?? defaultLabel;
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const depth = depthOf(m.nodes);
  const ordered = [...m.nodes].sort((a, b) => depth.get(a.id)! - depth.get(b.id)!);
  const cellId = new Map(ordered.map((n, i) => [n.id, `v${i + 2}`]));
  const val = (lines: Array<string | null | undefined>) =>
    xml(lines.filter(Boolean).join('\n')).replace(/\n/g, '&#xa;');
  const cells: string[] = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
  for (const n of ordered) {
    const parent = n.parentId && byId.has(n.parentId) ? byId.get(n.parentId)! : null;
    const x = n.x - (parent?.x ?? 0);
    const y = n.y - (parent?.y ?? 0);
    const container = isBox(m.nodes, n);
    const color = n.color ?? '#64748b';
    const style = container
      ? `rounded=1;whiteSpace=wrap;html=0;container=1;collapsible=0;verticalAlign=top;align=left;spacingLeft=8;spacingTop=4;fillColor=${color};opacity=15;strokeColor=${color};fontStyle=1;`
      : n.kind === 'internet'
        ? 'ellipse;shape=cloud;whiteSpace=wrap;html=0;fillColor=#e0f2fe;strokeColor=#0284c7;'
        : `rounded=1;whiteSpace=wrap;html=0;fillColor=#ffffff;strokeColor=${color};`;
    const value = container ? val([n.label, n.details.join(' · ')]) : val([n.label, n.sublabel]);
    cells.push(
      `<mxCell id="${cellId.get(n.id)}" value="${value}" style="${style}" vertex="1" parent="${parent ? cellId.get(parent.id) : '1'}">` +
        `<mxGeometry x="${Math.round(x)}" y="${Math.round(y)}" width="${Math.round(n.width)}" height="${Math.round(n.height)}" as="geometry"/></mxCell>`,
    );
  }
  m.edges.forEach((e, i) => {
    const s = cellId.get(e.source);
    const t = cellId.get(e.target);
    if (!s || !t) return;
    const style = [
      'edgeStyle=none',
      'html=0',
      `endArrow=${isDirected(e) ? 'block' : 'none'}`,
      isDashed(e) ? 'dashed=1' : '',
      `strokeColor=${e.color ?? '#64748b'}`,
      e.kind === 'trunk' ? 'strokeWidth=2' : '',
    ]
      .filter(Boolean)
      .join(';');
    cells.push(
      `<mxCell id="e${i}" value="${val([label(e)])}" style="${style};" edge="1" parent="1" source="${s}" target="${t}"><mxGeometry relative="1" as="geometry"/></mxCell>`,
    );
  });
  return (
    `<mxfile host="HomeNet Planner"><diagram name="${xml(m.title)}"><mxGraphModel grid="1" gridSize="10" page="0"><root>\n` +
    cells.join('\n') +
    `\n</root></mxGraphModel></diagram></mxfile>\n`
  );
}

// ---------------------------------------------------------------------------------------- SVG

/** Where the line from a rectangle's center towards (tx, ty) leaves the rectangle. */
function clip(n: LaidOutNode, tx: number, ty: number): [number, number] {
  const cx = n.x + n.width / 2;
  const cy = n.y + n.height / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) return [cx, cy];
  const t = Math.min(dx ? n.width / 2 / Math.abs(dx) : Infinity, dy ? n.height / 2 / Math.abs(dy) : Infinity);
  return [cx + dx * Math.min(t, 1), cy + dy * Math.min(t, 1)];
}

/** Bounding box of every node, with a margin. */
export function mapBounds(nodes: LaidOutNode[], margin = 24) {
  if (!nodes.length) return { x: 0, y: 0, width: 2 * margin, height: 2 * margin };
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + n.width));
  const maxY = Math.max(...nodes.map((n) => n.y + n.height));
  return {
    x: minX - margin,
    y: minY - margin,
    width: maxX - minX + 2 * margin,
    height: maxY - minY + 2 * margin,
  };
}

/** A standalone SVG of the laid-out map. */
export function toSvg(m: LaidOutMap, opts: ExportOptions = {}): string {
  const label = opts.edgeLabel ?? defaultLabel;
  const dark = opts.theme === 'dark';
  const C = dark
    ? { bg: '#0b0f17', panel: '#111827', fg: '#e5e9f0', muted: '#8b95a7', line: '#64748b' }
    : { bg: '#ffffff', panel: '#ffffff', fg: '#111827', muted: '#5b6577', line: '#94a3b8' };
  const b = mapBounds(m.nodes);
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const depth = depthOf(m.nodes);
  const ordered = [...m.nodes].sort((a, b2) => depth.get(a.id)! - depth.get(b2.id)!);
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(b.width)}" height="${Math.ceil(b.height)}" viewBox="${b.x} ${b.y} ${b.width} ${b.height}" font-family="Inter, system-ui, -apple-system, Segoe UI, sans-serif">`,
    `<title>${xml(m.title)}</title>`,
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${C.line}"/></marker></defs>`,
    `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" fill="${C.bg}"/>`,
  );
  // Containers first, then edges, then leaf nodes on top.
  const containers = ordered.filter((n) => isBox(m.nodes, n));
  const leaves = ordered.filter((n) => !isBox(m.nodes, n));
  for (const n of containers) {
    const color = n.color ?? C.line;
    out.push(
      `<g><rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="10" fill="${color}" fill-opacity="0.08" stroke="${color}" stroke-opacity="0.7"/>`,
      `<text x="${n.x + 12}" y="${n.y + 20}" font-size="13" font-weight="600" fill="${C.fg}">${xml(n.label)}</text>`,
      n.details.length
        ? `<text x="${n.x + 12}" y="${n.y + 37}" font-size="11" fill="${C.muted}">${xml(n.details.join(' · '))}</text>`
        : '',
      `</g>`,
    );
  }
  for (const e of m.edges) {
    const a = byId.get(e.source);
    const z = byId.get(e.target);
    if (!a || !z) continue;
    const [x1, y1] = clip(a, z.x + z.width / 2, z.y + z.height / 2);
    const [x2, y2] = clip(z, a.x + a.width / 2, a.y + a.height / 2);
    const color = e.color ?? C.line;
    out.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${e.kind === 'trunk' ? 2.5 : 1.5}"${isDashed(e) ? ' stroke-dasharray="6 4"' : ''}${isDirected(e) ? ' marker-end="url(#arrow)"' : ''}/>`,
    );
    const l = label(e);
    if (l) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const w = l.length * 5.6 + 8;
      out.push(
        `<rect x="${(mx - w / 2).toFixed(1)}" y="${(my - 8).toFixed(1)}" width="${w.toFixed(1)}" height="16" rx="3" fill="${C.bg}" fill-opacity="0.9"/>`,
        `<text x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" font-size="10" text-anchor="middle" fill="${C.muted}">${xml(l)}</text>`,
      );
    }
  }
  for (const n of leaves) {
    const color = n.color ?? C.line;
    if (n.kind === 'internet') {
      out.push(
        `<ellipse cx="${n.x + n.width / 2}" cy="${n.y + n.height / 2}" rx="${n.width / 2}" ry="${n.height / 2}" fill="${C.panel}" stroke="#38bdf8" stroke-width="1.5"/>`,
        `<text x="${n.x + n.width / 2}" y="${n.y + n.height / 2 + 4}" font-size="13" font-weight="600" text-anchor="middle" fill="${C.fg}">${xml(n.label)}</text>`,
      );
      continue;
    }
    out.push(
      `<g><rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="6" fill="${C.panel}" stroke="${color}" stroke-width="1.5"${n.status === 'planned' ? ' stroke-dasharray="5 3"' : ''}/>`,
      `<rect x="${n.x}" y="${n.y}" width="4" height="${n.height}" rx="2" fill="${color}"/>`,
      `<text x="${n.x + 12}" y="${n.y + (n.sublabel ? 20 : n.height / 2 + 4)}" font-size="12" font-weight="600" fill="${C.fg}">${xml(n.label)}</text>`,
      n.sublabel
        ? `<text x="${n.x + 12}" y="${n.y + 36}" font-size="10" fill="${C.muted}">${xml(n.sublabel)}</text>`
        : '',
      `</g>`,
    );
  }
  out.push('</svg>');
  return out.filter(Boolean).join('\n') + '\n';
}
