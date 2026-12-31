/**
 * Extensions in the app (§16). Each enabled extension's pages, device tabs, widgets, commands and
 * map overlays are registered into the same registries as the built-ins, under the extension's id
 * as `source`, and taken out again when it's disabled or removed.
 *
 * Extension UI never runs in the app's own page: it runs in sandboxed iframes (opaque origin, a
 * CSP with no network access) and reaches the plan only through the postMessage bridge below,
 * which forwards to the server, where the extension's approved permissions are checked.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Puzzle } from 'lucide-react';
import {
  zUiMessage,
  type AppToUi,
  type ExtensionHighlight,
  type ExtensionInfo,
  type ExtensionUiContext,
  roundCoord,
} from '@homenet/shared';
import { api, errorMessage, planContext } from './api';
import { useApp, useSiteId } from './app-state';
import { onPlanChange } from './live';
import { registries, type MapOverlayProps } from './registry';
import { toast } from './toast';
import { Button } from '@/components/ui/button';
import { withBase } from '@/lib/base';

export const useExtensions = (enabled = true) =>
  useQuery({ queryKey: ['extensions'], queryFn: () => api.get<ExtensionInfo[]>('/extensions'), enabled });

type FrameKind = ExtensionUiContext['kind'];

/** A path inside the app (no other origin, no scheme). */
const safePath = (p: unknown): string | null =>
  typeof p === 'string' && /^\/(?!\/)[A-Za-z0-9/_\-.?=&%]*$/.test(p) ? p : null;

export function ExtensionFrame({
  ext,
  contributionId,
  entry,
  kind,
  deviceId = null,
  height = 480,
}: {
  ext: ExtensionInfo;
  contributionId: string;
  entry: string;
  kind: FrameKind;
  deviceId?: string | null;
  height?: number;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const app = useApp();
  const siteId = useSiteId();
  const navigate = useNavigate();
  const [h, setH] = useState(height);
  const plan = planContext();
  const context: ExtensionUiContext = {
    extensionId: ext.id,
    contributionId,
    kind,
    siteId,
    deviceId,
    branch: plan.branch ?? null,
    asOf: plan.asOf ?? null,
    theme: app.display?.theme === 'light' ? 'light' : 'dark',
    units: app.units,
    settings: ext.settings,
    permissions: ext.grantedPermissions,
  };
  const ctxJson = JSON.stringify(context);
  const ctxRef = useRef(context);
  ctxRef.current = context;

  const post = (msg: AppToUi) => ref.current?.contentWindow?.postMessage(msg, '*');

  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      // Only messages from this frame; its origin is opaque ("null"), so check the window.
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const parsed = zUiMessage.safeParse(e.data);
      if (!parsed.success) return;
      const m = parsed.data;
      if (m.type === 'ready') return post({ homenet: 1, type: 'context', context: ctxRef.current });
      try {
        let value: unknown = null;
        if (m.method === 'navigate') {
          const to = safePath(m.params);
          if (!to) throw new Error('navigate takes an app path such as "/network/ip-plan"');
          const u = new URL(to, location.origin);
          void navigate({ to: u.pathname, search: Object.fromEntries(u.searchParams) as never });
        } else if (m.method === 'resize') {
          const n = Number((m.params as { height?: unknown } | undefined)?.height);
          if (Number.isFinite(n)) setH(Math.max(60, Math.min(4000, Math.round(n))));
        } else if (m.method === 'location.get') {
          if (!ctxRef.current.permissions.includes('location'))
            throw new Error('This extension was not given the "location" permission');
          value = await browserLocation();
        } else {
          const r = await api.post<{ value: unknown }>(`/extensions/${encodeURIComponent(ext.id)}/ui`, {
            method: m.method,
            params: m.params,
            siteId: ctxRef.current.siteId,
          });
          value = r.value;
        }
        post({ homenet: 1, type: 'result', id: m.id, ok: true, value });
      } catch (err) {
        post({ homenet: 1, type: 'result', id: m.id, ok: false, error: errorMessage(err) });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [ext.id, navigate]);

  // Context changes (site, theme, units, settings) and plan changes reach the frame as they happen.
  useEffect(() => post({ homenet: 1, type: 'context', context: ctxRef.current }), [ctxJson]);
  useEffect(() => onPlanChange(() => post({ homenet: 1, type: 'changed' })), []);

  return (
    <iframe
      ref={ref}
      title={`${ext.name}: ${contributionId}`}
      data-testid={`ext-frame-${ext.id}-${contributionId}`}
      // allow-scripts only: no same-origin, so the frame can't read the app's cookies or storage.
      sandbox="allow-scripts"
      src={withBase(`/ext/${encodeURIComponent(ext.id)}/${entry}?v=${ext.revision}`)}
      referrerPolicy="no-referrer"
      className="w-full rounded-lg border border-border bg-panel"
      style={{ height: h }}
    />
  );
}

/**
 * The browser's position for a frame with the location permission, rounded to about 110 m. The
 * frame itself can't ask: it's sandboxed without geolocation. Browsers share a position only in a
 * secure context (HTTPS, or localhost).
 */
function browserLocation(): Promise<{ lat: number; lng: number; accuracyM: number }> {
  if (!window.isSecureContext || !('geolocation' in navigator))
    return Promise.reject(
      new Error(
        'The browser shares your location only when the app is opened over HTTPS or on localhost. Type a ZIP code or town instead.',
      ),
    );
  return new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          lat: roundCoord(p.coords.latitude),
          lng: roundCoord(p.coords.longitude),
          accuracyM: Math.max(110, Math.round(p.coords.accuracy)),
        }),
      (e) =>
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? 'Location is blocked for this site in the browser. Allow it, or type a ZIP code or town.'
              : "Couldn't get your location. Type a ZIP code or town instead.",
          ),
        ),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 5 * 60_000 },
    ),
  );
}

/** An overlay computed by the extension's backend: a button that asks it, then shows the result. */
function extensionOverlay(ext: ExtensionInfo, overlayId: string, description: string) {
  return function ExtensionOverlay({ siteId, view, setHighlight }: MapOverlayProps) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const run = async () => {
      setBusy(true);
      setError(null);
      try {
        const h = await api.post<ExtensionHighlight>(
          `/extensions/${encodeURIComponent(ext.id)}/overlays/${overlayId}`,
          { siteId, view },
        );
        setHighlight(h);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setBusy(false);
      }
    };
    // Shown as soon as it's picked, and again when the view changes.
    useEffect(() => {
      void run();
      return () => setHighlight(null);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [siteId, view]);
    return (
      <div className="space-y-2 text-xs text-muted">
        <p>{description || `From ${ext.name}.`}</p>
        <Button size="sm" variant="secondary" onClick={() => void run()} disabled={busy}>
          Refresh
        </Button>
        {error ? <p className="text-danger">{error}</p> : null}
      </div>
    );
  };
}

const registered = new Map<string, string>();

/** Bring the registries in line with the list: (re-)register changed extensions, drop removed ones. */
export function syncExtensions(list: ExtensionInfo[]): void {
  const live = list.filter((e) => e.state === 'enabled' && e.manifest);
  const want = new Map(
    live.map((e) => [e.id, `${e.revision}|${JSON.stringify(e.settings)}|${JSON.stringify(e.manifest)}`]),
  );
  const all = Object.values(registries);
  for (const [id, sig] of registered) {
    if (want.get(id) === sig) continue;
    for (const r of all) r.unregisterSource(id);
    registered.delete(id);
  }
  for (const ext of live) {
    if (registered.has(ext.id)) continue;
    registerExtension(ext);
    registered.set(ext.id, want.get(ext.id)!);
  }
}

const slugOf = (extId: string, id: string) => `${extId.replace(/\./g, '-')}-${id}`;

function registerExtension(ext: ExtensionInfo): void {
  const m = ext.manifest!;
  const c = m.contributes;
  const source = ext.id;
  c.pages.forEach((p, i) =>
    registries.pages.register({
      id: `ext:${ext.id}:${p.id}`,
      source,
      order: 900 + i,
      workspace: p.workspace,
      slug: slugOf(ext.id, p.id),
      label: p.label,
      icon: Puzzle,
      description: p.description ?? `From ${ext.name}`,
      keywords: [ext.name.toLowerCase(), 'extension'],
      component: function ExtensionPage() {
        return (
          <div>
            <h1 className="mb-1 text-lg font-semibold">{p.label}</h1>
            <p className="mb-4 text-sm text-muted">{p.description ?? `From the ${ext.name} extension`}</p>
            <ExtensionFrame ext={ext} contributionId={p.id} entry={p.entry} kind="page" height={640} />
          </div>
        );
      },
    }),
  );
  c.deviceTabs.forEach((t, i) =>
    registries.deviceTabs.register({
      id: `ext:${ext.id}:${t.id}`,
      source,
      order: 900 + i,
      label: t.label,
      deviceTypes: t.deviceTypes,
      component: ({ detail }) => (
        <ExtensionFrame
          ext={ext}
          contributionId={t.id}
          entry={t.entry}
          kind="deviceTab"
          deviceId={detail.device.id}
        />
      ),
    }),
  );
  c.widgets.forEach((w, i) =>
    registries.widgets.register({
      id: `ext:${ext.id}:${w.id}`,
      source,
      order: 900 + i,
      title: w.title,
      span: w.span,
      component: () => (
        <ExtensionFrame ext={ext} contributionId={w.id} entry={w.entry} kind="widget" height={w.height} />
      ),
    }),
  );
  c.commands.forEach((cmd, i) =>
    registries.commands.register({
      id: `ext:${ext.id}:${cmd.id}`,
      source,
      order: 900 + i,
      group: cmd.group,
      label: cmd.label,
      icon: Puzzle,
      keywords: [...cmd.keywords, ext.name.toLowerCase()],
      run: (ctx) => {
        if (cmd.navigate) return ctx.navigate(cmd.navigate);
        void api
          .post<{ message?: string; navigate?: string }>(
            `/extensions/${encodeURIComponent(ext.id)}/commands/${cmd.id}`,
            { siteId: ctx.siteId },
          )
          .then((r) => {
            if (r.message) toast(r.message);
            const to = safePath(r.navigate);
            if (to) ctx.navigate(to);
          })
          .catch((e) => toast(errorMessage(e), 'error'));
      },
    }),
  );
  c.mapOverlays.forEach((o, i) =>
    registries.mapOverlays.register({
      id: `ext:${ext.id}:${o.id}`,
      source,
      order: 900 + i,
      label: o.label,
      icon: Puzzle,
      description: o.description || `From ${ext.name}`,
      component: extensionOverlay(ext, o.id, o.description),
    }),
  );
}

/** Mounted once in the shell: keeps the registries in step with the server's list. */
export function ExtensionsHost() {
  const q = useExtensions();
  useEffect(() => {
    if (q.data) syncExtensions(q.data);
  }, [q.data]);
  return null;
}
