import { describe, expect, it } from 'vitest';
import {
  TYPICAL_MONTHLY_GB,
  chainRuntime,
  dailyGb,
  daysToCap,
  planBackupNet,
  zWanLinkCreate,
  type BackupNetInput,
  type PoweredDevice,
  type WanInput,
} from './backupnet.js';

const pd = (id: string, ups: number | null | 'none' = 60): PoweredDevice => ({
  id,
  name: id,
  type: 'switch',
  upsId: ups === 'none' ? null : 'ups',
  upsName: ups === 'none' ? null : 'ups-01',
  runtimeMin: ups === 'none' ? null : ups,
});

const link = (over: Partial<WanInput> = {}): WanInput => ({
  id: 'p',
  name: 'Fiber',
  role: 'primary',
  kind: 'fiber',
  contactId: null,
  contactName: null,
  deviceId: 'ont',
  device: pd('ont'),
  downMbps: 1000,
  upMbps: 1000,
  dataCapGb: null,
  usageGb: 600,
  monthlyCostCents: 7000,
  failover: 'automatic',
  notes: null,
  ...over,
});
const backup5g = (over: Partial<WanInput> = {}) =>
  link({
    id: 'b',
    name: '5G',
    role: 'backup',
    kind: '5g',
    deviceId: '5g',
    device: pd('5g'),
    downMbps: 300,
    upMbps: 30,
    dataCapGb: 100,
    usageGb: null,
    monthlyCostCents: 2500,
    ...over,
  });

const input = (over: Partial<BackupNetInput> = {}): BackupNetInput => ({
  links: [link(), backup5g()],
  path: [pd('router'), pd('switch')],
  dns: [pd('router')],
  demand: { downMbps: 150, upMbps: 20 },
  cloudOnly: [{ id: 't', name: 'thermostat' }],
  cloudPartly: [{ id: 'l', name: 'lights' }],
  important: [pd('router'), pd('nas', 'none')],
  ...over,
});
const scenario = (p: ReturnType<typeof planBackupNet>, key: string) =>
  p.scenarios.find((s) => s.key === key)!;

describe('helpers', () => {
  it('turns monthly use into days on an allowance', () => {
    expect(dailyGb(600)).toBe(20);
    expect(daysToCap(100, 20)).toBe(5);
    expect(daysToCap(null, 20)).toBeNull();
    expect(daysToCap(100, 0)).toBeNull();
  });

  it('finds the weakest battery in a chain, or what has none', () => {
    expect(chainRuntime([pd('a', 60), pd('b', 25)])).toMatchObject({ minutes: 25, weakest: { id: 'b' } });
    const broken = chainRuntime([pd('a', 60), pd('b', 'none')]);
    expect(broken.minutes).toBe(0);
    expect(broken.down.map((d) => d.id)).toEqual(['b']);
    expect(chainRuntime([pd('a', null)]).minutes).toBeNull();
  });

  it('validates a new connection with sensible optional fields', () => {
    expect(zWanLinkCreate.safeParse({ siteId: 's', name: '5G', role: 'backup', kind: '5g' }).success).toBe(
      true,
    );
    expect(zWanLinkCreate.safeParse({ siteId: 's', name: '5G', role: 'spare', kind: '5g' }).success).toBe(
      false,
    );
  });
});

describe('the ISP goes down', () => {
  it('stays online through an automatic backup, slower, with the allowance counted', () => {
    const s = scenario(planBackupNet(input()), 'isp');
    expect(s).toMatchObject({ status: 'online', via: '5G', coversPct: 100, daysToCap: 5 });
    const slow = scenario(planBackupNet(input({ demand: { downMbps: 600, upMbps: 20 } })), 'isp');
    expect(slow).toMatchObject({ status: 'slow', coversPct: 50 });
    expect(slow.summary).toMatch(/50% of what the evening needs/);
  });

  it('needs someone to switch a manual backup, and lists what is down until then', () => {
    const s = scenario(planBackupNet(input({ links: [link(), backup5g({ failover: 'manual' })] })), 'isp');
    expect(s.status).toBe('manual');
    expect(s.stopsWorking.join(' ')).toMatch(/thermostat.*until/);
  });

  it('is offline without a backup, with the cloud devices that stop', () => {
    const p = planBackupNet(input({ links: [link()] }));
    const s = scenario(p, 'isp');
    expect(s.status).toBe('offline');
    expect(s.stopsWorking).toEqual(['thermostat (needs the cloud)', 'lights (some features)']);
    expect(p.recommendations[0]).toMatch(/Add a backup/);
  });

  it('assumes a typical household when the use is not known', () => {
    const p = planBackupNet(input({ links: [link({ usageGb: null }), backup5g()] }));
    expect(p.dailyGb).toBe(TYPICAL_MONTHLY_GB / 30);
    expect(scenario(p, 'isp').details[0]).toMatch(/typical household/);
  });
});

describe('the power goes out', () => {
  it('lasts as long as the weakest UPS on the internet path', () => {
    const p = planBackupNet(input({ path: [pd('router', 45), pd('switch', 80)] }));
    expect(scenario(p, 'power')).toMatchObject({ status: 'online', via: 'Fiber', lastsMin: 45 });
    expect(scenario(p, 'power').stopsWorking).toEqual(['nas (no UPS)']);
  });

  it('is offline at once when something on the path has no UPS', () => {
    const p = planBackupNet(input({ links: [link({ device: pd('ont', 'none') })] }));
    const s = scenario(p, 'power');
    expect(s.status).toBe('offline');
    expect(s.summary).toMatch(/ont isn’t on a UPS/);
    expect(p.recommendations.join(' ')).toMatch(/Put ont on the UPS/);
  });

  it('falls back to a backup that is on the UPS when the main modem is not', () => {
    const p = planBackupNet(input({ links: [link({ device: pd('ont', 'none') }), backup5g()] }));
    const s = scenario(p, 'power');
    expect(s.status).toBe('online');
    expect(s.via).toBe('5G');
    expect(s.details[0]).toMatch(/falls back to 5G/);
  });

  it('looks offline when DNS has no UPS even though the line is up', () => {
    const p = planBackupNet(input({ dns: [pd('pihole', 'none')] }));
    const s = scenario(p, 'power');
    expect(s.status).toBe('offline');
    expect(s.limitedBy).toMatch(/DNS on pihole/);
    expect(p.recommendations.join(' ')).toMatch(/Move pihole to a battery outlet/);
  });
});

describe('power and ISP both go down', () => {
  it('rides on the backup only if it is on the UPS too', () => {
    expect(scenario(planBackupNet(input()), 'both')).toMatchObject({ status: 'online', via: '5G' });
    const p = planBackupNet(input({ links: [link(), backup5g({ device: pd('5g', 'none') })] }));
    expect(scenario(p, 'both').status).toBe('offline');
    expect(p.recommendations.join(' ')).toMatch(/Put 5g on the UPS too/);
  });

  it('is offline without a backup', () => {
    expect(scenario(planBackupNet(input({ links: [link()] })), 'both').status).toBe('offline');
  });
});

describe('totals and advice', () => {
  it('adds up the monthly cost and suggests automatic failover and a data warning', () => {
    const p = planBackupNet(input({ links: [link({ usageGb: 1500 }), backup5g({ failover: 'manual' })] }));
    expect(p.monthlyCostCents).toBe(9500);
    expect(p.recommendations.join(' ')).toMatch(/fail over to 5G by itself/);
    expect(p.recommendations.join(' ')).toMatch(/allowance lasts ~2 days/);
  });

  it('asks for the main connection when there is none', () => {
    expect(planBackupNet(input({ links: [] })).recommendations[0]).toMatch(/main internet connection/);
  });
});
