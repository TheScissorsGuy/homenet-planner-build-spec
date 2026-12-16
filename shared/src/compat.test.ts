import { describe, expect, it } from 'vitest';
import {
  catalogCategories,
  describePorts,
  specSchemaFor,
  validateSpecs,
  zCatalogPack,
  type CatalogSpecs,
  type PortGroup,
} from './catalog.js';
import {
  DEFAULT_COMPAT_OPTIONS,
  analyze,
  checkBuild,
  compatRules,
  computeTotals,
  upsLoad,
  upsRuntimeMin,
  wallPower,
  type CompatContext,
  type CompatItem,
  type CompatRack,
} from './compat.js';
import { DEFAULT_SIZING, recommendSizing } from './sizing.js';

let seq = 0;
const item = (category: string, specs: CatalogSpecs, over: Partial<CompatItem> = {}): CompatItem => ({
  id: `i${++seq}`,
  source: 'build',
  name: over.name ?? `${category}-${seq}`,
  category,
  qty: 1,
  specs,
  ...over,
});
const ports = (
  count: number,
  speedMbps: number,
  media: PortGroup['media'] = 'rj45',
  poe: PortGroup['poe'] = 'none',
): PortGroup => ({
  count,
  speedMbps,
  media,
  poe,
});
const ctx = (items: CompatItem[], extra: Partial<CompatContext> = {}): CompatContext => ({
  items,
  racks: [],
  vlans: [],
  options: DEFAULT_COMPAT_OPTIONS,
  ...extra,
});
const rule = (c: CompatContext, id: string) => checkBuild(c).findings.filter((f) => f.ruleId === id);

const router = () =>
  item('router', { ports: [{ ...ports(1, 1000), role: 'wan' }, ports(3, 1000)] }, { name: 'router' });
const poeSwitch = (n = 8, poe: PortGroup['poe'] = 'at', budget = 120, speed = 1000) =>
  item(
    'switch',
    { ports: [ports(n, speed, 'rj45', poe), ports(2, 10000, 'sfp_plus')], poeBudgetW: budget, powerMaxW: 20 },
    { name: 'poe-switch' },
  );
const ap = (over: CatalogSpecs = {}, name = 'ap') =>
  item(
    'access_point',
    { wifiStandard: 'wifi6', ports: [ports(1, 1000)], poeIn: 'af', poeInW: 13, ...over },
    { name },
  );
const camera = (name = 'cam') => item('camera', { ports: [ports(1, 100)], poeIn: 'af', poeInW: 7 }, { name });

describe('catalog categories and specs', () => {
  it('registers every category the spec lists', () => {
    const ids = catalogCategories.list().map((c) => c.id);
    for (const id of [
      'modem',
      'router',
      'switch',
      'access_point',
      'server',
      'sbc',
      'mini_pc',
      'drive',
      'nic',
      'transceiver',
      'dac',
      'cable',
      'passive',
      'conduit',
      'rack',
      'rack_accessory',
      'ups',
      'pdu',
      'iot_hub',
      'smart_device',
      'camera',
      'tool',
    ])
      expect(ids).toContain(id);
  });

  it('validates typed specs and reports the field at fault', () => {
    const ok = validateSpecs('switch', {
      ports: [{ count: 24, speedMbps: 1000, media: 'rj45', poe: 'at' }],
      poeBudgetW: 250,
      layer: 'l2',
      uHeight: '',
    });
    expect(ok).toEqual({
      ok: true,
      specs: {
        ports: [{ count: 24, speedMbps: 1000, media: 'rj45', poe: 'at' }],
        poeBudgetW: 250,
        layer: 'l2',
      },
    });
    const bad = validateSpecs('switch', {
      poeBudgetW: -5,
      layer: 'l4',
      ports: [{ count: 0, speedMbps: 1000, media: 'rj45' }],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.some((e) => e.startsWith('poeBudgetW'))).toBe(true);
      expect(bad.errors.some((e) => e.startsWith('layer'))).toBe(true);
      expect(bad.errors.some((e) => e.startsWith('ports.0.count'))).toBe(true);
    }
    expect(validateSpecs('nope', {}).ok).toBe(false);
  });

  it('keeps unknown keys so packs from newer versions survive a round trip', () => {
    expect(specSchemaFor('drive').parse({ capacityGb: 4000, futureKey: 'x' })).toEqual({
      capacityGb: 4000,
      futureKey: 'x',
    });
  });

  it('describes port groups', () => {
    expect(describePorts([ports(24, 1000, 'rj45', 'at'), ports(4, 10000, 'sfp_plus')])).toBe(
      '24× 1G RJ45 (PoE+), 4× 10G SFP+',
    );
  });

  it('validates pack files', () => {
    const pack = {
      format: 'homenet-catalog-pack',
      formatVersion: 1,
      pack: { id: 'my.pack', name: 'Mine' },
      items: [{ key: 'sw', category: 'switch', name: 'A switch' }],
    };
    expect(zCatalogPack.parse(pack).items[0]).toMatchObject({ isGeneric: false, specs: {}, prices: [] });
    expect(zCatalogPack.safeParse({ ...pack, pack: { id: 'Bad Id', name: 'x' } }).success).toBe(false);
    expect(zCatalogPack.safeParse({ ...pack, format: 'other' }).success).toBe(false);
  });
});

describe('totals', () => {
  it('adds cost, power, heat, energy, PoE, ports, rack U, weight and cable', () => {
    const sw = poeSwitch();
    sw.priceCents = 20000;
    sw.specs = { ...sw.specs, powerIdleW: 10, powerMaxW: 20, uHeight: 1, weightG: 2500 };
    const nas = item(
      'server',
      { ports: [ports(1, 1000)], powerIdleW: 30, powerMaxW: 60, uHeight: 2, weightG: 8000 },
      { priceCents: 50000 },
    );
    const cable = item(
      'cable',
      { cableKind: 'patch', cableType: 'cat6', lengthMm: 2000 },
      { qty: 5, priceCents: null },
    );
    const t = computeTotals(analyze(ctx([router(), sw, nas, ap(), camera(), cable])));
    expect(t.costCents).toBe(70000);
    expect(t.unpricedLines).toBe(4); // router, AP, camera, cable
    // Wall power: switch 10 W + NAS 30 W + PoE load (20 W × 0.6 idle ÷ 0.9 PSU efficiency).
    expect(t.powerIdleW).toBeCloseTo(53.3, 1);
    // Max: the switch's 20 W rating already includes its PoE budget, so it adds only its idle
    // 10 W; NAS 60 W; PoE 20 W ÷ 0.9.
    expect(t.powerMaxW).toBeCloseTo(92.2, 1);
    expect(t.btuHrMax).toBe(315);
    expect(t.energyMonthlyCents).toBe(584);
    expect(t.poe).toEqual({ budgetW: 120, drawW: 20, devices: 2, ports: 8 });
    // Router↔switch link takes a port on each end, plus NAS, AP and camera.
    expect(t.ports.find((p) => p.family === 'rj45')).toMatchObject({ available: 11, used: 5 });
    expect(t.rackU).toBe(3);
    expect(t.weightG).toBe(10500);
    expect(t.cableMm).toBe(10000);
    expect(t.cableByType).toEqual({ cat6: 10000 });
  });

  it("doesn't count a PoE switch's budget twice", () => {
    const sw = item('switch', { poeBudgetW: 150, powerIdleW: 15, powerMaxW: 190 });
    // 190 − 150 ÷ 0.9 ≈ 23.3 W of its own, plus 30 W of PoE through the PSU.
    expect(wallPower([sw], 30).maxW).toBeCloseTo(56.7, 1);
    expect(wallPower([sw], 0).idleW).toBe(15);
  });

  it('a UPS in a rack carries only that rack, plus PoE through switches there', () => {
    const ups = item('ups', { capacityW: 600, va: 1000, batteryWh: 200, outletsBattery: 2 }, { rackId: 'r' });
    const sw = poeSwitch();
    sw.rackId = 'r';
    sw.specs = { ...sw.specs, powerIdleW: 10 };
    const tv = item('server', { powerIdleW: 100, powerMaxW: 600 }, { roomId: 'living' });
    const a = analyze(ctx([ups, sw, ap(), tv]));
    const load = upsLoad(a);
    expect(load.units.map((u) => u.id)).toEqual([ups.id, sw.id]);
    // Switch idle 10 W + AP 13 W × 0.6 ÷ 0.9.
    expect(load.idleW).toBeCloseTo(18.7, 1);
    expect(computeTotals(a).ups.loadMaxW).toBeLessThan(50);
    expect(rule(ctx([ups, sw, ap(), tv]), 'ups.capacity')).toEqual([]);
    // Unassigned, the same UPS has to carry the TV too.
    expect(rule(ctx([{ ...ups, rackId: null }, sw, ap(), tv]), 'ups.capacity')[0]?.message).toMatch(
      /rated for 600 W/,
    );
  });

  it('estimates UPS runtime from battery and load', () => {
    // 100 Wh × 0.85 DoD × 0.9 inverter × 60 ÷ 50 W
    expect(upsRuntimeMin(100, 50)).toBeCloseTo(91.8, 1);
  });
});

describe('port allocation', () => {
  it('never links a switch to its own ports', () => {
    // A lone switch with SFP cages and no router: nothing to uplink to, and no self-link.
    const a = analyze(ctx([poeSwitch(), poeSwitch()]));
    const link = a.demands.find((d) => d.itemId === a.ctx.items[1]!.id)!;
    expect(link.gotMbps).toBe(10000); // second switch uplinks over SFP+ to the first
    const total = [...a.supply.values()].reduce((s, x) => s + x.used, 0);
    expect(total).toBe(2);
  });
});

describe('rules', () => {
  it('poe.budget: no PoE source, over budget, and near budget', () => {
    expect(rule(ctx([router(), ap()]), 'poe.budget')[0]?.severity).toBe('error');
    expect(rule(ctx([poeSwitch(8, 'at', 20), ap(), ap()]), 'poe.budget')[0]?.message).toMatch(
      /budget is 20 W/,
    );
    expect(rule(ctx([poeSwitch(8, 'at', 30), ap(), ap()]), 'poe.budget')[0]?.severity).toBe('warning');
    expect(rule(ctx([poeSwitch(), ap(), ap()]), 'poe.budget')).toEqual([]);
  });

  it('poe.standard: weaker ports, passive PoE and too few PoE ports', () => {
    expect(
      rule(ctx([poeSwitch(8, 'at'), ap({ poeIn: 'bt3', poeInW: 40 })]), 'poe.standard')[0]?.message,
    ).toMatch(/best PoE port/);
    expect(rule(ctx([poeSwitch(8, 'bt4'), ap({ poeIn: 'passive24' })]), 'poe.standard')[0]?.message).toMatch(
      /passive/i,
    );
    expect(rule(ctx([poeSwitch(1, 'at'), camera('c1'), camera('c2')]), 'poe.standard')[0]?.message).toMatch(
      /no PoE port left/,
    );
    expect(rule(ctx([poeSwitch(8, 'bt4'), ap({ poeIn: 'at' })]), 'poe.standard')).toEqual([]);
  });

  it('ports.count: no switch at all, and running out of ports', () => {
    expect(rule(ctx([item('server', { ports: [ports(1, 1000)] })]), 'ports.count')[0]?.severity).toBe(
      'warning',
    );
    const many = Array.from({ length: 4 }, () => item('server', { ports: [ports(1, 1000)] }));
    const f = rule(ctx([router(), ...many]), 'ports.count');
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe('error');
    expect(f[0]!.itemIds).toHaveLength(1);
  });

  it('ports.bottleneck: a 10G NIC on 1G ports, but not when 10G is free', () => {
    const nas = () => item('server', { ports: [ports(1, 10000, 'sfp_plus')] }, { name: 'nas' });
    const oneGigSfp = item('switch', { ports: [ports(4, 1000, 'sfp')] });
    expect(rule(ctx([oneGigSfp, nas()]), 'ports.bottleneck')[0]?.message).toMatch(
      /nas has 10G ports but will land on 1G/,
    );
    expect(rule(ctx([poeSwitch(), nas()]), 'ports.bottleneck')).toEqual([]);
  });

  it('wifi.backhaul: multi-gig AP on 1G ports, and Wi-Fi 7 on a 1G uplink', () => {
    const fast = ap({ wifiStandard: 'wifi7', ports: [ports(1, 2500)] });
    expect(rule(ctx([poeSwitch(), fast]), 'wifi.backhaul')[0]?.severity).toBe('warning');
    const slow = ap({ wifiStandard: 'wifi7' });
    expect(rule(ctx([poeSwitch(), slow]), 'wifi.backhaul')[0]?.severity).toBe('info');
    expect(rule(ctx([poeSwitch(), ap()]), 'wifi.backhaul')).toEqual([]);
  });

  it('sfp.fit: no cages, too many ends, QSFP, too fast, and 1G in SFP+', () => {
    const sfp = (ff: CatalogSpecs['formFactor'], speedMbps: number, qty = 1) =>
      item('transceiver', { formFactor: ff, speedMbps, fiberMode: 'mm' }, { qty, name: `${ff}-mod` });
    expect(rule(ctx([router(), sfp('sfp_plus', 10000)]), 'sfp.fit')[0]?.message).toMatch(/no SFP cages/);
    expect(rule(ctx([poeSwitch(), sfp('sfp_plus', 10000, 3)]), 'sfp.fit')[0]?.message).toMatch(
      /3 module ends/,
    );
    expect(rule(ctx([poeSwitch(), sfp('qsfp', 40000)]), 'sfp.fit')[0]?.message).toMatch(/QSFP/);
    expect(rule(ctx([poeSwitch(), sfp('sfp28', 25000)]), 'sfp.fit')[0]?.severity).toBe('error');
    expect(rule(ctx([poeSwitch(), sfp('sfp', 1000)]), 'sfp.fit')[0]?.severity).toBe('info');
    expect(rule(ctx([poeSwitch(), sfp('sfp_plus', 10000, 2)]), 'sfp.fit')).toEqual([]);
  });

  it('fiber.match: mixed modes, wrong fiber, connector, odd count', () => {
    const mm = item(
      'transceiver',
      { formFactor: 'sfp_plus', speedMbps: 10000, fiberMode: 'mm', connector: 'lc' },
      { qty: 2, name: 'mm' },
    );
    const sm = item(
      'transceiver',
      { formFactor: 'sfp_plus', speedMbps: 10000, fiberMode: 'sm', connector: 'lc' },
      { name: 'sm' },
    );
    const os2 = item('cable', { cableType: 'fiber_os2', connector: 'sc' }, { name: 'os2' });
    const f = rule(ctx([poeSwitch(), mm, sm, os2]), 'fiber.match');
    expect(f.map((x) => x.severity).sort()).toEqual(['error', 'info', 'warning', 'warning']);
    expect(f.find((x) => x.severity === 'error')!.itemIds).toEqual([os2.id, mm.id]);
    const om4 = item('cable', { cableType: 'fiber_om4', connector: 'lc' });
    expect(rule(ctx([poeSwitch(), mm, om4]), 'fiber.match')).toEqual([]);
  });

  it('dac.length: passive DAC past its reach', () => {
    const dac = (lengthMm: number, dacKind: CatalogSpecs['dacKind'] = 'passive_dac') =>
      item('dac', { formFactor: 'sfp_plus', dacKind, lengthMm });
    expect(rule(ctx([poeSwitch(), dac(10000)]), 'dac.length')[0]?.severity).toBe('error');
    expect(rule(ctx([poeSwitch(), dac(10000, 'aoc')]), 'dac.length')).toEqual([]);
    expect(rule(ctx([poeSwitch(), dac(3000)]), 'dac.length')).toEqual([]);
  });

  it('copper.distance: 100 m limit, Cat5e at 10G, and Cat6 beyond 55 m at 10G', () => {
    const tenG = item('switch', { ports: [ports(8, 10000)] });
    const run = (cableType: CatalogSpecs['cableType'], m: number) =>
      item('cable', { cableKind: 'bulk', cableType }, { lengthMm: m * 1000, name: `${cableType}-${m}` });
    expect(rule(ctx([router(), run('cat6', 120)]), 'copper.distance')[0]?.message).toMatch(
      /over the 100 m limit/,
    );
    expect(rule(ctx([tenG, run('cat5e', 20)]), 'copper.distance')[0]?.severity).toBe('error');
    expect(rule(ctx([tenG, run('cat6', 70)]), 'copper.distance')[0]?.severity).toBe('warning');
    expect(rule(ctx([tenG, run('cat6', 40)]), 'copper.distance')).toEqual([]);
    expect(rule(ctx([tenG, run('cat6a', 90)]), 'copper.distance')).toEqual([]);
  });

  it('rack.fit: U, depth, width, load, rails, and no rack at all', () => {
    const rack: CompatRack = {
      id: 'r1',
      name: 'Closet rack',
      uHeight: 6,
      depthMm: 450,
      rackWidth: '10in',
      maxLoadG: 20000,
      usedU: 2,
    };
    const server = item(
      'server',
      { uHeight: 4, depthMm: 600, rackWidth: '19in', weightG: 25000 },
      { rackId: 'r1', name: 'big' },
    );
    const f = rule(ctx([server], { racks: [rack] }), 'rack.fit');
    const msgs = f.map((x) => x.message);
    expect(msgs).toHaveLength(4); // depth, width, load, rails (6U used of 6U fits)
    expect(msgs.some((m) => /600 mm deep/.test(m))).toBe(true);
    expect(msgs.some((m) => /19" wide/.test(m))).toBe(true);
    expect(msgs.some((m) => /holds 20 kg/.test(m))).toBe(true);
    expect(msgs.some((m) => /rails or a shelf/.test(m))).toBe(true);
    const tall = rule(ctx([{ ...server, specs: { uHeight: 5 } }], { racks: [rack] }), 'rack.fit');
    expect(tall[0]?.message).toMatch(/6U but 7U is planned in it \(2U already installed\)/);
    expect(rule(ctx([item('switch', { uHeight: 1 })]), 'rack.fit')[0]?.severity).toBe('info');
    const buildRack = item('rack', { uHeight: 12, rackWidth: '19in', depthMm: 600 });
    const small = item('switch', { uHeight: 1, rackWidth: '10in' });
    expect(rule(ctx([buildRack, small]), 'rack.fit')[0]?.message).toMatch(/needs 19" mounting ears/);
  });

  it('ups.capacity: watts, VA, runtime and outlets', () => {
    const ups = (capacityW: number, va: number, batteryWh: number, outletsBattery = 6) =>
      item('ups', { capacityW, va, batteryWh, outletsBattery }, { name: 'ups' });
    const load = (w: number) => item('server', { powerIdleW: w / 2, powerMaxW: w });
    expect(rule(ctx([ups(300, 500, 200), load(400)]), 'ups.capacity')[0]?.message).toMatch(/rated for 300 W/);
    expect(rule(ctx([ups(300, 1000, 500), load(270)]), 'ups.capacity').map((f) => f.message)).toEqual([
      expect.stringMatching(/90% of the UPS/),
    ]);
    expect(rule(ctx([ups(1000, 300, 500), load(300)]), 'ups.capacity')[0]?.message).toMatch(/power factor/);
    expect(rule(ctx([ups(1000, 1500, 20), load(400)]), 'ups.capacity')[0]?.message).toMatch(
      /short of the 10 min target/,
    );
    const plugs = Array.from({ length: 3 }, () => load(20));
    expect(rule(ctx([ups(1000, 1500, 500, 2), ...plugs]), 'ups.capacity')[0]?.message).toMatch(
      /3 devices need an outlet/,
    );
    const pdu = item('pdu', { outlets: 8 });
    expect(rule(ctx([ups(1000, 1500, 500, 2), pdu, ...plugs]), 'ups.capacity')).toEqual([]);
  });

  it('iot.coordinator: Zigbee, Z-Wave and Thread need a hub', () => {
    const dev = (protocol: string) => item('smart_device', { protocol }, { name: protocol });
    const f = rule(ctx([dev('zigbee'), dev('zwave'), dev('thread')]), 'iot.coordinator');
    expect(f).toHaveLength(3);
    expect(f[1]!.message).toMatch(/uses Z-Wave but there's no Z-Wave controller/);
    const hub = item('iot_hub', {
      protocols: ['zigbee', 'zwave', 'thread'],
      hubRoles: ['coordinator', 'controller', 'border_router'],
    });
    expect(rule(ctx([hub, dev('zigbee'), dev('zwave'), dev('thread')]), 'iot.coordinator')).toEqual([]);
    const zOnlyRouter = item('iot_hub', { protocols: ['zigbee'], hubRoles: ['router'] });
    expect(rule(ctx([zOnlyRouter, dev('zigbee')]), 'iot.coordinator')).toHaveLength(1);
    expect(rule(ctx([dev('matter')]), 'iot.coordinator')[0]?.severity).toBe('info');
  });

  it('iot.cloud-vlan: cloud-required devices on an isolated VLAN', () => {
    const vlans = [
      { id: 'v-iot', name: 'IoT', vid: 30, internet: false },
      { id: 'v-lan', name: 'LAN', vid: 10, internet: true },
    ];
    const cam = item('smart_device', { cloud: 'required' }, { vlanId: 'v-iot' });
    expect(rule(ctx([cam], { vlans }), 'iot.cloud-vlan')[0]?.message).toMatch(/VLAN 30 \(IoT\)/);
    expect(rule(ctx([{ ...cam, vlanId: 'v-lan' }], { vlans }), 'iot.cloud-vlan')).toEqual([]);
    expect(rule(ctx([{ ...cam, specs: { cloud: 'optional' } }], { vlans }), 'iot.cloud-vlan')).toEqual([]);
  });

  it('storage.bays: 3.5", 2.5" and M.2', () => {
    const nas = item('server', { bays35: 2, bays25: 0, m2Slots: 1 });
    const drive = (formFactor: string, qty: number) => item('drive', { formFactor }, { qty });
    expect(rule(ctx([nas, drive('3.5', 3)]), 'storage.bays')[0]?.message).toMatch(
      /3 3.5" drives but only 2 3.5" bays/,
    );
    expect(rule(ctx([nas, drive('3.5', 1), drive('2.5', 1)]), 'storage.bays')[0]?.severity).toBe('info');
    expect(rule(ctx([nas, drive('3.5', 2), drive('2.5', 1)]), 'storage.bays')[0]?.severity).toBe('error');
    expect(rule(ctx([nas, drive('m2_2280', 2)]), 'storage.bays')[0]?.message).toMatch(/M.2/);
    expect(rule(ctx([nas, drive('3.5', 2), drive('m2_2280', 1)]), 'storage.bays')).toEqual([]);
  });
});

describe('engine', () => {
  it('runs rules in registry order and sorts findings by severity', () => {
    const ids = compatRules.list().map((r) => r.id);
    expect(ids.slice(0, 3)).toEqual(['poe.budget', 'poe.standard', 'ports.count']);
    const f = checkBuild(ctx([item('switch', { uHeight: 1 }), ap({ poeIn: 'passive24' })])).findings;
    const sev = f.map((x) => x.severity);
    expect(sev).toEqual(
      [...sev].sort(
        (a, b) => ['error', 'warning', 'info'].indexOf(a) - ['error', 'warning', 'info'].indexOf(b),
      ),
    );
  });

  it('turns a crashing rule into an info finding', () => {
    const off = compatRules.register({
      id: 'test.crash',
      title: 'Crash',
      category: 'test',
      order: 9999,
      run: () => {
        throw new Error('boom');
      },
    });
    try {
      const f = checkBuild(ctx([])).findings;
      expect(f).toEqual([
        expect.objectContaining({
          ruleId: 'test.crash',
          severity: 'info',
          message: expect.stringMatching(/boom/),
        }),
      ]);
    } finally {
      off();
    }
  });
});

describe('sizing assistant', () => {
  it('sizes ports, PoE, APs and UPS with growth', () => {
    const r = recommendSizing({
      ...DEFAULT_SIZING,
      poeDevices: DEFAULT_SIZING.poeDevices.map((d) => (d.label === 'Cameras' ? { ...d, count: 2 } : d)),
    });
    // 120 m² of drywall → 2 APs; 2×13 + 2×7 = 40 W, ×1.25 = 50 W → 65 W budget.
    expect(r).toMatchObject({
      apCount: 2,
      poePorts: 5,
      poeBudgetW: 65,
      switchPorts: 16,
      upsW: 131,
      upsVa: 600,
      batteryWh: 35,
    });
    expect(r.reasoning).toHaveLength(4);
  });

  it('keeps more APs than coverage needs when entered', () => {
    const r = recommendSizing({
      ...DEFAULT_SIZING,
      areaPerFloorM2: 0,
      poeDevices: [{ label: 'Access points', count: 3, watts: 10 }],
      growthPct: 0,
    });
    expect(r).toMatchObject({ apCount: 0, poePorts: 3, poeBudgetW: 30 });
  });
});
