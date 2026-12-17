import { z } from 'zod';
import {
  EXCEPTION_DIRECTIONS,
  EXCEPTION_TARGETS,
  INTERNET_OVERRIDES,
  IP_ASSIGNMENT_KINDS,
  POLICY_ACTIONS,
  PORT_MODES,
  REMOTE_ACCESS,
  VLAN_ROLES,
} from '../enums.js';
import { normalizeCidr, normalizeIp, parseCidr } from '../ipam.js';
import { MAP_VIEWS } from '../map.js';
import { zDomain, zId, zNullableStr, toPatch } from './common.js';

/** An IP address, stored in canonical form (IPv6 compressed and lowercase). */
export const zIpAddress = z
  .string()
  .trim()
  .refine((s) => normalizeIp(s) != null, 'Not a valid IPv4 or IPv6 address')
  .transform((s) => normalizeIp(s)!);

/** A CIDR block; host bits must be zero so "10.0.20.5/24" isn't silently read as 10.0.20.0/24. */
export const zCidr = z
  .string()
  .trim()
  .superRefine((s, ctx) => {
    if (!s.includes('/') || parseCidr(s) == null) {
      ctx.addIssue({ code: 'custom', message: 'Use network/prefix, e.g. 10.0.20.0/24' });
    } else if (parseCidr(s, true) == null) {
      ctx.addIssue({ code: 'custom', message: `Host bits are set: did you mean ${normalizeCidr(s)}?` });
    }
  })
  .transform((s) => normalizeCidr(s)!);

/** "443/tcp", "53/udp", "8000-8100/tcp" or "icmp". */
export const zPortSpec = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(icmp|any|\d{1,5}(-\d{1,5})?\/(tcp|udp))$/, 'Use 443/tcp, 53/udp, 8000-8100/tcp or icmp');

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a #rrggbb color');

// ---------------------------------------------------------------- VLANs

const vlanFields = {
  vid: z.number().int().min(1, 'VLAN IDs run 1–4094').max(4094, 'VLAN IDs run 1–4094'),
  name: z.string().trim().min(1).max(40),
  role: z.enum(VLAN_ROLES).nullish(),
  purpose: zNullableStr(200),
  color: hexColor.nullish(),
  internet: z.enum(POLICY_ACTIONS).default('allow'),
  notes: zNullableStr(2000),
};
export const zVlanCreate = z.object({ siteId: zId, ...vlanFields });
export const zVlanUpdate = toPatch(z.object(vlanFields));
export type VlanCreate = z.input<typeof zVlanCreate>;

export const zVlanTemplateApply = z.object({
  siteId: zId,
  /** Also create the starter policy matrix between the template VLANs. */
  withPolicy: z.boolean().default(true),
});

// ---------------------------------------------------------------- subnets, DHCP, IPs

const subnetFields = {
  vlanId: zId.nullish(),
  cidr: zCidr,
  gateway: zIpAddress.nullish().or(z.literal('').transform(() => null)),
  dns: z.array(zIpAddress).max(8).default([]),
  /** NTP servers handed out on this subnet (addresses). */
  ntp: z.array(zIpAddress).max(8).default([]),
  /** The device that serves DHCP here; empty = the gateway, if the subnet has a range. */
  dhcpServerId: zId.nullish(),
  /** Search domain for this subnet when it differs from the site's. */
  domain: zDomain.nullish(),
  notes: zNullableStr(2000),
};
export const zSubnetCreate = z.object({ siteId: zId, ...subnetFields });
export const zSubnetUpdate = toPatch(z.object(subnetFields));
export type SubnetCreate = z.input<typeof zSubnetCreate>;

export const zDhcpRangeCreate = z.object({ subnetId: zId, start: zIpAddress, end: zIpAddress });
export const zDhcpRangeUpdate = toPatch(zDhcpRangeCreate.omit({ subnetId: true }));

const ipFields = {
  address: zIpAddress,
  /** Omit to place the address in the site subnet that contains it. */
  subnetId: zId.nullish(),
  deviceId: zId.nullish(),
  interfaceId: zId.nullish(),
  kind: z.enum(IP_ASSIGNMENT_KINDS).default('static'),
  dnsName: z
    .string()
    .trim()
    .max(253)
    .regex(/^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/, 'DNS name: letters, digits, dots and hyphens')
    .nullish()
    .or(z.literal('').transform(() => null)),
};
export const zIpCreate = z.object({ siteId: zId, ...ipFields });
export const zIpUpdate = toPatch(z.object(ipFields));
export type IpCreate = z.input<typeof zIpCreate>;

export const zIpListQuery = z.object({
  siteId: zId,
  subnetId: zId.optional(),
  deviceId: zId.optional(),
});

export const zNextFreeQuery = z.object({
  /** Start looking from this address (e.g. keep servers at .10 and up). */
  from: zIpAddress.optional(),
  /** Skip DHCP pools (default) so a static never lands inside one. */
  avoidPools: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

// ---------------------------------------------------------------- port VLAN config

export const zPortVlanConfig = z.object({
  mode: z.enum(PORT_MODES).optional(),
  nativeVlanId: zId.nullish(),
  taggedVlanIds: z.array(zId).max(4094).optional(),
});
export const zPortVlanBulk = z.object({
  interfaceIds: z.array(zId).min(1).max(512),
  config: zPortVlanConfig,
});

// ---------------------------------------------------------------- policy

export const zPolicyCellPut = z.object({
  siteId: zId,
  srcVlanId: zId,
  dstVlanId: zId,
  /** null removes the explicit cell so the default applies again. */
  action: z.enum(POLICY_ACTIONS).nullable(),
  ports: z.array(zPortSpec).max(32).default([]),
  notes: zNullableStr(500),
});

const exceptionFields = {
  deviceId: zId,
  direction: z.enum(EXCEPTION_DIRECTIONS).default('outbound'),
  targetType: z.enum(EXCEPTION_TARGETS),
  /** VLAN id, device id, a CIDR, or "internet". */
  target: z.string().trim().min(1).max(64),
  ports: z.array(zPortSpec).max(32).default([]),
  action: z.enum(['allow', 'deny']).default('allow'),
  notes: zNullableStr(500),
};
export const zPolicyExceptionCreate = z.object({ siteId: zId, ...exceptionFields });
export const zPolicyExceptionUpdate = toPatch(z.object(exceptionFields).omit({ deviceId: true }));
export type PolicyExceptionCreate = z.input<typeof zPolicyExceptionCreate>;

export const zScheduleWindow = z.object({
  /** 0 = Sunday … 6 = Saturday. */
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM'),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use HH:MM'),
});
const scheduleFields = {
  name: z.string().trim().min(1).max(60),
  windows: z.array(zScheduleWindow).max(28).default([]),
  enabled: z.boolean().default(true),
};
export const zScheduleCreate = z.object({ siteId: zId, ...scheduleFields });
export const zScheduleUpdate = toPatch(z.object(scheduleFields));

/** A device's access-profile overrides on top of what its VLAN's policy gives it. */
export const zAccessOverrides = z.object({
  internet: z.enum(INTERNET_OVERRIDES).default('inherit'),
  /** Internet is allowed only inside this schedule's windows (internet = "scheduled"). */
  scheduleId: zId.nullish(),
  remoteAccess: z.enum(REMOTE_ACCESS).default('none'),
  notes: zNullableStr(1000),
});
export type AccessOverrides = z.infer<typeof zAccessOverrides>;

// ---------------------------------------------------------------- lint

export const zLintQuery = z.object({ siteId: zId, includeSuppressed: z.enum(['true', 'false']).optional() });
export const zLintSuppress = z.object({
  siteId: zId,
  key: z.string().min(1).max(300),
  reason: zNullableStr(300),
});

// ---------------------------------------------------------------- map (Phase 3)

export const zMapQuery = z.object({ siteId: zId, view: z.enum(MAP_VIEWS).default('topdown') });
const zMapPoint = z.object({ x: z.number().finite(), y: z.number().finite() });
export const zMapLayoutPut = z.object({
  siteId: zId,
  view: z.enum(MAP_VIEWS),
  /** Node id → position relative to its container. At most a few thousand nodes on a home map. */
  positions: z
    .record(z.string().max(80), zMapPoint)
    .refine((p) => Object.keys(p).length <= 5000, 'Too many nodes'),
  collapsed: z.array(z.string().max(80)).max(1000).default([]),
});
