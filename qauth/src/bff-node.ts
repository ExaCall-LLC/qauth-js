/**
 * Plain Node (node:http, Express, Connect): turn a fetch-style handler of the
 * BFF kit into a (req, res) handler.
 *
 *   const bff = createBff({ ... });
 *   const auth = toNodeHandler(bff.handler("/auth"), { origin: "https://portal.example.com" });
 *   http.createServer((req, res) => (req.url?.startsWith("/auth/") ? auth(req, res) : next(req, res)));
 *
 * `origin` is your site's public address: it is never read from the request's
 * Host header, so a forged Host cannot change what the handler thinks its address is.
 */
interface NodeIn extends AsyncIterable<Uint8Array> {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  destroy(err?: Error): unknown;
}
interface NodeOut {
  statusCode: number;
  setHeader(name: string, value: string | string[]): unknown;
  write(chunk: Uint8Array): boolean;
  end(): unknown;
  once(ev: string, fn: () => void): unknown;
  destroyed?: boolean;
}

export function toNodeHandler(handler: (req: Request) => Promise<Response>, o: { origin: string }): (req: NodeIn, res: NodeOut) => Promise<void> {
  const origin = new URL(o.origin).origin;
  return async (nreq, nres) => {
    const ac = new AbortController();
    nres.once("close", () => ac.abort());
    const headers = new Headers();
    for (const [k, v] of Object.entries(nreq.headers)) {
      if (v === undefined) continue;
      for (const x of Array.isArray(v) ? v : [v]) headers.append(k, x);
    }
    const method = (nreq.method ?? "GET").toUpperCase();
    let body: ReadableStream<Uint8Array> | undefined;
    if (method !== "GET" && method !== "HEAD") {
      const it = nreq[Symbol.asyncIterator]();
      body = new ReadableStream<Uint8Array>({
        async pull(c) {
          const r = await it.next();
          if (r.done) c.close();
          else c.enqueue(new Uint8Array(r.value));
        },
        cancel() {
          nreq.destroy();
        },
      });
    }
    let res: Response;
    try {
      const init = { method, headers, body, signal: ac.signal, duplex: "half" } as RequestInit;
      res = await handler(new Request(origin + (nreq.url ?? "/"), init));
    } catch {
      res = new Response(JSON.stringify({ success: false, status: 500, message: "INTERNAL", error: { code: "INTERNAL", message: "Something went wrong." } }), {
        status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }
    nres.statusCode = res.status;
    res.headers.forEach((v, k) => {
      if (k !== "set-cookie") nres.setHeader(k, v);
    });
    const cookies = res.headers.getSetCookie();
    if (cookies.length) nres.setHeader("set-cookie", cookies);
    if (res.body) {
      const reader = res.body.getReader();
      ac.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined));
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || nres.destroyed) break;
          if (!nres.write(value)) await new Promise<void>((ok) => { nres.once("drain", ok); nres.once("close", ok); });
        }
      } catch {
        /* the browser went or the upstream broke: end what we have */
      }
    }
    nres.end();
  };
}
