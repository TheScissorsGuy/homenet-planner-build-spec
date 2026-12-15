import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback } from 'react';

export type UrlState = Record<string, string | number | undefined>;

/**
 * Page state (filters, sort, selected tab, dialogs) lives in the URL query string so views are
 * shareable and survive reloads, and saved views are just a stored copy of it.
 */
export function useUrlState(): [UrlState, (patch: UrlState, replace?: boolean) => void] {
  const search = useSearch({ strict: false }) as UrlState;
  const navigate = useNavigate();
  const set = useCallback(
    (patch: UrlState, replace = true) => {
      void navigate({
        to: '.',
        replace,
        search: ((prev: UrlState) => {
          const next: UrlState = { ...prev, ...patch };
          for (const k of Object.keys(next)) if (next[k] === '' || next[k] == null) delete next[k];
          return next;
        }) as never,
      });
    },
    [navigate],
  );
  return [search, set];
}
