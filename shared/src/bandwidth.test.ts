import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DEMAND,
  busyLoad,
  nearestAp,
  planBandwidth,
  type BandwidthInput,
  type BwDevice,
  type BwLink,
} from './bandwidth.js';

const dev = (id: string, type: string, over: Partial<BwDevice> = {}): BwDevice => ({
  id,
  name: id,
  type,
  floorId: 'f1',
  pos: null,
  radioOnly: false,
  ...over,
});
const link = (id: string, a: string, b: string, speed: number | null = 1000, bSpeed = speed): BwLink => ({
  id,
  a: { deviceId: a, port: `${id}-a`, speedMbps: speed },
  b: { deviceId: b, port: `${id}-b`, speedMbps: bSpeed },
});

/** router — switch — (tv, desktop, ap, nas, cam); a phone on Wi-Fi. */
const base = (over: Partial<BandwidthInput> = {}): BandwidthInput => ({
  devices: [
    dev('rt', 'router'),
    dev('sw', 'switch'),
    dev('tv', 'tv'),
    dev('pc', 'desktop'),
    dev('ap', 'access_point', { pos: [0, 0] }),
    dev('nas', 'nas'),
    dev('cam', 'camera'),
    dev('phone', 'phone', { pos: [100, 100] }),
  ],
  links: [
    link('up', 'rt', 'sw', 2500, 1000),
    link('l-tv', 'sw', 'tv', 1000, 100),
    link('l-pc', 'sw', 'pc'),
    link('l-ap', 'sw', 'ap'),
    link('l-nas', 'sw', 'nas'),
    link('l-cam', 'sw', 'cam', 100),
  ],
  routerId: 'rt',
  isp: { name: 'ISP', downMbps: 300, upMbps: 20 },
  profiles: DEFAULT_DEMAND,
  streams: [{ fromId: 'cam', toId: 'nas', mbps: 8 }],
  ...over,
});

describe('busyLoad', () => {
  it('is the expected sum, but never less than the biggest single device', () => {
    expect(busyLoad([])).toBe(0);
    // One TV at 25 Mbps, busy 60% of the time: still 25 when it's on.
    expect(busyLoad([{ peak: 25, activePct: 60 }])).toBe(25);
    // Ten phones at 10 Mbps, 40% busy: 40 expected, more than the single biggest.
    expect(busyLoad(Array.from({ length: 10 }, () => ({ peak: 10, activePct: 40 })))).toBe(40);
  });

  it('never exceeds everything at full peak', () => {
    expect(
      busyLoad([
        { peak: 5, activePct: 100 },
        { peak: 5, activePct: 100 },
      ]),
    ).toBe(10);
  });
});

describe('nearestAp', () => {
  it('picks the closest AP on the same floor, else the first one', () => {
    const a = dev('a', 'access_point', { pos: [0, 0] });
    const b = dev('b', 'access_point', { pos: [10_000, 0] });
    const up = dev('c', 'access_point', { floorId: 'f2', pos: [9000, 0] });
    expect(nearestAp(dev('x', 'phone', { pos: [9000, 0] }), [a, b, up])?.id).toBe('b');
    expect(nearestAp(dev('x', 'phone', { floorId: 'f2', pos: [0, 0] }), [a, b, up])?.id).toBe('c');
    expect(nearestAp(dev('x', 'phone', { floorId: null }), [a, b])?.id).toBe('a');
    expect(nearestAp(dev('x', 'phone'), [])).toBeNull();
  });
});

describe('planBandwidth', () => {
  it('builds the tree from the router and loads each link with what crosses it', () => {
    const p = planBandwidth(base());
    const uplink = p.links.find((l) => l.id === 'up')!;
    expect(uplink.parent.deviceId).toBe('rt');
    expect(uplink.child.deviceId).toBe('sw');
    // The slower port sets the speed.
    expect(uplink.capacityDownMbps).toBe(1000);
    // Everything behind the switch goes through the uplink to the internet.
    expect(uplink.downMbps).toBeGreaterThanOrEqual(100);
    const tv = p.links.find((l) => l.id === 'l-tv')!;
    expect(tv).toMatchObject({ capacityDownMbps: 100, downMbps: 25, pct: 25, devicesBehind: 1 });
  });

  it('puts uncabled phones on the nearest AP and counts them against its airtime', () => {
    const p = planBandwidth(base());
    expect(p.devices.find((d) => d.id === 'phone')).toMatchObject({ via: 'wifi', apId: 'ap' });
    expect(p.aps[0]).toMatchObject({ id: 'ap', clients: 1, downMbps: 10, upMbps: 2 });
    // The AP's cable carries its clients' traffic.
    expect(p.links.find((l) => l.id === 'l-ap')!.downMbps).toBe(10);
  });

  it('routes camera streams to the recorder without touching the router', () => {
    const p = planBandwidth(base());
    expect(p.links.find((l) => l.id === 'l-cam')!.upMbps).toBe(8);
    expect(p.links.find((l) => l.id === 'l-nas')!.downMbps).toBeGreaterThanOrEqual(8);
    expect(p.totals.lanMbps).toBe(8);
    // NAS and camera streams aside, the uplink's upload is just internet uploads.
    const uplinkUp = p.links.find((l) => l.id === 'up')!.upMbps;
    expect(uplinkUp).toBe(p.totals.internetUpMbps);
  });

  it('checks the internet connection against the plan and warns past 70%', () => {
    const p = planBandwidth(base({ isp: { name: 'ISP', downMbps: 120, upMbps: 100 } }));
    expect(p.wan).toMatchObject({ capacityDownMbps: 120, downMbps: 100, level: 'warn' });
    expect(p.warnings.some((w) => w.linkId === 'wan' && /download/.test(w.message))).toBe(true);
    const over = planBandwidth(base({ isp: { name: 'ISP', downMbps: 50, upMbps: 100 } }));
    expect(over.wan!.level).toBe('over');
  });

  it('flags a slow port that becomes the bottleneck', () => {
    const p = planBandwidth(
      base({ profiles: { ...DEFAULT_DEMAND, tv: { downMbps: 90, upMbps: 1, activePct: 60 } } }),
    );
    const tv = p.links.find((l) => l.id === 'l-tv')!;
    expect(tv.level).toBe('warn');
    expect(p.warnings.some((w) => w.linkId === 'l-tv')).toBe(true);
    expect(p.links[0]!.id).toBe('l-tv');
  });

  it('shares Wi-Fi devices missing from the inventory round the APs', () => {
    const p = planBandwidth(
      base({
        devices: [...base().devices, dev('ap2', 'access_point', { pos: [5000, 0] })],
        links: [...base().links, link('l-ap2', 'sw', 'ap2')],
        extras: { phone: 4 },
      }),
    );
    const extras = p.devices.filter((d) => d.id.startsWith('extra:'));
    expect(extras).toHaveLength(4);
    expect(new Set(extras.map((d) => d.apId))).toEqual(new Set(['ap', 'ap2']));
    expect(p.aps.find((a) => a.id === 'ap2')!.clients).toBe(2);
  });

  it('notes unknown port speeds, a missing ISP speed, and devices with no way in', () => {
    const p = planBandwidth(
      base({
        links: [...base().links.filter((l) => l.id !== 'l-pc'), link('l-pc', 'sw', 'pc', null)],
        isp: null,
        devices: [...base().devices, dev('island', 'desktop', { floorId: null })],
      }),
    );
    expect(p.links.find((l) => l.id === 'l-pc')).toMatchObject({ speedKnown: false, capacityDownMbps: 1000 });
    expect(p.warnings.map((w) => w.message).join(' ')).toMatch(/no port speed/);
    expect(p.warnings.map((w) => w.message).join(' ')).toMatch(/ISP contact/);
    // A desktop with no cable is assumed to be on Wi-Fi rather than unconnected.
    expect(p.devices.find((d) => d.id === 'island')!.via).toBe('wifi');
  });

  it('leaves radio-only devices to their hub and reports what has no way in', () => {
    const p = planBandwidth(
      base({
        devices: [...base().devices, dev('zb', 'iot_device', { radioOnly: true }), dev('srv', 'server')],
      }),
    );
    expect(p.devices.find((d) => d.id === 'zb')!.via).toBe('none');
    expect(p.unconnected.map((u) => u.id)).toEqual(['srv']);
  });

  it('warns when there is no router', () => {
    const p = planBandwidth(base({ routerId: null }));
    expect(p.wan).toBeNull();
    expect(p.warnings[0]!.message).toMatch(/No router/);
  });
});
