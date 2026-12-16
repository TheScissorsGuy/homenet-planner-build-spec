/**
 * Wi-Fi contracts (§7.4, §6.4): SSIDs, AP radios and the site-wide Wi-Fi settings.
 *
 * Passphrases are never part of these schemas: the guest QR card takes the passphrase in the
 * browser at print time and it never reaches the server (§1 "never store secrets").
 */
import { z } from 'zod';
import { toPatch, zId, zNullableStr } from './common.js';

export const WIFI_BANDS = ['2.4', '5', '6'] as const;
export type WifiBand = (typeof WIFI_BANDS)[number];
export const WIFI_BAND_LABELS: Record<WifiBand, string> = { '2.4': '2.4 GHz', '5': '5 GHz', '6': '6 GHz' };

export const SSID_SECURITY = [
  'open',
  'owe',
  'wpa2',
  'wpa2_wpa3',
  'wpa3',
  'wpa2_enterprise',
  'wpa3_enterprise',
] as const;
export type SsidSecurity = (typeof SSID_SECURITY)[number];
export const SSID_SECURITY_LABELS: Record<SsidSecurity, string> = {
  open: 'Open (no encryption)',
  owe: 'Enhanced Open (OWE)',
  wpa2: 'WPA2-Personal',
  wpa2_wpa3: 'WPA2/WPA3 transition',
  wpa3: 'WPA3-Personal',
  wpa2_enterprise: 'WPA2-Enterprise',
  wpa3_enterprise: 'WPA3-Enterprise',
};

export const REG_DOMAINS = ['us', 'eu'] as const;
export type RegDomain = (typeof REG_DOMAINS)[number];

export const CHANNEL_WIDTHS = [20, 40, 80, 160, 320] as const;
export type ChannelWidth = (typeof CHANNEL_WIDTHS)[number];

export const zSsidCreate = z.object({
  siteId: zId,
  name: z.string().trim().min(1).max(32), // 802.11 SSIDs are at most 32 bytes
  bands: z.array(z.enum(WIFI_BANDS)).min(1).default(['2.4', '5']),
  security: z.enum(SSID_SECURITY).default('wpa3'),
  vlanId: zId.nullish(),
  clientIsolation: z.boolean().default(false),
  hidden: z.boolean().default(false),
  /** APs that broadcast it. */
  apIds: z.array(zId).max(200).default([]),
  notes: zNullableStr(2000),
});
export const zSsidUpdate = toPatch(zSsidCreate.omit({ siteId: true }));

/** One radio of an AP. channel/txPower null = automatic / band default. */
export const zRadio = z.object({
  band: z.enum(WIFI_BANDS),
  enabled: z.boolean().default(true),
  channel: z.number().int().min(1).max(233).nullish(),
  widthMhz: z.union(CHANNEL_WIDTHS.map((w) => z.literal(w))).default(20),
  txPowerDbm: z.number().min(0).max(36).nullish(),
});
export type RadioInput = z.infer<typeof zRadio>;
/** Replace an AP's radios (one per band). */
export const zRadiosPut = z.object({ radios: z.array(zRadio).max(3) });

/** Apply channel proposals (from the channel planner) in one write. */
export const zChannelPlanApply = z.object({
  changes: z
    .array(
      z.object({
        deviceId: zId,
        band: z.enum(WIFI_BANDS),
        channel: z.number().int().min(1).max(233),
        widthMhz: z.union(CHANNEL_WIDTHS.map((w) => z.literal(w))).optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const zWifiSettings = z.object({
  regDomain: z.enum(REG_DOMAINS).default('us'),
  /** Offer DFS channels (52–144) in channel planning. */
  allowDfs: z.boolean().default(false),
  /** Signal a client needs for calls and video; below it a spot counts as weak. */
  targetDbm: z.number().min(-90).max(-40).default(-67),
  /** An AP that hears another at or above this shares airtime with it (CCA threshold). */
  hearDbm: z.number().min(-95).max(-50).default(-82),
  /** Client height above the floor, for the heatmap. */
  clientHeightMm: z.number().int().min(0).max(3000).default(1000),
});
export type WifiSettings = z.infer<typeof zWifiSettings>;
export const DEFAULT_WIFI_SETTINGS: WifiSettings = zWifiSettings.parse({});
