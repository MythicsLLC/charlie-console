/* Fetch wrapper for the Charlie API.
 *
 * Same-origin only (Vite proxies /api in dev; nginx does in production), so
 * the HttpOnly session cookie rides along automatically. State-changing calls
 * carry the session's CSRF token, which /api/me hands out after sign-in. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/* Where the app is mounted: "" at a domain root, "/charlie" when served under
 * a path (build with CHARLIE_BASE_PATH=/charlie/). Vite supplies BASE_URL. */
export const BASE_PATH = import.meta.env.BASE_URL.replace(/\/$/, '');

/** An app-relative URL ("/api/...") as the browser must request it. */
export const withBase = (path: string): string => `${BASE_PATH}${path}`;

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...init.headers };
  // Files go as multipart (the browser sets the boundary); everything else as JSON.
  const isForm = init.body instanceof FormData;
  if (init.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  if (UNSAFE.has(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const response = await fetch(withBase(path), {
    method,
    headers,
    credentials: 'same-origin',
    body: init.body === undefined ? undefined : isForm ? (init.body as FormData) : JSON.stringify(init.body),
  });

  if (!response.ok) {
    let message = response.statusText || `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === 'string') message = body.detail;
    } catch {
      /* not JSON: keep the status text */
    }
    throw new ApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
