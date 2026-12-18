/** A minimal toast: one-line messages in the corner (extension command results, for now). */
import { useEffect, useState } from 'react';
import { cn } from './utils';

interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'error';
}

const listeners = new Set<(t: Toast) => void>();
let next = 1;

export function toast(message: string, tone: Toast['tone'] = 'info'): void {
  const t = { id: next++, message, tone };
  for (const fn of listeners) fn(t);
}

export function Toaster() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    const add = (t: Toast) => {
      setList((l) => [...l.slice(-3), t]);
      setTimeout(() => setList((l) => l.filter((x) => x.id !== t.id)), 5000);
    };
    listeners.add(add);
    return () => void listeners.delete(add);
  }, []);
  if (!list.length) return null;
  return (
    <div className="fixed right-4 bottom-4 z-50 flex flex-col gap-2" role="status" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.id}
          className={cn(
            'max-w-sm rounded-lg border bg-panel px-4 py-2 text-sm shadow-lg',
            t.tone === 'error' ? 'border-danger/50 text-danger' : 'border-border',
          )}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}
