/**
 * How the screens reach qAuth: through YOUR backend's proxy (qauthProxy
 * from @isdlc.ai/qauth, mounted e.g. at /qauth). Same-site requests with
 * your session cookie; every change carries "x-qauth-request: 1".
 */
export class ScreenError extends Error {
  readonly status: number;
  readonly code: string;
  /** What came with the refusal (e.g. the sessions to choose from at a SESSION_LIMIT). */
  readonly data?: unknown;
  /** Seconds to wait before asking again (qAuth's Retry-After on a 429), when it said. */
  readonly retryAfter?: number;
  constructor(status: number, code: string, message: string, data?: unknown, retryAfter?: number) {
    super(message);
    this.name = "ScreenError";
    this.status = status;
    this.code = code;
    this.data = data;
    this.retryAfter = retryAfter;
  }
}

export interface Transport {
  get<T>(path: string): Promise<T>;
  /** Like get, with the envelope's `meta` beside `data` (e.g. RecordAccess's `meta.giving`). Optional: without it the screens go without meta. */
  getWithMeta?<T>(path: string): Promise<{ data: T; meta?: Record<string, unknown> }>;
  send<T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T>;
  /**
   * A stream (the session's events, instant sign-out): the raw answer, read
   * as it comes; stopped by the signal. Optional: without it the screens
   * check by polling.
   */
  stream?(path: string, signal: AbortSignal): Promise<Response>;
}

/** language: what qAuth should write its own texts in ("en", "ar"); left out, the browser's. */
export function createTransport(basePath = "/qauth", f: typeof fetch = (...a) => fetch(...a), language?: string): Transport {
  const base = basePath.replace(/\/+$/, "");
  async function callEnv<T>(method: string, path: string, body?: unknown): Promise<{ data: T; meta?: Record<string, unknown> }> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (language) headers["accept-language"] = language;
    if (method !== "GET") headers["x-qauth-request"] = "1";
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await f(base + path, { method, headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) });
    // "Done, nothing to say" (e.g. declining a handover): no body to read
    if (res.status === 204 || res.status === 205) return { data: undefined as T };
    let env: { success?: boolean; data?: unknown; meta?: Record<string, unknown>; error?: { code?: string; message?: string } } = {};
    try {
      env = await res.json();
    } catch {
      throw new ScreenError(res.status, "BAD_RESPONSE", `HTTP ${res.status}`);
    }
    if (!res.ok || env.success === false) {
      const wait = Number(res.headers?.get?.("retry-after"));
      throw new ScreenError(res.status, env.error?.code ?? "ERROR", env.error?.message ?? `HTTP ${res.status}`, env.data ?? undefined, Number.isFinite(wait) && wait > 0 ? wait : undefined);
    }
    return { data: env.data as T, meta: env.meta };
  }
  const call = async <T,>(method: string, path: string, body?: unknown): Promise<T> => (await callEnv<T>(method, path, body)).data;
  return {
    get: (p) => call("GET", p),
    getWithMeta: (p) => callEnv("GET", p),
    send: (m, p, b) => call(m, p, b),
    stream: (p, signal) => f(base + p, { method: "GET", headers: { accept: "text/event-stream" }, credentials: "same-origin", signal }),
  };
}
