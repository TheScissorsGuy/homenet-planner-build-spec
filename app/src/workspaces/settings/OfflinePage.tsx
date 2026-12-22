/**
 * Settings › Offline & Install: put the app on a phone's home screen and keep a copy of the
 * device, rack and patch-panel pages on this device for when there's no connection.
 */
import { CloudOff, Download, RefreshCw, Smartphone } from 'lucide-react';
import { useApp } from '@/lib/app-state';
import { installApp, setOfflineEnabled, syncOffline, useOffline } from '@/lib/offline';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardHeader } from '@/components/ui/misc';
import { ErrorBox, KeyValue, PageHeader } from '@/components/common/common';

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : null);

export default function OfflinePage() {
  const app = useApp();
  const o = useOffline();
  const onMain = !app.branch && !app.asOf;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Offline & Install"
        icon={CloudOff}
        description="Install the app on a phone and keep the device, rack and port pages readable with no connection: in a basement with no signal, or when the network you're fixing is the one that's down."
      />

      <Card data-testid="offline-copy">
        <CardHeader
          title="Offline copy on this device"
          action={o.online ? <Badge tone="ok">Online</Badge> : <Badge tone="warn">Offline</Badge>}
        />
        <div className="space-y-3 p-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={o.enabled}
              disabled={!!app.share}
              onChange={(e) => void setOfflineEnabled(e.target.checked)}
            />
            Keep a copy on this device
          </label>
          <p className="text-muted">
            Saves every device (with its ports, IPs and connections), rack and patch panel of the open site,
            and the rooms they're in, in this browser. It updates while you use the app. Turning this off or
            logging out deletes the copy. Pages read from the copy are read-only. On by default once the app
            is installed.
          </p>
          {o.enabled ? (
            <>
              {o.copy ? (
                <KeyValue
                  items={[
                    ['Saved', when(o.copy.savedAt)],
                    ['Last full update', when(o.copy.syncedAt) ?? 'Not yet'],
                    [
                      'Holds',
                      `${o.copy.counts.devices} devices, ${o.copy.counts.racks} racks, ${o.copy.counts.panels} patch panels`,
                    ],
                  ]}
                />
              ) : (
                <p className="text-muted">Nothing saved on this device yet.</p>
              )}
              {!onMain ? (
                <p className="text-warn">
                  The copy is of main. Switch back to main (and the present) to update it.
                </p>
              ) : null}
              <ErrorBox error={o.error} />
              <Button
                variant="secondary"
                disabled={!o.online || o.syncing || !onMain || !app.site}
                onClick={() => app.site && void syncOffline(app.site.id)}
              >
                <RefreshCw className={o.syncing ? 'animate-spin' : undefined} />
                {o.syncing ? 'Updating…' : 'Update copy now'}
              </Button>
            </>
          ) : null}
        </div>
      </Card>

      <Card data-testid="offline-install">
        <CardHeader title="Install on a phone or tablet" />
        <div className="space-y-3 p-4 text-sm">
          {o.installed ? (
            <p>
              <Badge tone="ok">Installed</Badge> This is the installed app.
            </p>
          ) : o.canInstall ? (
            <Button onClick={() => void installApp()}>
              <Download /> Install HomeNet Planner
            </Button>
          ) : ios ? (
            <p>
              In Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
            </p>
          ) : (
            <p className="text-muted">
              Use your browser's menu: <strong>Install app</strong> or <strong>Add to Home screen</strong>.
            </p>
          )}
          {!o.secure ? (
            <p className="flex items-start gap-2 text-warn">
              <Smartphone className="mt-0.5 size-4 shrink-0" />
              <span>
                This page isn't served over HTTPS, so the browser won't install it or open it without a
                connection (the saved data still loads once the page does). Put HomeNet behind a reverse proxy
                with a certificate (Caddy, Traefik, Nginx Proxy Manager) and set{' '}
                <code>COOKIE_SECURE=true</code>.
              </span>
            </p>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
