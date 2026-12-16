import { describe, expect, it } from 'vitest';
import {
  collapseMapGraph,
  filterMapGraph,
  findMapPath,
  type MapEdge,
  type MapGraph,
  type MapNode,
} from './map.js';
import { mapBounds, toDrawio, toMermaid, toSvg, type LaidOutMap } from './map-export.js';

const node = (id: string, over: Partial<MapNode> = {}): MapNode => ({
  id,
  kind: 'device',
  label: id,
  sublabel: null,
  parentId: null,
  details: [],
  badges: [],
  color: null,
  deviceId: id,
  deviceType: 'server',
  status: 'active',
  vlanIds: [],
  roomId: null,
  floorId: null,
  tags: [],
  ...over,
});
const group = (id: string, over: Partial<MapNode> = {}) =>
  node(id, { kind: 'group', deviceId: null, deviceType: null, status: null, ...over });
const edge = (id: string, source: string, target: string, over: Partial<MapEdge> = {}): MapEdge => ({
  id,
  source,
  target,
  kind: 'access',
  label: null,
  state: 'installed',
  color: null,
  action: null,
  vlanIds: [],
  speedMbps: null,
  lengthMm: null,
  via: [],
  layout: true,
  ...over,
});

/** fw → sw (trunk) → { srv in VLAN a, cam in VLAN b }, plus a retired and a spare box. */
function sample(): MapGraph {
  return {
    siteId: 's',
    view: 'topdown',
    notes: [],
    nodes: [
      { ...node('internet'), kind: 'internet', deviceId: null, deviceType: null, status: null },
      node('fw', { deviceType: 'firewall' }),
      group('vlan:a', { vlanIds: ['a'] }),
      group('vlan:b', { vlanIds: ['b'] }),
      group('vlan:c', { vlanIds: ['c'] }),
      node('sw', { deviceType: 'switch', parentId: 'vlan:a', vlanIds: ['a'], roomId: 'closet' }),
      node('srv', { parentId: 'vlan:a', vlanIds: ['a'], roomId: 'closet', tags: ['lab'] }),
      node('cam', { deviceType: 'camera', parentId: 'vlan:b', vlanIds: ['b'], roomId: 'porch' }),
      node('old', { parentId: 'vlan:c', vlanIds: ['c'], status: 'retired' }),
      node('box', { parentId: 'vlan:c', vlanIds: ['c'], status: 'spare' }),
    ],
    edges: [
      edge('wan', 'internet', 'fw', { kind: 'wan' }),
      edge('t1', 'fw', 'sw', { kind: 'trunk', vlanIds: ['a', 'b'] }),
      edge('a1', 'sw', 'srv', { vlanIds: ['a'] }),
      edge('a2', 'sw', 'cam', { vlanIds: ['b'] }),
      edge('p1', 'vlan:a', 'vlan:b', { kind: 'policy', action: 'allow', layout: false }),
      edge('o1', 'sw', 'old', { vlanIds: ['c'] }),
    ],
  };
}

const ids = (g: MapGraph) => g.nodes.map((n) => n.id).sort();

describe('filterMapGraph', () => {
  it('hides retired and spare devices by default, and the containers they leave empty', () => {
    const g = filterMapGraph(sample(), {});
    expect(ids(g)).not.toContain('old');
    expect(ids(g)).not.toContain('box');
    expect(ids(g)).not.toContain('vlan:c');
    expect(g.edges.map((e) => e.id)).not.toContain('o1');
    expect(ids(filterMapGraph(sample(), { showInactive: true }))).toEqual(
      expect.arrayContaining(['old', 'box']),
    );
  });

  it('filters by VLAN, keeping parent containers and edges that carry the VLAN', () => {
    const g = filterMapGraph(sample(), { vlanIds: ['b'] });
    expect(ids(g)).toEqual(['cam', 'internet', 'vlan:b']);
    expect(g.edges.map((e) => e.id)).toEqual([]);
    // A VLAN container the filter names survives even when it has no devices.
    const c = filterMapGraph(sample(), { vlanIds: ['c'] });
    expect(ids(c)).toContain('vlan:c');
  });

  it('keeps an unused VLAN container unless a device filter is active', () => {
    const g = sample();
    g.nodes.push(group('vlan:guest', { vlanIds: ['guest'] }));
    expect(ids(filterMapGraph(g, {}))).toContain('vlan:guest');
    expect(ids(filterMapGraph(g, { deviceTypes: ['camera'] }))).not.toContain('vlan:guest');
    expect(ids(filterMapGraph(g, { vlanIds: ['a'] }))).not.toContain('vlan:guest');
  });

  it('filters by type, room and tag, and hides chosen edge kinds', () => {
    expect(ids(filterMapGraph(sample(), { deviceTypes: ['camera'] }))).toEqual(['cam', 'internet', 'vlan:b']);
    expect(ids(filterMapGraph(sample(), { roomIds: ['closet'] }))).toEqual([
      'internet',
      'srv',
      'sw',
      'vlan:a',
    ]);
    expect(ids(filterMapGraph(sample(), { tags: ['lab'] }))).toEqual(['internet', 'srv', 'vlan:a']);
    const g = filterMapGraph(sample(), { hideEdgeKinds: ['policy'] });
    expect(g.edges.some((e) => e.kind === 'policy')).toBe(false);
  });
});

describe('collapseMapGraph', () => {
  it('hides children, re-points edges at the container and merges parallel edges', () => {
    const g = collapseMapGraph(filterMapGraph(sample(), {}), ['vlan:a']);
    expect(ids(g)).not.toContain('sw');
    expect(ids(g)).not.toContain('srv');
    const a = g.nodes.find((n) => n.id === 'vlan:a')!;
    expect(a.badges).toContain('2 hidden');
    // fw→sw becomes fw→vlan:a; sw→srv is internal and disappears; sw→cam is re-pointed.
    const trunk = g.edges.find((e) => e.kind === 'trunk')!;
    expect([trunk.source, trunk.target]).toEqual(['fw', 'vlan:a']);
    expect(g.edges.some((e) => e.source === 'vlan:a' && e.target === 'cam')).toBe(true);
    expect(g.edges.some((e) => e.id === 'a1')).toBe(false);
  });

  it('merges edges that end up between the same two nodes', () => {
    const g = collapseMapGraph(filterMapGraph(sample(), {}), ['vlan:a', 'vlan:b']);
    const access = g.edges.filter((e) => e.kind === 'access');
    expect(access).toHaveLength(1);
    expect(access[0]).toMatchObject({ source: 'vlan:a', target: 'vlan:b' });
    const policy = g.edges.filter((e) => e.kind === 'policy');
    expect(policy).toHaveLength(1);
  });

  it('collapses to the outermost collapsed container when they nest', () => {
    const g: MapGraph = {
      ...sample(),
      nodes: [group('room'), group('rack', { parentId: 'room' }), node('x', { parentId: 'rack' }), node('y')],
      edges: [
        edge('e', 'x', 'y'),
        edge('f', 'x', 'y', { kind: 'cable' }),
        edge('g', 'x', 'y', { kind: 'cable' }),
      ],
    };
    const c = collapseMapGraph(g, ['room', 'rack']);
    expect(ids(c)).toEqual(['room', 'y']);
    expect(c.edges.find((e) => e.kind === 'cable')!.label).toBe('2 links');
    expect(c.nodes.find((n) => n.id === 'room')!.badges).toEqual(['1 hidden']);
  });

  it('is a no-op without collapsed containers', () => {
    const g = sample();
    expect(collapseMapGraph(g, [])).toBe(g);
  });
});

describe('findMapPath', () => {
  it('finds the shortest path over connection edges, ignoring policy arrows', () => {
    const g = sample();
    expect(findMapPath(g, 'srv', 'cam')).toEqual({ nodes: ['srv', 'sw', 'cam'], edges: ['a1', 'a2'] });
    expect(findMapPath(g, 'internet', 'srv')!.nodes).toEqual(['internet', 'fw', 'sw', 'srv']);
    // vlan:a → vlan:b only via the policy edge, which isn't a connection.
    expect(findMapPath(g, 'vlan:a', 'vlan:b')).toBeNull();
    expect(findMapPath(g, 'vlan:a', 'vlan:b', ['policy'])!.edges).toEqual(['p1']);
    expect(findMapPath(g, 'srv', 'srv')).toEqual({ nodes: ['srv'], edges: [] });
  });
});

describe('exporters', () => {
  const laidOut = (): LaidOutMap => {
    const g = filterMapGraph(sample(), {});
    const pos: Record<string, [number, number, number, number]> = {
      internet: [100, 0, 120, 50],
      fw: [100, 100, 120, 50],
      'vlan:a': [0, 200, 400, 200],
      sw: [20, 240, 120, 50],
      srv: [200, 240, 120, 50],
      'vlan:b': [450, 200, 200, 120],
      cam: [470, 240, 120, 50],
    };
    return {
      title: 'Test <map>',
      nodes: g.nodes.map((n) => {
        const [x, y, width, height] = pos[n.id]!;
        return { ...n, x, y, width, height };
      }),
      edges: g.edges,
    };
  };

  it('Mermaid: nested subgraphs, edge styles and escaped quotes', () => {
    const g = sample();
    g.nodes[1]!.label = 'fw "edge"';
    g.edges[1]!.label = 'native 10 · tagged 20';
    const out = toMermaid(filterMapGraph(g, {}));
    expect(out.startsWith('flowchart TB\n')).toBe(true);
    expect(out).toContain('fw #quot;edge#quot;');
    expect(out).not.toContain('"edge"');
    expect(out).toMatch(/subgraph n2\["vlan:a"\]\n {4}n4\["sw"\]\n {4}n5\["srv"\]\n {2}end/);
    expect(out).toContain('n0(("internet"))');
    expect(out).toContain('n1 ---|"native 10 · tagged 20"| n4');
    expect(out).toContain('n2 -.-> n3'); // policy: dashed and directed
  });

  it('draw.io: containers hold their children at relative coordinates, XML is escaped', () => {
    const m = laidOut();
    m.nodes.find((n) => n.id === 'srv')!.sublabel = 'a&b <c>';
    const out = toDrawio(m);
    expect(out).toContain('<mxfile');
    expect(out).toContain('a&amp;b &lt;c&gt;');
    const container = /<mxCell id="(v\d+)" value="vlan:a[^"]*" style="[^"]*container=1/.exec(out);
    expect(container).not.toBeNull();
    // srv is at (200,240) absolute, (200,40) inside vlan:a at (0,200).
    expect(out).toMatch(
      new RegExp(
        `value="srv[^"]*"[^>]*parent="${container![1]}"><mxGeometry x="200" y="40" width="120" height="50"`,
      ),
    );
    expect(out.match(/edge="1"/g)).toHaveLength(m.edges.length);
  });

  it('SVG: self-contained, sized to the content, escaped', () => {
    const m = laidOut();
    const out = toSvg(m, { theme: 'light' });
    const b = mapBounds(m.nodes);
    expect(out).toMatch(/^<\?xml|^<svg/);
    expect(out).toContain(`viewBox="${b.x} ${b.y} ${b.width} ${b.height}"`);
    expect(out).toContain('Test &lt;map&gt;');
    expect(out).not.toMatch(/https?:\/\/(?!www\.w3\.org)/); // nothing external besides the SVG namespace
    expect(out).toContain('<ellipse'); // the internet
    expect(out).toContain('stroke-dasharray'); // the policy arrow
  });

  it('draws an empty group (an unused VLAN) as a container with its details', () => {
    const m = laidOut();
    m.nodes.push({
      ...group('vlan:guest', { label: 'Guest', details: ['VLAN 60', '0 devices'] }),
      x: 700,
      y: 200,
      width: 260,
      height: 90,
    });
    expect(toSvg(m)).toContain('VLAN 60 · 0 devices');
    expect(toDrawio(m)).toMatch(/value="Guest&#xa;VLAN 60 · 0 devices" style="[^"]*container=1/);
  });
});
