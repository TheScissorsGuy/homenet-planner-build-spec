/**
 * Where the desktop window may go and what it may load. HomeNet is local-first, so the window only
 * talks to the HomeNet server it started; links to anywhere else open in the default browser.
 */

/** The custom scheme for buttons on the desktop's own pages (the start-up and error page). */
export const COMMAND_SCHEME = 'homenet-desktop:';

export type Navigation =
  | { kind: 'app' }
  | { kind: 'external'; url: string }
  | { kind: 'command'; command: string }
  | { kind: 'block' };

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** What to do with a link or redirect to `target` while the window shows HomeNet at `origin`. */
export function classifyNavigation(target: string, origin: string | undefined): Navigation {
  const u = parse(target);
  if (!u) return { kind: 'block' };
  if (u.protocol === COMMAND_SCHEME) return { kind: 'command', command: u.hostname || u.pathname };
  if (origin && u.origin === origin) return { kind: 'app' };
  if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:')
    return { kind: 'external', url: u.href };
  return { kind: 'block' };
}

/**
 * Whether the window may make a network request: only to the HomeNet server, over HTTP or its
 * websocket. Anything else (an image from the internet in a note, say) is cancelled, as the server's
 * own outbound guard does for the server.
 */
export function allowRequest(url: string, origin: string | undefined): boolean {
  if (!origin) return false;
  const u = parse(url);
  const o = parse(origin);
  if (!u || !o) return false;
  if (u.protocol !== 'http:' && u.protocol !== 'ws:') return false;
  return u.host === o.host;
}

/** The address the window uses: 127.0.0.1 rather than localhost, which can resolve to IPv6 first. */
export function windowUrl(serverUrl: string): string {
  const u = new URL(serverUrl);
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
  return u.href;
}

export interface Bounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

/** A saved window position, kept only if it's still on one of the screens (a monitor may be gone). */
export function restoreBounds(
  saved: Partial<Bounds> | undefined,
  screens: { x: number; y: number; width: number; height: number }[],
  fallback: Bounds,
): Bounds {
  if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') return fallback;
  const width = Math.max(900, saved.width);
  const height = Math.max(600, saved.height);
  if (typeof saved.x !== 'number' || typeof saved.y !== 'number') return { width, height };
  const { x, y } = saved;
  // At least the top-left 100×50 (the title bar) must be on a screen, so the window can be dragged.
  const visible = screens.some(
    (s) => x + 100 > s.x && x < s.x + s.width - 100 && y >= s.y && y < s.y + s.height - 50,
  );
  return visible ? { x, y, width, height } : { width, height };
}
