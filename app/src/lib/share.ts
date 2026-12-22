/**
 * Share mode (Phase 17): a read-only share link opens the app with `?share=<token>`. The token is
 * kept for this tab only (sessionStorage) and sent as `x-homenet-share` on every API call; the
 * server lets it read only what the link covers, on main.
 */
import { withBase } from './base';
const KEY = 'hn.share';

/** Pick up `?share=` from the address (and drop it from the visible URL). Call once at start-up. */
export function initShare(): void {
  const url = new URL(window.location.href);
  const token = url.searchParams.get('share');
  if (!token) return;
  sessionStorage.setItem(KEY, token);
  url.searchParams.delete('share');
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

export const shareToken = (): string | null => sessionStorage.getItem(KEY);

/** Leave the shared view and go back to the normal app (login if needed). */
export function leaveShare(): void {
  sessionStorage.removeItem(KEY);
  window.location.assign(withBase('/'));
}
