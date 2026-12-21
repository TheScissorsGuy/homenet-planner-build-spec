/**
 * New-device checklist. A device approved from discovery or created from an integration opens a
 * checklist (devices.onboarding); anyone can start one for another device. Answers become plan
 * changes that are previewed, then applied by an editor, each in its own audited transaction like
 * integration proposals. Branch-aware: it reads and writes the plan of the request's branch.
 *
 *  - GET  /onboarding?siteId                    devices with an open checklist
 *  - GET  /devices/:id/onboarding               the steps, what the plan says now, suggestions
 *  - POST /devices/:id/onboarding/preview       the changes some answers would make (viewer)
 *  - POST /devices/:id/onboarding/apply         apply the picked changes
 *  - POST /devices/:id/onboarding/start|dismiss open or close the checklist by hand
 */
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  nowIso,
  onboardingAfter,
  onboardingChanges,
  onboardingView,
  todayIso,
  zIdParams,
  zOnboardingAnswers,
  zOnboardingApply,
  zSiteQuery,
  type DeviceOnboarding,
  type OnboardingChange,
  type OnboardingInput,
  type OnboardingOp,
  type OnboardingStep,
} from '@homenet/shared';
import * as s from '../../db/schema/index.js';
import type { Db } from '../../db/client.js';
import { badRequest, notFound } from '../../core/errors.js';
import { mutate, type Actor, type Mutator } from '../../core/mutate.js';
import { loadSnapshot, type SiteSnapshot } from '../../core/snapshot.js';
import { resolveIp } from '../network/ipam.js';

const tags = ['Devices'];

export function onboardingInput(snap: SiteSnapshot, deviceId: string): OnboardingInput {
  const d = snap.device.get(deviceId);
  if (!d) throw notFound('device', deviceId);
  const iot = snap.iotByDevice.get(d.id);
  return {
    device: {
      id: d.id,
      name: d.name,
      type: d.type,
      firmware: d.firmware,
      credentialRef: d.credentialRef,
      onboarding: (d.onboarding as DeviceOnboarding | null) ?? null,
    },
    iot: iot
      ? { protocol: iot.protocol, cloudDependency: iot.cloudDependency, localControl: iot.localControl }
      : null,
    ips: (snap.ipsByDevice.get(d.id) ?? []).map((ip) => ({
      id: ip.id,
      address: ip.address,
      kind: ip.kind,
      subnetId: ip.subnetId,
    })),
    vlans: snap.vlans.map((v) => ({ id: v.id, vid: v.vid, name: v.name, role: v.role ?? 'other' })),
    subnets: snap.subnets.map((x) => ({ id: x.id, cidr: x.cidr, vlanId: x.vlanId, gateway: x.gateway })),
    ranges: snap.ranges.map((r) => ({ subnetId: r.subnetId, start: r.start, end: r.end })),
    usedIps: snap.ips.map((ip) => ip.address),
    hardening: snap.hardening
      .filter((h) => h.deviceId === d.id)
      .map((h) => ({ checkKey: h.checkKey, status: h.status })),
    firmwareLatest: snap.firmware.find((f) => f.deviceId === d.id)?.latest ?? null,
  };
}

function applyOp(m: Mutator, siteId: string, deviceId: string, op: OnboardingOp): void {
  switch (op.kind) {
    case 'ip.remove': {
      const ip = m.require<{ deviceId: string | null }>('ip_assignment', op.ipId);
      if (ip.deviceId !== deviceId) throw badRequest(`${op.address} isn't this device's`);
      m.delete('ip_assignment', op.ipId);
      return;
    }
    case 'ip.add': {
      const derived = resolveIp(m, { siteId, address: op.address, subnetId: op.subnetId, deviceId });
      m.create('ip_assignment', { siteId, address: op.address, kind: op.ipKind, ...derived });
      return;
    }
    case 'ip.kind': {
      const ip = m.require<{ deviceId: string | null }>('ip_assignment', op.ipId);
      if (ip.deviceId !== deviceId) throw badRequest("That address isn't this device's");
      m.update('ip_assignment', op.ipId, { kind: op.ipKind });
      return;
    }
    case 'iot.cloud': {
      const data = { cloudDependency: op.cloudDependency, localControl: op.localControl };
      if (m.get('iot_details', deviceId)) m.update('iot_details', deviceId, data);
      else m.create('iot_details', { deviceId, protocol: op.protocol ?? 'wifi', ...data });
      return;
    }
    case 'hardening': {
      const row = m.tx
        .select()
        .from(s.hardeningChecks)
        .where(and(eq(s.hardeningChecks.deviceId, deviceId), eq(s.hardeningChecks.checkKey, op.checkKey)))
        .get();
      const data = { status: op.status, checkedAt: todayIso(), notes: 'From the new-device checklist' };
      if (row) m.update('hardening_check', row.id, data);
      else m.create('hardening_check', { deviceId, checkKey: op.checkKey, ...data });
      return;
    }
    case 'device.set':
      m.update('device', deviceId, op.set);
      return;
    case 'firmware.latest': {
      const row = m.tx.select().from(s.firmwareRecords).where(eq(s.firmwareRecords.deviceId, deviceId)).get();
      const data = { latest: op.latest, checkedAt: todayIso() };
      if (row) m.update('firmware_record', row.id, data);
      else m.create('firmware_record', { deviceId, source: 'manual', ...data });
      return;
    }
  }
}

export interface OnboardingApplyResult {
  applied: Array<{ id: string; title: string }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
}

/**
 * Apply the picked changes, network first, each in its own transaction with the steps it ticks.
 * Changes are recomputed from the answers against the current plan, so a stale preview can't
 * apply something that no longer fits.
 */
export function applyOnboarding(
  db: Db,
  deviceId: string,
  body: z.output<typeof zOnboardingApply>,
  actor: Actor,
): OnboardingApplyResult {
  const siteId = db
    .select({ siteId: s.devices.siteId })
    .from(s.devices)
    .where(eq(s.devices.id, deviceId))
    .get()?.siteId;
  if (!siteId) throw notFound('device', deviceId);
  const input = onboardingInput(loadSnapshot(db, siteId), deviceId);
  const changes = onboardingChanges(input, body.answers);
  const byId = new Map(changes.map((c) => [c.id, c]));
  const out: OnboardingApplyResult = { applied: [], skipped: [] };
  let onboarding = input.device.onboarding;
  for (const id of new Set(body.changeIds)) {
    const c: OnboardingChange | undefined = byId.get(id);
    if (!c) {
      out.skipped.push({ id, title: id, reason: 'Nothing to change for that step' });
      continue;
    }
    if (c.error) {
      out.skipped.push({ id, title: c.title, reason: c.error });
      continue;
    }
    try {
      mutate(db, { actor }, (m) => {
        for (const op of c.ops) applyOp(m, siteId, deviceId, op);
        if (onboarding && c.steps.length) {
          const next = onboardingAfter(
            { ...input, device: { ...input.device, onboarding } },
            c.steps as OnboardingStep[],
          );
          m.update('device', deviceId, { onboarding: next });
          onboarding = next;
        }
      });
      out.applied.push({ id, title: c.title });
    } catch (e) {
      out.skipped.push({ id, title: c.title, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

export async function onboardingRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const siteOf = (id: string) => {
    const d = app.db.select({ siteId: s.devices.siteId }).from(s.devices).where(eq(s.devices.id, id)).get();
    if (!d) throw notFound('device', id);
    return d.siteId;
  };
  const view = (id: string) => onboardingView(onboardingInput(loadSnapshot(app.db, siteOf(id)), id));

  r.get('/onboarding', { schema: { tags, querystring: zSiteQuery } }, async (req) => {
    const snap = loadSnapshot(app.db, req.query.siteId);
    return snap.devices
      .filter((d) => d.onboarding && d.status !== 'retired')
      .map((d) => onboardingView(onboardingInput(snap, d.id)))
      .sort((a, b) => (b.onboarding?.since ?? '').localeCompare(a.onboarding?.since ?? ''));
  });

  r.get('/devices/:id/onboarding', { schema: { tags, params: zIdParams } }, async (req) =>
    view(req.params.id),
  );

  r.post(
    '/devices/:id/onboarding/preview',
    {
      config: { role: 'viewer' },
      schema: { tags, params: zIdParams, body: z.object({ answers: zOnboardingAnswers }) },
    },
    async (req) =>
      onboardingChanges(
        onboardingInput(loadSnapshot(app.db, siteOf(req.params.id)), req.params.id),
        req.body.answers,
      ),
  );

  r.post(
    '/devices/:id/onboarding/apply',
    { schema: { tags, params: zIdParams, body: zOnboardingApply } },
    async (req) => ({
      ...applyOnboarding(app.db, req.params.id, req.body, req.actor),
      view: view(req.params.id),
    }),
  );

  r.post('/devices/:id/onboarding/start', { schema: { tags, params: zIdParams } }, async (req) => {
    const id = req.params.id;
    siteOf(id);
    const cur = app.db
      .select({ o: s.devices.onboarding })
      .from(s.devices)
      .where(eq(s.devices.id, id))
      .get()?.o;
    if (!cur) {
      const onboarding: DeviceOnboarding = { source: 'manual', label: null, since: nowIso(), done: [] };
      mutate(app.db, { actor: req.actor }, (m) => m.update('device', id, { onboarding }));
    }
    return view(id);
  });

  r.post('/devices/:id/onboarding/dismiss', { schema: { tags, params: zIdParams } }, async (req) => {
    siteOf(req.params.id);
    mutate(app.db, { actor: req.actor }, (m) => m.update('device', req.params.id, { onboarding: null }));
    return view(req.params.id);
  });
}
