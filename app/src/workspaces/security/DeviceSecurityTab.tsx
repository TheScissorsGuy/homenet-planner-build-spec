/**
 * Device → Security tab: the device's score and why, its hardening checklist, firmware drift,
 * certificates it presents and every exposure that points at it.
 */
import { Link } from '@tanstack/react-router';
import {
  CERT_STATE_LABELS,
  EXPOSURE_STATE_LABELS,
  FIRMWARE_STATE_LABELS,
  type DeviceDetail,
} from '@homenet/shared';
import { useDeviceSecurity } from '@/lib/queries';
import { Badge, Card, CardHeader, Spinner } from '@/components/ui/misc';
import { ErrorBox, KeyValue, Mono } from '@/components/common/common';
import { AdvisoryTable, useAdvisories } from './AdvisoriesPage';
import { Checklist } from './Checklist';
import { CERT_TONE, EXPOSURE_TONE, FIRMWARE_TONE, GradeBadge, ScoreReasons } from './common';

export function DeviceSecurityTab({ detail }: { detail: DeviceDetail }) {
  const q = useDeviceSecurity(detail.device.id);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const s = q.data;
  const fw = s.firmware;
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_minmax(18rem,26rem)]" data-testid="device-security">
      <Card>
        <CardHeader title="Hardening checklist" />
        <div className="px-4 pb-2">
          <Checklist sec={s} />
        </div>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader title="Score" action={<GradeBadge score={s.score} />} />
          <div className="p-4">
            <ScoreReasons score={s.score} />
          </div>
        </Card>
        <Card>
          <CardHeader
            title="Firmware"
            action={
              <Link to="/security/certificates" search={{ tab: 'firmware' }} className="text-xs text-accent">
                Edit
              </Link>
            }
          />
          <div className="p-4">
            {fw ? (
              <KeyValue
                items={[
                  ['Installed', <Mono key="c">{fw.current ?? '—'}</Mono>],
                  ['Latest', <Mono key="l">{fw.latest ?? '—'}</Mono>],
                  [
                    'State',
                    <Badge key="s" tone={FIRMWARE_TONE[fw.state]}>
                      {FIRMWARE_STATE_LABELS[fw.state]}
                    </Badge>,
                  ],
                ]}
              />
            ) : (
              <p className="text-sm text-muted">Not tracked for this kind of device.</p>
            )}
          </div>
        </Card>
        <Card>
          <CardHeader title="Certificates" />
          <div className="p-4 text-sm">
            {s.certificates.length ? (
              <ul className="space-y-1">
                {s.certificates.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2">
                    <span>{c.commonName}</span>
                    <span className="flex items-center gap-2 text-xs text-muted">
                      {c.notAfter}
                      <Badge tone={CERT_TONE[c.state]}>{CERT_STATE_LABELS[c.state]}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">None recorded.</p>
            )}
          </div>
        </Card>
        <Card>
          <CardHeader title="Exposed to the internet" />
          <div className="p-4 text-sm">
            {s.exposures.length ? (
              <ul className="space-y-1">
                {s.exposures.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2">
                    <Mono className="text-xs">{e.label}</Mono>
                    <Badge tone={EXPOSURE_TONE[e.state]}>{EXPOSURE_STATE_LABELS[e.state]}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">Nothing.</p>
            )}
            <Link
              to="/security/access-paths"
              search={{ device: s.deviceId }}
              className="mt-2 inline-block text-xs text-accent"
            >
              Who can reach {s.name}?
            </Link>
          </div>
        </Card>
      </div>
      <DeviceAdvisories deviceId={detail.device.id} siteId={detail.device.siteId} />
    </div>
  );
}

/** Advisories that hit this device; only shown when there are some. */
function DeviceAdvisories({ deviceId, siteId }: { deviceId: string; siteId: string }) {
  const q = useAdvisories(siteId, deviceId);
  const rows = q.data?.rows ?? [];
  if (!rows.length) return null;
  return (
    <Card className="lg:col-span-2" data-testid="device-advisories">
      <CardHeader
        title={`Security advisories (${rows.filter((r) => r.status !== 'dismissed').length})`}
        action={
          <Link to="/security/advisories" search={{ device: deviceId }} className="text-xs text-accent">
            All advisories
          </Link>
        }
      />
      <AdvisoryTable rows={rows} compact />
    </Card>
  );
}
