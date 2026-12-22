/**
 * Thin typed fetch wrapper. Same-origin only (the SPA is served by the API server, or proxied
 * by Vite in dev), so there is never a cross-origin or third-party request.
 */
import { shareToken } from './share';
import { withBase } from './base';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Sent on every request. Through Home Assistant's ingress the browser's Origin is Home Assistant's,
 * so the server checks this instead: another site can't send it without a CORS preflight.
 */
export const CLIENT_HEADER = { 'x-homenet-client': '1' } as const;

type Query = Record<string, string | number | boolean | null | undefined>;

function url(path: string, query?: Query): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v != null && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return withBase(`/api/v1${path}${s ? `?${s}` : ''}`);
}

/**
 * Which version of the plan requests read and write: a plan branch, or main as it was at a past
 * moment (read-only). The server routes on these headers; main needs neither.
 */
let plan: { branch: string | null; asOf: string | null } = { branch: null, asOf: null };
export const setPlanContext = (next: { branch: string | null; asOf: string | null }) => {
  plan = next;
};
export const planContext = () => plan;
function planHeaders(): Record<string, string> {
  const share = shareToken();
  // A share link sees main only, so it never sends branch or timeline headers.
  if (share) return { ...CLIENT_HEADER, 'x-homenet-share': share };
  const h: Record<string, string> = { ...CLIENT_HEADER };
  if (plan.asOf) h['x-homenet-asof'] = plan.asOf;
  else if (plan.branch) h['x-homenet-branch'] = plan.branch;
  return h;
}

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

/** Called when a request never reached the server (no network, or the server is down). */
let onNetworkFailure: () => void = () => {};
export const setNetworkFailureHandler = (fn: () => void) => {
  onNetworkFailure = fn;
};

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url(path, query), {
      method,
      credentials: 'same-origin',
      headers: { ...planHeaders(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    onNetworkFailure();
    throw e;
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (data as { error?: { code: string; message: string; details?: unknown } }).error;
    if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized();
    throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? res.statusText, err?.details);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, query?: Query) => request<T>('GET', path, undefined, query),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  del: <T = void>(path: string) => request<T>('DELETE', path),
  /** Upload a file as the raw body (the server takes application/octet-stream; the real type goes in `mime`). */
  upload: async <T>(path: string, file: File, query: Query): Promise<T> => {
    const res = await fetch(
      url(path, { ...query, filename: file.name, mime: file.type || 'application/octet-stream' }),
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...planHeaders(), 'content-type': 'application/octet-stream' },
        body: file,
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = (data as { error?: { code: string; message: string } }).error;
      if (res.status === 401) onUnauthorized();
      const msg = res.status === 413 ? 'That file is too large' : (err?.message ?? res.statusText);
      throw new ApiError(res.status, err?.code ?? 'error', msg);
    }
    return data as T;
  },
};

/**
 * Fetch a generated file (a PDF) as a Blob, with the plan headers so it reflects the branch or
 * moment on screen. Errors come back as the usual ApiError.
 */
export async function fetchBlob(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  query?: Query,
): Promise<Blob> {
  const res = await fetch(url(path, query), {
    method,
    credentials: 'same-origin',
    headers: { ...planHeaders(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = (data as { error?: { code: string; message: string; details?: unknown } }).error;
    if (res.status === 401) onUnauthorized();
    throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? res.statusText, err?.details);
  }
  return res.blob();
}

/** Save a Blob under a file name (a same-origin blob: URL, so nothing leaves the browser). */
export function saveBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** Human message for an error, including field-level validation details. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'validation' && Array.isArray(e.details)) {
      return e.details
        .map((d: { path: string; message: string }) => `${d.path.replace(/^\//, '') || 'body'}: ${d.message}`)
        .join('; ');
    }
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
