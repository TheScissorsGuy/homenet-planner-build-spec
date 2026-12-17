/** Small pieces the Security pages share: grade badges, score reasons, state tones. */
import type {
  CertState,
  CheckStatus,
  ControlStatus,
  ExposureState,
  FirmwareState,
  Score,
} from '@homenet/shared';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { RefLink } from '@/workspaces/network/common';

type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

export const EXPOSURE_TONE: Record<ExposureState, Tone> = {
  ok: 'ok',
  due: 'warn',
  overdue: 'danger',
  incomplete: 'warn',
  disabled: 'neutral',
};
export const CERT_TONE: Record<CertState, Tone> = {
  unknown: 'neutral',
  valid: 'ok',
  expiring: 'warn',
  expired: 'danger',
};
export const FIRMWARE_TONE: Record<FirmwareState, Tone> = {
  unknown: 'neutral',
  current: 'ok',
  outdated: 'warn',
};
export const CHECK_TONE: Record<CheckStatus, Tone> = {
  todo: 'neutral',
  pass: 'ok',
  fail: 'danger',
  na: 'info',
};
export const CONTROL_TONE: Record<ControlStatus, Tone> = {
  todo: 'neutral',
  pass: 'ok',
  partial: 'warn',
  fail: 'danger',
  na: 'info',
};

const gradeTone = (g: Score['grade']): Tone =>
  g === 'A' ? 'ok' : g === 'B' || g === 'C' ? 'warn' : 'danger';

/** "B 84" — or a dash when nothing applies. */
export function GradeBadge({ score, className }: { score: Score | null; className?: string }) {
  if (!score) return <span className="text-muted">—</span>;
  return (
    <Badge
      tone={gradeTone(score.grade)}
      className={cn('tabular-nums', className)}
      title={`${score.score}/100`}
    >
      {score.grade} {score.score}
    </Badge>
  );
}

/** The points lost and why, largest first, each linking to where you'd fix it. */
export function ScoreReasons({ score, limit }: { score: Score | null; limit?: number }) {
  if (!score) return <p className="text-sm text-muted">No checks apply.</p>;
  if (!score.reasons.length) return <p className="text-sm text-ok">Nothing taken off.</p>;
  const reasons = limit ? score.reasons.slice(0, limit) : score.reasons;
  return (
    <ul className="space-y-1 text-sm">
      {reasons.map((r, i) => (
        <li key={i} className="flex items-baseline gap-2">
          <span className="w-8 shrink-0 text-right font-mono text-xs text-danger tabular-nums">
            −{r.points}
          </span>
          <RefLink url={r.href ?? null} className="hover:text-accent">
            {r.text}
          </RefLink>
        </li>
      ))}
      {limit && score.reasons.length > limit ? (
        <li className="pl-10 text-xs text-muted">and {score.reasons.length - limit} more</li>
      ) : null}
    </ul>
  );
}
