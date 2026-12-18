import { describe, expect, it } from 'vitest';
import { zJobParams, zJobResult } from './agents.js';
import {
  advanceRun,
  backupCoverage,
  checkAction,
  configPreset,
  coverageSummary,
  diffHunks,
  diffLines,
  diffStats,
  discoveryCidrErrors,
  incidentStats,
  markStep,
  maskSecrets,
  mdnsTypeHint,
  mergeSweep,
  mutingWindow,
  normalizeConfig,
  planPlaybook,
  shouldShutdown,
  startRun,
  sweepToDiscovered,
  unifiedDiff,
  windowState,
  zAgentControls,
  zConfigTargetCreate,
  zMaintenanceCreate,
  zPlaybookSettings,
  type PlaybookDevice,
  type RunObservation,
} from './ops.js';

const controls = zAgentControls.parse({
  reboot: true,
  wol: true,
  services: ['nginx', 'pihole-FTL'],
  containers: ['*'],
  scripts: [{ id: 'flush-dns', label: 'Flush DNS cache' }],
});

describe('action allowlist', () => {
  it('allows only what the local file lists', () => {
    expect(checkAction(controls, { action: 'reboot', target: '', broadcast: '', delaySec: 5 })).toBeNull();
    expect(checkAction(controls, { action: 'shutdown', target: '', broadcast: '', delaySec: 5 })).toMatch(
      /isn’t allowed/,
    );
    expect(
      checkAction(controls, { action: 'restart-service', target: 'nginx', broadcast: '', delaySec: 5 }),
    ).toBeNull();
    expect(
      checkAction(controls, { action: 'restart-service', target: 'sshd', broadcast: '', delaySec: 5 }),
    ).toMatch(/allowlist/);
    expect(
      checkAction(controls, { action: 'restart-container', target: 'anything', broadcast: '', delaySec: 5 }),
    ).toBeNull();
    expect(
      checkAction(controls, { action: 'script', target: 'flush-dns', broadcast: '', delaySec: 5 }),
    ).toBeNull();
    expect(checkAction(controls, { action: 'script', target: 'rm-rf', broadcast: '', delaySec: 5 })).toMatch(
      /allowlist/,
    );
  });

  it('needs a valid MAC for Wake-on-LAN and refuses without an actions file', () => {
    expect(checkAction(controls, { action: 'wol', target: 'nope', broadcast: '', delaySec: 0 })).toMatch(
      /MAC/,
    );
    expect(
      checkAction(controls, { action: 'wol', target: 'AA-BB-CC-DD-EE-FF', broadcast: '', delaySec: 0 }),
    ).toBeNull();
    expect(checkAction(null, { action: 'reboot', target: '', broadcast: '', delaySec: 0 })).toMatch(/set up/);
  });

  it('carries the new job kinds and results on the wire', () => {
    expect(zJobParams.parse({ kind: 'action', action: 'reboot' })).toMatchObject({ target: '', delaySec: 5 });
    expect(zJobParams.parse({ kind: 'discovery', cidrs: ['192.168.1.0/24'] })).toMatchObject({ ping: true });
    expect(
      zJobParams.parse({ kind: 'config-pull', method: 'ssh', host: '10.0.0.2', command: 'uci export' }),
    ).toMatchObject({ fingerprint: '' });
    expect(zJobResult.parse({ ok: true, hosts: [{ ip: '10.0.0.5' }] }).hosts![0]!.services).toEqual([]);
  });
});

describe('discovery', () => {
  it('only sweeps private IPv4 subnets up to a /22', () => {
    expect(discoveryCidrErrors(['192.168.1.0/24', '10.0.0.0/22'])).toEqual([]);
    const errs = discoveryCidrErrors(['10.0.0.0/16', '8.8.8.0/24', 'fd00::/64', 'garbage']);
    expect(errs).toHaveLength(4);
  });

  it('merges by MAC and maps to the importer shape', () => {
    const merged = mergeSweep([
      { ip: '192.168.1.50', mac: 'AA:BB:CC:00:11:22', hostname: null, services: ['_ipp._tcp'] },
      { ip: '192.168.1.50', mac: 'aa-bb-cc-00-11-22', hostname: 'printer.local', services: ['_http._tcp'] },
      { ip: '192.168.1.51', services: [] },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ mac: 'aa:bb:cc:00:11:22', hostname: 'printer.local' });
    expect(merged[0]!.services).toEqual(['_ipp._tcp', '_http._tcp']);
    expect(mdnsTypeHint(merged[0]!.services)).toBe('printer');
    expect(sweepToDiscovered(merged[0]!)).toMatchObject({ key: 'aa:bb:cc:00:11:22', hostname: 'printer' });
    expect(sweepToDiscovered(merged[1]!)).toMatchObject({ key: '192.168.1.51', mac: null });
  });
});

describe('config backups', () => {
  it('masks secrets in common config dialects', () => {
    const cisco = [
      'enable secret 9 $9$abcdefghijk',
      'username admin privilege 15 password 7 0822455D0A16',
      'snmp-server community s3cr3t RO',
      'crypto key generate rsa',
    ].join('\n');
    const out = maskSecrets(cisco);
    expect(out).not.toMatch(/abcdefghijk|0822455D0A16|s3cr3t/);
    expect(out).toContain('crypto key generate rsa');

    const mikrotik =
      '/interface wireless security-profiles set default wpa2-pre-shared-key=hunter22 mode=dynamic-keys';
    expect(maskSecrets(mikrotik)).toBe(
      '/interface wireless security-profiles set default wpa2-pre-shared-key=<masked> mode=dynamic-keys',
    );

    const uci = "config wifi-iface\n\toption ssid 'Home'\n\toption key 'wifi-pass'";
    expect(maskSecrets(uci)).toContain("option key '<masked>'");
    expect(maskSecrets(uci)).toContain("option ssid 'Home'");

    const xml = '<user><password>$2y$10$abc</password><apikey>K1</apikey></user><prv>LS0tLS1C</prv>';
    expect(maskSecrets(xml)).toBe(
      '<user><password><masked></password><apikey><masked></apikey></user><prv><masked></prv>',
    );

    const pem = 'a\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\nabc\n-----END RSA PRIVATE KEY-----\nb';
    expect(maskSecrets(pem)).toBe(
      'a\n-----BEGIN RSA PRIVATE KEY-----\n<masked>\n-----END RSA PRIVATE KEY-----\nb',
    );

    expect(maskSecrets('token: abc123\nport: 22')).toBe('token: <masked>\nport: 22');
  });

  it('applies extra patterns, masking the first group when there is one', () => {
    expect(maskSecrets('radius-server host 1 key7 zzz', ['key7 (\\S+)'])).toBe(
      'radius-server host 1 key7 <masked>',
    );
    expect(maskSecrets('serial ABC123', ['ABC\\d+'])).toBe('serial <masked>');
    expect(maskSecrets('x', ['('])).toBe('x');
  });

  it('normalizes away volatile lines from presets', () => {
    const p = configPreset('mikrotik');
    const a = '# 2026-01-01 10:00:00 by RouterOS 7.16\n/ip address add address=10.0.0.1/24  \r\n';
    const b = '# 2026-02-01 11:00:00 by RouterOS 7.16\n/ip address add address=10.0.0.1/24';
    expect(normalizeConfig(a, p.ignore)).toBe(normalizeConfig(b, p.ignore));
    expect(configPreset('nope').id).toBe('ssh');
  });

  it('validates targets: SSH needs host, command and a credential name (never a secret)', () => {
    const base = { siteId: 's', deviceId: 'd', agentId: 'a', name: 'core', method: 'ssh' as const };
    expect(
      zConfigTargetCreate.safeParse({ ...base, host: '10.0.0.2', command: 'x', credentialRef: 'core-sw' })
        .success,
    ).toBe(true);
    const bad = zConfigTargetCreate.safeParse({
      ...base,
      host: '',
      command: '',
      credentialRef: 'pass word!',
    });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues.map((i) => i.path[0])).toEqual(
      expect.arrayContaining(['host', 'command', 'credentialRef']),
    );
    expect(
      zConfigTargetCreate.safeParse({ ...base, method: 'file', path: '/etc/x', mask: ['['] }).success,
    ).toBe(false);
  });
});

describe('line diff', () => {
  it('finds the shortest edit script with line numbers', () => {
    const d = diffLines('a\nb\nc\nd', 'a\nc\nd\ne');
    expect(d.map((l) => `${l.op}:${l.text}`)).toEqual(['eq:a', 'del:b', 'eq:c', 'eq:d', 'add:e']);
    expect(d[1]).toMatchObject({ a: 2, b: null });
    expect(d[4]).toMatchObject({ a: null, b: 4 });
    expect(diffStats(d)).toEqual({ added: 1, removed: 1 });
  });

  it('reconstructs both sides for random edits', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let round = 0; round < 40; round++) {
      const a = Array.from({ length: Math.floor(rnd() * 30) }, () =>
        String.fromCharCode(97 + Math.floor(rnd() * 5)),
      );
      const b = a.filter(() => rnd() > 0.2);
      for (let i = 0; i < 5; i++)
        b.splice(Math.floor(rnd() * (b.length + 1)), 0, 'x' + Math.floor(rnd() * 3));
      const d = diffLines(a.join('\n'), b.join('\n'));
      expect(d.filter((l) => l.op !== 'add').map((l) => l.text)).toEqual(a);
      expect(d.filter((l) => l.op !== 'del').map((l) => l.text)).toEqual(b);
      // Line numbers count up on each side.
      const as = d.map((l) => l.a).filter((x) => x != null);
      expect(as).toEqual(as.map((_, i) => i + 1));
    }
  });

  it('handles empty sides and identical text', () => {
    expect(diffLines('', 'a\nb').map((l) => l.op)).toEqual(['add', 'add']);
    expect(diffLines('a', '').map((l) => l.op)).toEqual(['del']);
    expect(diffHunks(diffLines('a\nb', 'a\nb'))).toEqual([]);
  });

  it('groups changes into hunks with context and writes a unified diff', () => {
    const old = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
    const neu = [...old];
    neu[2] = 'L3';
    neu[16] = 'L17';
    const h = diffHunks(diffLines(old.join('\n'), neu.join('\n')), 2);
    expect(h).toHaveLength(2);
    expect(h[0]).toMatchObject({ aStart: 1, aLen: 5, bStart: 1, bLen: 5 });
    expect(h[1]).toMatchObject({ aStart: 15, aLen: 5, bStart: 15, bLen: 5 });
    const u = unifiedDiff(diffLines('a\nb', 'a\nc'), 'v1', 'v2');
    expect(u).toBe('--- v1\n+++ v2\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n');
  });

  it('falls back to a replaced block when the texts share nothing and are huge', () => {
    const a = Array.from({ length: 1500 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 1500 }, (_, i) => `b${i}`).join('\n');
    const d = diffLines(a, b);
    expect(diffStats(d)).toEqual({ added: 1500, removed: 1500 });
  });
});

describe('maintenance windows and incidents', () => {
  const w = {
    startsAt: '2026-03-01T10:00:00Z',
    endsAt: '2026-03-01T12:00:00Z',
    muteAlerts: true,
    deviceIds: ['sw1'],
  };
  it('mutes only inside the window and for its devices', () => {
    const at = Date.parse('2026-03-01T11:00:00Z');
    expect(mutingWindow([w], at, 'sw1')).toBe(w);
    expect(mutingWindow([w], at, 'nas')).toBeNull();
    expect(mutingWindow([w], at, null)).toBeNull();
    expect(mutingWindow([w], Date.parse('2026-03-01T12:00:00Z'), 'sw1')).toBeNull();
    expect(mutingWindow([{ ...w, muteAlerts: false }], at, 'sw1')).toBeNull();
    expect(mutingWindow([{ ...w, deviceIds: [] }], at, 'nas')).not.toBeNull();
    expect(windowState(w, at)).toBe('active');
    expect(windowState(w, Date.parse('2026-02-01T00:00:00Z'))).toBe('upcoming');
  });

  it('rejects a window that ends before it starts', () => {
    expect(
      zMaintenanceCreate.safeParse({ siteId: 's', title: 't', startsAt: w.endsAt, endsAt: w.startsAt })
        .success,
    ).toBe(false);
  });

  it('sums downtime and MTTR', () => {
    const now = Date.parse('2026-03-10T00:00:00Z');
    const s = incidentStats(
      [
        { startedAt: '2026-03-01T00:00:00Z', endedAt: '2026-03-01T01:00:00Z' },
        { startedAt: '2026-03-02T00:00:00Z', endedAt: '2026-03-02T03:00:00Z' },
        { startedAt: '2026-03-09T23:30:00Z', endedAt: null },
      ],
      now,
    );
    expect(s).toMatchObject({ count: 3, open: 1, mttrMs: 2 * 3_600_000, longestMs: 3 * 3_600_000 });
    expect(s.totalDowntimeMs).toBe(4.5 * 3_600_000);
  });
});

describe('power-loss playbook', () => {
  const ctl = zAgentControls.parse({ shutdown: true, wol: true });
  const devices: PlaybookDevice[] = [
    { id: 'modem', name: 'modem', type: 'modem' },
    { id: 'fw', name: 'opnsense', type: 'firewall', providesDnsDhcp: true },
    { id: 'sw', name: 'core-sw', type: 'switch' },
    {
      id: 'pi',
      name: 'pihole',
      type: 'sbc',
      providesDnsDhcp: true,
      agentId: 'a-pi',
      controls: ctl,
      mac: 'aa:aa:aa:aa:aa:01',
    },
    { id: 'nas', name: 'nas', type: 'nas', mac: 'aa:aa:aa:aa:aa:02' },
    {
      id: 'pve',
      name: 'pve-01',
      type: 'hypervisor',
      agentId: 'a-pve',
      controls: ctl,
      mac: 'aa:aa:aa:aa:aa:03',
    },
    { id: 'ha', name: 'ha', type: 'iot_hub' },
    { id: 'phone', name: 'phone', type: 'phone' },
    { id: 'pp', name: 'patch', type: 'patch_panel' },
  ];
  const settings = zPlaybookSettings.parse({});

  it('orders boot by role and shutdown in reverse, leaving network gear on', () => {
    const plan = planPlaybook({
      devices,
      deps: [{ deviceId: 'pve', dependsOn: 'nas' }],
      wolAgents: ['a-pi'],
      settings,
    });
    expect(plan.boot.map((s) => s.steps.map((x) => x.name))).toEqual([
      ['modem'],
      ['opnsense'],
      ['core-sw'],
      ['pihole'],
      ['nas'],
      ['pve-01'],
      ['ha'],
    ]);
    const pi = plan.boot[3]!.steps[0]!;
    // pihole's own agent can't wake it; no other WoL sender → manual.
    expect(pi.boot).toBe('manual');
    expect(plan.boot[4]!.steps[0]).toMatchObject({ boot: 'wol', wolAgentId: 'a-pi' });
    expect(plan.shutdown.map((s) => s.steps.map((x) => `${x.name}:${x.shutdown}`))).toEqual([
      ['ha:manual'],
      ['pve-01:agent'],
      ['nas:manual'],
      ['pihole:agent'],
    ]);
    expect(plan.warnings.some((w) => w.startsWith('pihole'))).toBe(true);
  });

  it('lifts a device to its dependency’s tier and orders within the tier', () => {
    const plan = planPlaybook({
      devices,
      deps: [
        { deviceId: 'nas', dependsOn: 'pve' },
        { deviceId: 'ha', dependsOn: 'ha' },
      ],
      wolAgents: [],
      settings,
    });
    const names = plan.boot.map((s) => `${s.tier}:${s.steps.map((x) => x.name).join(',')}`);
    expect(names).toContain('5:pve-01');
    expect(names).toContain('5:nas');
    expect(names.indexOf('5:pve-01')).toBeLessThan(names.indexOf('5:nas'));
  });

  it('reports cycles and honours overrides', () => {
    const plan = planPlaybook({
      devices,
      deps: [
        { deviceId: 'nas', dependsOn: 'pve' },
        { deviceId: 'pve', dependsOn: 'nas' },
      ],
      wolAgents: [],
      settings: zPlaybookSettings.parse({ overrides: { ha: 'skip', phone: 6 } }),
    });
    expect(plan.warnings.some((w) => /depend on each other/.test(w))).toBe(true);
    const all = plan.boot.flatMap((s) => s.steps.map((x) => x.deviceId));
    expect(all).not.toContain('ha');
    expect(all).toContain('phone');
    expect(new Set(all).size).toBe(all.length);
  });

  it('triggers on NUT low battery, charge or runtime, only on battery', () => {
    expect(shouldShutdown({ status: 'OL', chargePct: 10 }, settings)).toBe(false);
    expect(shouldShutdown({ status: 'OB DISCHRG', chargePct: 80, runtimeSec: 2000 }, settings)).toBe(false);
    expect(shouldShutdown({ status: 'OB DISCHRG LB', chargePct: 80 }, settings)).toBe(true);
    expect(shouldShutdown({ status: 'OB', chargePct: 35 }, settings)).toBe(true);
    expect(shouldShutdown({ status: 'OB', chargePct: 90, runtimeSec: 300 }, settings)).toBe(true);
  });

  it('runs a shutdown stage by stage', () => {
    const plan = planPlaybook({ devices, deps: [], wolAgents: [], settings });
    let st = startRun(plan, 'shutdown', 'auto');
    const t0 = Date.parse('2026-03-01T00:00:00Z');
    const obs = (now: number, extra: Partial<RunObservation> = {}): RunObservation => ({
      now,
      jobs: {},
      up: {},
      settings: { shutdownWaitSec: 60, stageTimeoutSec: 300 },
      ...extra,
    });
    // Stage 1: ha (manual) — nothing dispatched; times out after 2× the halt wait.
    let r = advanceRun(st, obs(t0));
    expect(r.dispatch).toEqual([]);
    expect(r.state.stageIndex).toBe(0);
    r = advanceRun(r.state, obs(t0 + 121_000));
    expect(r.state.stages[0]!.steps[0]!.status).toBe('timeout');
    // Stage 2 started on the same tick: pve has an agent → dispatched.
    expect(r.state.stageIndex).toBe(1);
    expect(r.dispatch).toEqual([{ stage: 1, step: 0 }]);
    st = r.state;
    st.stages[1]!.steps[0]!.jobId = 'job1';
    r = advanceRun(st, obs(t0 + 122_000, { jobs: { job1: 'sent' } }));
    expect(r.state.stages[1]!.steps[0]!.status).toBe('sent');
    // Seen down → done → next stage (nas, manual): ticked off by hand.
    r = advanceRun(r.state, obs(t0 + 150_000, { jobs: { job1: 'done' }, up: { pve: false } }));
    expect(r.state.stages[1]!.steps[0]!.status).toBe('done');
    expect(r.state.stageIndex).toBe(2);
    st = markStep(r.state, 'nas', 'done');
    r = advanceRun(st, obs(t0 + 151_000));
    expect(r.state.stageIndex).toBe(3);
    expect(r.dispatch).toEqual([{ stage: 3, step: 0 }]);
    r.state.stages[3]!.steps[0]!.jobId = 'job2';
    r = advanceRun(r.state, obs(t0 + 152_000, { jobs: { job2: 'failed' } }));
    expect(r.state.status).toBe('done');
    expect(r.state.stages[3]!.steps[0]!.status).toBe('failed');
  });

  it('boots: power steps wait to be seen up, checklist mode sends nothing', () => {
    const plan = planPlaybook({ devices, deps: [], wolAgents: ['a-pve'], settings });
    const run = startRun(plan, 'boot', 'checklist');
    expect(run.stages.flatMap((s) => s.steps).some((s) => s.action === 'wol')).toBe(false);
    const auto = startRun(plan, 'boot', 'auto');
    expect(auto.stages[0]!.steps[0]!.action).toBe('power');
    const t0 = 1_000_000;
    const o = { jobs: {}, settings: { shutdownWaitSec: 60, stageTimeoutSec: 300 } };
    let r = advanceRun(auto, { ...o, now: t0, up: {} });
    expect(r.state.stageIndex).toBe(0);
    r = advanceRun(r.state, { ...o, now: t0 + 10_000, up: { modem: true } });
    expect(r.state.stageIndex).toBe(1);
    expect(advanceRun({ ...r.state, status: 'cancelled' }, { ...o, now: t0, up: {} }).changed).toBe(false);
  });
});

describe('backup coverage', () => {
  const now = Date.parse('2026-03-10T12:00:00Z');
  const subjects = [
    { type: 'device' as const, id: 'nas', name: 'nas', kind: 'nas' },
    { type: 'device' as const, id: 'sw', name: 'core-sw', kind: 'switch' },
    { type: 'device' as const, id: 'pve', name: 'pve-01', kind: 'hypervisor' },
    { type: 'service' as const, id: 'ha', name: 'Home Assistant', kind: 'app' },
  ];

  it('scores 3-2-1 and lists the gaps', () => {
    const rows = backupCoverage(
      subjects,
      [
        {
          id: 'p1',
          name: 'NAS → USB + B2',
          subjectType: 'device',
          subjectId: 'nas',
          copies: [
            { location: 'USB', media: 'usb', offsite: false },
            { location: 'B2', media: 'cloud', offsite: true },
          ],
          maxAgeHours: 26,
          lastAt: '2026-03-10T02:00:00Z',
          restoreTestedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'p2',
          name: 'PBS',
          subjectType: 'device',
          subjectId: 'pve',
          copies: [{ location: 'NAS', media: 'nas', offsite: false }],
          maxAgeHours: 26,
          lastAt: '2026-03-07T02:00:00Z',
        },
      ],
      [{ deviceId: 'sw', lastAt: '2026-03-10T00:00:00Z', everyHours: 24 }],
      now,
    );
    const by = Object.fromEntries(rows.map((r) => [r.subject.id, r]));
    expect(by.nas).toMatchObject({ status: 'ok', copies: 3, offsite: true, gaps: [] });
    expect(by.sw!.status).toBe('partial');
    expect(by.sw!.gaps).toEqual(expect.arrayContaining(['2 copies (3-2-1 wants 3)', 'No off-site copy']));
    expect(by.pve!.status).toBe('stale');
    expect(by.pve!.gaps.some((g) => /last ran 82 h ago/.test(g))).toBe(true);
    expect(by.pve!.gaps).toContain('Restore never tested');
    expect(by.ha).toMatchObject({ status: 'none', gaps: ['No backup'] });
    expect(coverageSummary(rows)).toEqual({ subjects: 4, ok: 1, partial: 1, stale: 1, none: 1, score: 25 });
  });

  it('counts a plan without evidence as stale', () => {
    const [row] = backupCoverage(
      [subjects[0]!],
      [
        {
          id: 'p',
          name: 'x',
          subjectType: 'device',
          subjectId: 'nas',
          copies: [{ location: 'B2', media: 'cloud', offsite: true }],
          maxAgeHours: 26,
          lastAt: null,
        },
      ],
      [],
      now,
    );
    expect(row!.status).toBe('stale');
    expect(row!.gaps[0]).toMatch(/never ran/);
  });
});
