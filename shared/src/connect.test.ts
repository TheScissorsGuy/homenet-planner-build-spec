import { describe, expect, it } from 'vitest';
import {
  deviceIdFromQr,
  backupDue,
  backupsToPrune,
  familyStatus,
  isNoToolsError,
  lintChanged,
  packPlanContext,
  PLAN_TOOL_NAMES,
  resolveRefs,
  shareAllows,
  tokenRole,
  toolInputSchema,
  webhookEventFor,
  webhookWants,
  zAppBackupSettings,
  zPlanChange,
  zShareLinkCreate,
  zWebhookCreate,
  type PlanDigest,
} from './connect.js';

describe('API token roles', () => {
  it('grants the highest scope, capped at the user role', () => {
    expect(tokenRole('owner', ['read'])).toBe('viewer');
    expect(tokenRole('owner', ['read', 'write'])).toBe('editor');
    expect(tokenRole('owner', ['admin'])).toBe('owner');
    expect(tokenRole('editor', ['admin'])).toBe('editor');
    expect(tokenRole('viewer', ['write'])).toBe('viewer');
  });
  it('gives an MCP-only token no API role', () => {
    expect(tokenRole('owner', ['mcp'])).toBeNull();
  });
});

describe('webhooks', () => {
  it('validates the URL and events', () => {
    expect(zWebhookCreate.safeParse({ name: 'x', url: 'ftp://a', events: ['*'] }).success).toBe(false);
    expect(zWebhookCreate.safeParse({ name: 'x', url: 'http://a.lan/h', events: [] }).success).toBe(false);
    expect(
      zWebhookCreate.parse({ name: 'x', url: 'http://a.lan/h', events: ['alert.raised'] }),
    ).toMatchObject({
      siteId: null,
      enabled: true,
    });
  });
  it('filters by event, site and enabled', () => {
    const h = { events: ['device.created'], siteId: 's1', enabled: true };
    expect(webhookWants(h, 'device.created', 's1')).toBe(true);
    expect(webhookWants(h, 'device.created', 's2')).toBe(false);
    expect(webhookWants(h, 'alert.raised', 's1')).toBe(false);
    expect(webhookWants({ ...h, events: ['*'], siteId: null }, 'alert.raised', 's2')).toBe(true);
    expect(webhookWants({ ...h, enabled: false }, 'device.created', 's1')).toBe(false);
  });
  it('maps committed changes to events', () => {
    expect(webhookEventFor('device', 'create', null, {})).toBe('device.created');
    expect(webhookEventFor('device', 'delete', {}, null)).toBe('device.deleted');
    expect(webhookEventFor('alert', 'create', null, { status: 'open' })).toBe('alert.raised');
    expect(webhookEventFor('alert', 'update', { status: 'open' }, { status: 'resolved' })).toBe(
      'alert.resolved',
    );
    expect(webhookEventFor('alert', 'update', { status: 'resolved' }, { status: 'resolved' })).toBeNull();
    expect(webhookEventFor('project', 'update', { status: 'planning' }, { status: 'active' })).toBe(
      'project.status',
    );
    expect(webhookEventFor('project', 'update', { status: 'active' }, { status: 'active' })).toBeNull();
    expect(webhookEventFor('plan_branch', 'update', { status: 'open' }, { status: 'merged' })).toBe(
      'branch.merged',
    );
    expect(webhookEventFor('vlan', 'create', null, {})).toBeNull();
  });
  it('announces lint only when errors or warnings move', () => {
    expect(lintChanged(undefined, { error: 0, warning: 0 })).toBe(true);
    expect(lintChanged({ error: 1, warning: 2 }, { error: 1, warning: 2 })).toBe(false);
    expect(lintChanged({ error: 1, warning: 2 }, { error: 1, warning: 3 })).toBe(true);
  });
});

describe('share links', () => {
  it('needs a view exactly for view links', () => {
    expect(zShareLinkCreate.safeParse({ siteId: 's', name: 'n', scope: 'view' }).success).toBe(false);
    expect(zShareLinkCreate.safeParse({ siteId: 's', name: 'n', scope: 'site', view: 'map' }).success).toBe(
      false,
    );
    expect(zShareLinkCreate.parse({ siteId: 's', name: 'n', scope: 'view', view: 'map' }).expiresInDays).toBe(
      7,
    );
  });
  it('is read-only and keeps admin areas out', () => {
    const site = { scope: 'site' as const, view: null };
    expect(shareAllows(site, 'GET', '/devices')).toBe(true);
    expect(shareAllows(site, 'POST', '/devices')).toBe(false);
    expect(shareAllows(site, 'GET', '/users')).toBe(false);
    expect(shareAllows(site, 'GET', '/io/backup')).toBe(false);
    // Saved views are per account; a guest has no account and mustn't list everyone's.
    expect(shareAllows(site, 'GET', '/views')).toBe(false);
    // The floor plan's read-only cabling defaults are readable; other settings aren't.
    expect(shareAllows({ scope: 'view', view: 'floorplan' }, 'GET', '/settings/cabling')).toBe(true);
    expect(shareAllows(site, 'PUT', '/settings/cabling')).toBe(false);
    expect(shareAllows(site, 'GET', '/settings/notifications')).toBe(false);
    expect(shareAllows(site, 'GET', '/settings/display')).toBe(true);
    // Prefixes match whole segments only.
    expect(shareAllows(site, 'GET', '/users-public')).toBe(true);
  });
  it('limits a view link to its page', () => {
    const map = { scope: 'view' as const, view: 'map' as const };
    expect(shareAllows(map, 'GET', '/map/graph')).toBe(true);
    expect(shareAllows(map, 'GET', '/racks')).toBe(false);
    expect(shareAllows(map, 'GET', '/sites')).toBe(true);
  });
  it('limits a kiosk link to the status board', () => {
    const k = { scope: 'kiosk' as const, view: null };
    expect(shareAllows(k, 'GET', '/kiosk/status')).toBe(true);
    expect(shareAllows(k, 'GET', '/devices')).toBe(false);
  });
});

describe('family status', () => {
  const ap = (name: string, online: boolean | null) => ({ name, online });
  it('says Internet OK when all is well', () => {
    const s = familyStatus({
      wan: { state: 'up', since: null, latencyMs: 12 },
      aps: [ap('Living', true)],
      device: null,
    });
    expect(s.overall).toBe('ok');
    expect(s.headline).toBe('Internet OK');
  });
  it('blames the ISP first', () => {
    const s = familyStatus({
      wan: { state: 'down', since: null, latencyMs: null },
      aps: [ap('Living', false)],
      device: { name: 'Laptop', online: false, problems: [] },
    });
    expect(s.overall).toBe('internet_down');
  });
  it('then Wi-Fi, then slow internet, then the device', () => {
    const wifi = familyStatus({
      wan: { state: 'degraded', since: null, latencyMs: 300 },
      aps: [ap('Upstairs', false), ap('Living', true)],
      device: null,
    });
    expect(wifi.overall).toBe('wifi_issue');
    expect(wifi.lines.find((l) => l.key === 'wifi')!.text).toContain('Upstairs');
    const slow = familyStatus({
      wan: { state: 'degraded', since: null, latencyMs: 300 },
      aps: [],
      device: null,
    });
    expect(slow.overall).toBe('internet_slow');
    const dev = familyStatus({
      wan: { state: 'up', since: null, latencyMs: 9 },
      aps: [ap('Living', true)],
      device: { name: 'Tablet', online: true, problems: ['its IP is outside every DHCP pool'] },
    });
    expect(dev.overall).toBe('device_issue');
  });
  it("admits when it can't tell", () => {
    const s = familyStatus({ wan: null, aps: [ap('x', null)], device: null });
    expect(s.overall).toBe('unknown');
    expect(s.lines.every((l) => l.state === 'unknown')).toBe(true);
  });
});

describe('app backups', () => {
  const on = zAppBackupSettings.parse({ enabled: true, hour: 3 });
  it('is due once per day after the hour', () => {
    const now = new Date(2026, 5, 10, 4, 0);
    expect(backupDue(on, null, now)).toBe(true);
    expect(backupDue(on, new Date(2026, 5, 10, 3, 5).toISOString(), now)).toBe(false);
    expect(backupDue(on, new Date(2026, 5, 9, 3, 5).toISOString(), now)).toBe(true);
    // Before 3 am, yesterday's slot counts.
    expect(backupDue(on, new Date(2026, 5, 9, 3, 5).toISOString(), new Date(2026, 5, 10, 2, 0))).toBe(false);
    expect(backupDue({ ...on, enabled: false }, null, now)).toBe(false);
  });
  it('is due weekly after Sunday at the hour', () => {
    const w = { ...on, schedule: 'weekly' as const };
    // 2026-06-10 is a Wednesday; the slot is Sunday 7 June, 3 am.
    const now = new Date(2026, 5, 10, 12, 0);
    expect(backupDue(w, new Date(2026, 5, 7, 4, 0).toISOString(), now)).toBe(false);
    expect(backupDue(w, new Date(2026, 5, 6, 4, 0).toISOString(), now)).toBe(true);
  });
  it('prunes beyond the newest good ones, never a running one', () => {
    const b = (id: string, status: string, day: number) => ({
      id,
      status,
      startedAt: `2026-01-${String(day).padStart(2, '0')}T03:00:00Z`,
    });
    const list = [
      b('a', 'ok', 1),
      b('b', 'ok', 2),
      b('c', 'failed', 3),
      b('d', 'ok', 4),
      b('e', 'running', 5),
      b('f', 'failed', 6),
    ];
    expect(backupsToPrune(list, 2).sort()).toEqual(['a', 'c']);
    // keep < 1 still keeps one.
    expect(backupsToPrune(list, 0)).toContain('b');
    expect(backupsToPrune(list, 0)).not.toContain('d');
  });
});

describe('plan tools', () => {
  it('has a JSON schema for every tool', () => {
    for (const n of PLAN_TOOL_NAMES) {
      const js = toolInputSchema(n);
      expect(js.type).toBe('object');
      expect(js.$schema).toBeUndefined();
    }
    const p = toolInputSchema('propose_changes') as { required: string[] };
    expect(p.required).toEqual(expect.arrayContaining(['title', 'changes']));
  });
  it('validates changes to allowed types only', () => {
    expect(zPlanChange.safeParse({ op: 'create', type: 'vlan', values: { vid: 70 } }).success).toBe(true);
    expect(zPlanChange.safeParse({ op: 'create', type: 'user', values: {} }).success).toBe(false);
    expect(zPlanChange.safeParse({ op: 'delete', type: 'device' }).success).toBe(false);
  });
  it('resolves references, deeply, and refuses unknown ones', () => {
    const refs = new Map([['cam', 'id-1']]);
    expect(resolveRefs({ vlanId: '$ref:cam', list: ['$ref:cam', 'x'], n: 3 }, refs)).toEqual({
      vlanId: 'id-1',
      list: ['id-1', 'x'],
      n: 3,
    });
    expect(() => resolveRefs({ a: '$ref:nope' }, refs)).toThrow(/nope/);
  });
  it('recognises "no tools" errors', () => {
    expect(
      isNoToolsError(400, '{"error":"registry.ollama.ai/library/gemma:2b does not support tools"}'),
    ).toBe(true);
    expect(isNoToolsError(400, 'bad request: messages missing')).toBe(false);
    expect(isNoToolsError(500, 'does not support tools')).toBe(false);
  });
});

describe('context packing', () => {
  const digest: PlanDigest = {
    siteName: 'Home',
    vlans: [{ vid: 40, name: 'IoT', role: 'iot', cidrs: ['10.0.40.0/24'] }],
    policies: [{ from: 'Trusted', to: 'IoT', action: 'allow', ports: [] }],
    devices: Array.from({ length: 200 }, (_, i) => ({
      id: `d${i}`,
      name: `plug-${i}`,
      type: 'iot_device',
      status: 'active',
      room: 'Kitchen',
      vlans: ['IoT'],
      ips: [`10.0.40.${i}`],
      internet: true,
      uplink: 'ap-living',
    })),
    services: [{ id: 's1', name: 'Home Assistant', host: 'ha-green', exposure: 'lan', requires: [] }],
    issues: [{ severity: 'warning', message: 'Pool overlaps a static IP' }],
  };
  it('keeps VLANs and policy and fits the budget', () => {
    const t = packPlanContext(digest, 3000);
    expect(t).toContain('40 IoT iot: 10.0.40.0/24');
    expect(t).toContain('Trusted → IoT: allow');
    expect(t.length).toBeLessThanOrEqual(3200);
    expect(t).toMatch(/… \d+ more not shown/);
  });
  it('includes everything when there is room', () => {
    const t = packPlanContext(digest, 100_000);
    expect(t).toContain('plug-199');
    expect(t).toContain('Home Assistant');
    expect(t).toContain('[warning] Pool overlaps');
  });
});

describe('deviceIdFromQr', () => {
  it('reads the id from an asset label URL', () => {
    expect(deviceIdFromQr('http://homenet.lan:8080/inventory/devices/0190a1b2-c3d4-7e5f')).toBe(
      '0190a1b2-c3d4-7e5f',
    );
    expect(deviceIdFromQr(' https://x/inventory/devices/abc?tab=ports ')).toBe('abc');
  });
  it('ignores codes that are not asset labels', () => {
    expect(deviceIdFromQr('WIFI:T:WPA;S:Guest;P:secret;;')).toBeNull();
    expect(deviceIdFromQr('4006381333931')).toBeNull();
    expect(deviceIdFromQr('/inventory/devices/../../etc')).toBeNull();
  });
});
