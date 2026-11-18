/* Fetch wrapper for the Charlie API.
 *
 * Same-origin only (Vite proxies /api in dev; nginx does in production), so
 * the HttpOnly session cookie rides along automatically. State-changing calls
 * carry the session's CSRF token, which /api/me hands out after sign-in. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The answer's body as sent, where it was JSON: some refusals carry more
     * than `detail` (a failed model try carries the answer to draw). */
    readonly body: unknown = undefined,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Every failed call, in the browser's console as well as wherever the page
 * shows it: the method, the path, the status and the server's reason, with
 * the body alongside to expand. The network tab has the request; this is
 * the line that says which one to look at. */
function report(method: string, path: string, status: number | string, message: string, body?: unknown): void {
  console.error(`[Charlie] ${method} ${path} failed (${status}): ${message}`, ...(body === undefined ? [] : [body]));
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

/** FastAPI's 422 body as a sentence, naming the fields it rejected and why:
 * "catalogPath: String should have at most 500 characters". Without this a
 * rejected field reads as "Unprocessable Content", which says nothing. */
function fieldErrors(detail: unknown[]): string {
  return detail
    .map((item) => {
      const { loc, msg } = (item ?? {}) as { loc?: unknown[]; msg?: unknown };
      if (typeof msg !== 'string') return '';
      const field = Array.isArray(loc) ? loc.filter((p) => p !== 'body').join('.') : '';
      return field ? `${field}: ${msg}` : msg;
    })
    .filter(Boolean)
    .join('; ');
}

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

  let response: Response;
  try {
    response = await fetch(withBase(path), {
      method,
      headers,
      credentials: 'same-origin',
      body: init.body === undefined ? undefined : isForm ? (init.body as FormData) : JSON.stringify(init.body),
    });
  } catch (err) {
    // No answer at all: offline, or the server is down.
    report(method, path, 'no response', err instanceof Error ? err.message : String(err));
    throw err;
  }

  if (!response.ok) {
    let message = response.statusText || `Request failed (${response.status})`;
    let body: { detail?: unknown } | undefined;
    try {
      body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === 'string') message = body.detail;
      // FastAPI answers a rejected body with one entry per field.
      else if (Array.isArray(body.detail)) message = fieldErrors(body.detail) || message;
    } catch {
      /* not JSON: keep the status text */
    }
    report(method, path, response.status, message, body);
    throw new ApiError(response.status, message, body);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
