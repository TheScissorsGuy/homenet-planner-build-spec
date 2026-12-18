/**
 * Alert delivery beyond the bell: ntfy, Gotify, a webhook and SMTP. All off by default; turning a
 * channel on and giving it a URL or host is the opt-in for that one destination (it may be on the
 * internet, e.g. ntfy.sh, which is why these calls skip the LAN-only guard for the configured host
 * alone). Tokens and passwords are never stored: a channel names an environment variable to read.
 */
import nodemailer from 'nodemailer';
import { zNotifySettings, type NotifySettings } from '@homenet/shared';
import type { Db } from '../db/client.js';
import { getSetting } from '../modules/misc.js';
import { unguardedFetch } from '../core/net-guard.js';

export interface Notice {
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
  state: 'raised' | 'resolved';
  source: string;
  siteName: string | null;
  url: string | null;
  at: string;
}

const RANK = { info: 0, warning: 1, error: 2 } as const;

export function notifySettings(db: Db): NotifySettings {
  return zNotifySettings.parse(getSetting(db, 'global', 'notifications') ?? {});
}

const envToken = (name: string, env: NodeJS.ProcessEnv) => (name ? (env[name] ?? '') : '');

function httpUrl(u: string): URL {
  const url = new URL(u);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('Use an http:// or https:// URL');
  return url;
}

async function post(url: string, init: RequestInit): Promise<void> {
  const ctl = AbortSignal.timeout(10_000);
  const res = await unguardedFetch(httpUrl(url), { ...init, signal: ctl, redirect: 'error' });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
}

/** Send one notice to every enabled channel. Returns per-channel errors (empty = all delivered). */
export async function deliver(
  cfg: NotifySettings,
  n: Notice,
  env: NodeJS.ProcessEnv = process.env,
  opts: { force?: boolean } = {},
): Promise<Record<string, string>> {
  if (!opts.force) {
    if (RANK[n.severity] < RANK[cfg.minSeverity]) return {};
    if (n.state === 'resolved' && !cfg.resolved) return {};
  }
  const title = `${n.state === 'resolved' ? 'Resolved: ' : ''}${n.title}`;
  const body = [n.message, n.siteName ? `Site: ${n.siteName}` : null, n.url].filter(Boolean).join('\n');
  const errors: Record<string, string> = {};
  const jobs: Array<[string, () => Promise<void>]> = [];
  if (cfg.ntfy.enabled && cfg.ntfy.url) {
    const token = envToken(cfg.ntfy.tokenEnv, env);
    jobs.push([
      'ntfy',
      () =>
        post(cfg.ntfy.url, {
          method: 'POST',
          body,
          headers: {
            Title: title.replace(/[^\x20-\x7e]/g, '?'),
            Priority:
              n.state === 'resolved'
                ? '2'
                : n.severity === 'error'
                  ? '5'
                  : n.severity === 'warning'
                    ? '4'
                    : '3',
            Tags:
              n.state === 'resolved'
                ? 'white_check_mark'
                : n.severity === 'error'
                  ? 'rotating_light'
                  : 'warning',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        }),
    ]);
  }
  if (cfg.gotify.enabled && cfg.gotify.url) {
    const token = envToken(cfg.gotify.tokenEnv, env);
    jobs.push([
      'gotify',
      () =>
        post(`${cfg.gotify.url.replace(/\/$/, '')}/message`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(token ? { 'X-Gotify-Key': token } : {}) },
          body: JSON.stringify({
            title,
            message: body,
            priority:
              n.state === 'resolved' ? 2 : n.severity === 'error' ? 8 : n.severity === 'warning' ? 5 : 3,
          }),
        }),
    ]);
  }
  if (cfg.webhook.enabled && cfg.webhook.url) {
    const token = envToken(cfg.webhook.tokenEnv, env);
    jobs.push([
      'webhook',
      () =>
        post(cfg.webhook.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ event: `alert.${n.state}`, ...n }),
        }),
    ]);
  }
  if (cfg.smtp.enabled && cfg.smtp.host && cfg.smtp.to) {
    const pass = envToken(cfg.smtp.passwordEnv, env);
    jobs.push([
      'smtp',
      async () => {
        const t = nodemailer.createTransport({
          host: cfg.smtp.host,
          port: cfg.smtp.port,
          secure: cfg.smtp.secure,
          auth: cfg.smtp.username ? { user: cfg.smtp.username, pass } : undefined,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
        });
        await t.sendMail({
          from: cfg.smtp.from || `HomeNet <homenet@${cfg.smtp.host}>`,
          to: cfg.smtp.to,
          subject: `[HomeNet] ${title}`,
          text: body,
        });
      },
    ]);
  }
  await Promise.all(
    jobs.map(async ([name, fn]) => {
      try {
        await fn();
      } catch (e) {
        errors[name] = (e as Error).message;
      }
    }),
  );
  return errors;
}

export function enabledChannels(cfg: NotifySettings): string[] {
  return (['ntfy', 'gotify', 'webhook', 'smtp'] as const).filter((k) => cfg[k].enabled);
}
