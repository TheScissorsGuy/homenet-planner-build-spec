import type { ComponentProps, ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

export function Card({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('rounded-lg border border-border bg-panel', className)} {...props} />;
}

export function CardHeader({
  title,
  action,
  className,
}: {
  title: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn('flex items-center justify-between gap-2 border-b border-border px-4 py-2.5', className)}
    >
      <h3 className="text-sm font-semibold">{title}</h3>
      {action}
    </div>
  );
}

const badge = cva(
  'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium leading-none',
  {
    variants: {
      tone: {
        neutral: 'bg-panel-2 text-muted border border-border',
        ok: 'bg-ok/15 text-ok',
        warn: 'bg-warn/15 text-warn',
        danger: 'bg-danger/15 text-danger',
        info: 'bg-info/15 text-info',
        accent: 'bg-accent/15 text-accent',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export function Badge({ className, tone, ...props }: ComponentProps<'span'> & VariantProps<typeof badge>) {
  return <span className={cn(badge({ tone }), className)} {...props} />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">
      {children}
    </kbd>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={cn(
        'inline-block size-4 animate-spin rounded-full border-2 border-muted/40 border-t-accent',
        className,
      )}
    />
  );
}

/** Minimal table primitives with consistent density. */
export const Table = ({ className, ...p }: ComponentProps<'table'>) => (
  <table className={cn('w-full border-collapse text-sm', className)} {...p} />
);
export const Th = ({ className, ...p }: ComponentProps<'th'>) => (
  <th
    className={cn(
      'border-b border-border px-3 py-2 text-left text-xs font-medium whitespace-nowrap text-muted',
      className,
    )}
    {...p}
  />
);
export const Td = ({ className, ...p }: ComponentProps<'td'>) => (
  <td className={cn('border-b border-border/60 px-3 py-2 align-middle', className)} {...p} />
);
