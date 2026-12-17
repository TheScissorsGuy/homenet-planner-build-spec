/**
 * Security contracts (§9): internet exposures, hardening check results, certificates, firmware,
 * compliance controls, MAC sightings and the site-wide security settings.
 *
 * Nothing here holds a secret: certificates are public material (a pasted PEM that contains a
 * private key is refused), and devices only ever carry a credential *reference* (§1).
 */
import { z } from 'zod';
import { toPatch, zId, zIsoDate, zMac, zNullableStr } from './common.js';

// ---------------------------------------------------------------- exposure

export const EXPOSURE_KINDS = ['port_forward', 'tunnel', 'upnp', 'dmz', 'public_service'] as const;
export type ExposureKind = (typeof EXPOSURE_KINDS)[number];
export const EXPOSURE_KIND_LABELS: Record<ExposureKind, string> = {
  port_forward: 'Port forward',
  tunnel: 'Tunnel',
  upnp: 'UPnP',
  dmz: 'DMZ host',
  public_service: 'Public service',
};

export const EXPOSURE_PROTOCOLS = ['tcp', 'udp', 'both'] as const;
export type ExposureProtocol = (typeof EXPOSURE_PROTOCOLS)[number];

/** A port or range: "443", "8000-8010". */
const zPortText = z
  .string()
  .trim()
  .regex(/^\d{1,5}(-\d{1,5})?$/, 'Use a port (443) or a range (8000-8010)')
  .refine((s) => s.split('-').every((p) => Number(p) >= 1 && Number(p) <= 65535), 'Ports run 1–65535');

export const zExposureCreate = z.object({
  siteId: zId,
  kind: z.enum(EXPOSURE_KINDS).default('port_forward'),
  protocol: z.enum(EXPOSURE_PROTOCOLS).default('tcp'),
  externalPort: zPortText.nullish(),
  targetDeviceId: zId.nullish(),
  /** For targets that aren't in the inventory (a cloud tunnel endpoint, an address only). */
  targetAddress: zNullableStr(100),
  targetPort: zPortText.nullish(),
  serviceId: zId.nullish(),
  owner: zNullableStr(100),
  reason: zNullableStr(500),
  reviewDate: zIsoDate.nullish(),
  enabled: z.boolean().default(true),
});
export const zExposureUpdate = toPatch(zExposureCreate.omit({ siteId: true }));
export type ExposureInput = z.infer<typeof zExposureCreate>;

// ---------------------------------------------------------------- hardening

export const CHECK_STATUSES = ['todo', 'pass', 'fail', 'na'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];
export const CHECK_STATUS_LABELS: Record<CheckStatus, string> = {
  todo: 'Not checked',
  pass: 'Done',
  fail: 'Not done',
  na: 'Not applicable',
};

export const zHardeningPut = z.object({
  checkKey: z.string().min(1).max(60),
  status: z.enum(CHECK_STATUSES),
  notes: zNullableStr(1000),
});

// ---------------------------------------------------------------- certificates and firmware

export const zCertificateCreate = z.object({
  siteId: zId,
  commonName: z.string().trim().min(1).max(255),
  sans: z.array(z.string().trim().min(1).max(255)).max(100).default([]),
  issuer: zNullableStr(255),
  notBefore: zIsoDate.nullish(),
  notAfter: zIsoDate.nullish(),
  fingerprint: zNullableStr(120),
  serviceId: zId.nullish(),
  deviceId: zId.nullish(),
});
export const zCertificateUpdate = toPatch(zCertificateCreate.omit({ siteId: true }));

/** A pasted certificate: public PEM only. */
export const zPemParse = z.object({ pem: z.string().min(20).max(100_000) });

export const zFirmwarePut = z.object({
  /** What's installed (stored on the device). */
  current: zNullableStr(80),
  /** The newest version the vendor offers, entered by hand. */
  latest: zNullableStr(80),
  notes: zNullableStr(1000),
});

// ---------------------------------------------------------------- compliance

export const CONTROL_STATUSES = ['todo', 'pass', 'partial', 'fail', 'na'] as const;
export type ControlStatus = (typeof CONTROL_STATUSES)[number];
export const CONTROL_STATUS_LABELS: Record<ControlStatus, string> = {
  todo: 'To do',
  pass: 'Met',
  partial: 'Partly met',
  fail: 'Not met',
  na: 'Not applicable',
};

/** A user-defined control (any framework name), or notes/status on a built-in manual one. */
export const zControlCreate = z.object({
  siteId: zId,
  framework: z.string().trim().min(1).max(80),
  controlKey: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[A-Za-z0-9._-]+$/, 'Letters, digits, dot, dash and underscore'),
  title: z.string().trim().min(1).max(200),
  description: zNullableStr(2000),
  status: z.enum(CONTROL_STATUSES).default('todo'),
  notes: zNullableStr(2000),
});
export const zControlUpdate = toPatch(
  zControlCreate.omit({ siteId: true, framework: true, controlKey: true }),
);

/** Status and notes on a built-in control (stored as an override row). */
export const zControlStatusPut = z.object({
  status: z.enum(CONTROL_STATUSES),
  notes: zNullableStr(2000),
});

// ---------------------------------------------------------------- MAC allowlist

export const zMacSightingsPost = z.object({
  siteId: zId,
  /** Where the list came from: "manual", "dhcp-leases", later an agent or integration id. */
  source: z.string().trim().min(1).max(60).default('manual'),
  sightings: z
    .array(
      z.object({
        mac: zMac,
        ip: zNullableStr(45),
        hostname: zNullableStr(120),
      }),
    )
    .min(1)
    .max(2000),
});

export const zMacApprove = z.object({ note: zNullableStr(200) });

// ---------------------------------------------------------------- alerts

export const ALERT_STATUSES = ['open', 'acknowledged', 'resolved'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];
export const zAlertPatch = z.object({ status: z.enum(['acknowledged', 'resolved']) });

// ---------------------------------------------------------------- settings

export const zSecuritySettings = z.object({
  /** Raise an alert for any MAC seen on the network that isn't in the inventory or approved. */
  macAllowlist: z.boolean().default(false),
  /** "Mark reviewed" moves an exposure's review date this far ahead. */
  reviewIntervalDays: z.number().int().min(7).max(730).default(180),
  /** Certificates expiring within this many days are flagged. */
  certWarnDays: z.number().int().min(1).max(365).default(30),
});
export type SecuritySettings = z.infer<typeof zSecuritySettings>;
export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = zSecuritySettings.parse({});
