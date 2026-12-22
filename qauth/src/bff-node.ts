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
 *
 * An answer is ended normally only when all of it was sent. If the upstream
 * breaks mid-stream the connection is broken (reset when the answer is neither
 * chunked nor of a stated length, as for HTTP/1.0), so whatever reads from this
 * handler can tell. Over HTTP/1.0 that is not possible on a Unix socket or on a
 * TLS connection this server terminates: there a cut answer closes like a whole
 * one. Headers go out before the body's first byte. The returned promise never
 * rejects.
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
  removeListener(ev: string, fn: () => void): unknown;
  removeHeader(name: string): unknown;
  getHeader(name: string): unknown;
  flushHeaders?(): unknown;
  destroy(): unknown;
  destroyed?: boolean;
  headersSent?: boolean;
  chunkedEncoding?: boolean;
  socket?: { resetAndDestroy?(): unknown } | null;
}

const failure = () => new Response(JSON.stringify({ success: false, status: 500, message: "INTERNAL", error: { code: "INTERNAL", message: "Something went wrong." } }), {
  status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

function setHead(nres: NodeOut, res: Response): void {
  nres.statusCode = res.status;
  res.headers.forEach((v, k) => {
    if (k !== "set-cookie") nres.setHeader(k, v);
  });
  const cookies = res.headers.getSetCookie();
  if (cookies.length) nres.setHeader("set-cookie", cookies);
}

/**
 * Break the connection so that a part of an answer can't be taken for all of it. A chunked or length-delimited
 * answer is visibly cut when the connection closes; any other one (HTTP/1.0) ends by closing, so it is reset.
 */
function breakOff(nres: NodeOut): void {
  // before the headers are sent there is no part of an answer to mistake
  if (nres.headersSent && nres.chunkedEncoding === false && nres.getHeader("content-length") === undefined) {
    try {
      nres.socket?.resetAndDestroy?.();
    } catch {
      /* a socket that can't be reset (TLS, a Unix socket): destroyed below */
    }
  }
  nres.destroy();
}

/** Cancel an answer's stream without waiting for it. Never throws, whatever it is given. */
const discard = (s: { cancel(): Promise<void> } | null | undefined) => {
  try {
    void s?.cancel().catch(() => undefined);
  } catch {
    /* not a stream, or already held by a reader */
  }
};

/** What is used of a Response, by shape: one of another realm or of a polyfill is one too. */
const isResponse = (r: Response | undefined): boolean =>
  typeof r?.status === "number" && typeof r.headers?.forEach === "function" && typeof r.headers.getSetCookie === "function" &&
  (r.body === null || typeof r.body?.getReader === "function");

/** Wait until the browser has taken what was written, or has gone; leaves no listener behind. */
function drained(nres: NodeOut): Promise<void> {
  return new Promise((ok) => {
    const done = () => {
      nres.removeListener("drain", done);
      nres.removeListener("close", done);
      ok();
    };
    nres.once("drain", done);
    nres.once("close", done);
  });
}

/** Send the answer's body. It is ended only when all of it was written; on any other way out the stream is cancelled and the connection destroyed. */
async function send(nres: NodeOut, res: Response, head: boolean, gone: AbortSignal): Promise<void> {
  const left = () => gone.aborted || nres.destroyed === true;
  if (head || !res.body) {
    discard(res.body); // a HEAD answer has no body: don't read (or wait for) one
    if (!left()) nres.end();
    return;
  }
  // the status and headers now: a quiet stream is open for the browser, and one that breaks before its first byte
  // is a cut answer, not an empty reply the browser may send again
  if (!left()) nres.flushHeaders?.();
  const reader = res.body.getReader();
  const stop = () => discard(reader);
  gone.addEventListener("abort", stop);
  let complete = false;
  try {
    while (!left()) {
      const { done, value } = await reader.read();
      if (left()) break; // a cancelled reader also says "done": that is not a whole answer
      if (done) {
        complete = true;
        break;
      }
      if (!nres.write(value) && !left()) await drained(nres);
    }
    if (complete) nres.end();
  } finally {
    gone.removeEventListener("abort", stop);
    if (!complete) {
      stop();
      breakOff(nres);
    }
  }
}

export function toNodeHandler(handler: (req: Request) => Promise<Response>, o: { origin: string }): (req: NodeIn, res: NodeOut) => Promise<void> {
  const origin = new URL(o.origin).origin;
  return async (nreq, nres) => {
    const ac = new AbortController();
    nres.once("close", () => ac.abort());
    if (nres.destroyed) ac.abort(); // closed before we were called: "close" will not come again
    let res: Response;
    try {
      res = await handler(toRequest(nreq, origin, ac.signal));
      if (!isResponse(res)) throw new TypeError("the handler answered no Response");
    } catch {
      res = failure();
    }
    try {
      if (ac.signal.aborted || nres.destroyed) return discard(res.body);
      try {
        setHead(nres, res);
      } catch {
        // nothing has been sent: take back what was set and answer 500
        discard(res.body);
        res.headers.forEach((_, k) => nres.removeHeader(k));
        res = failure();
        setHead(nres, res);
      }
      await send(nres, res, nreq.method?.toUpperCase() === "HEAD", ac.signal);
    } catch {
      // the upstream broke, or the answer could not be written: the browser must see a failure
      discard(res.body);
      breakOff(nres);
    }
  };
}

function toRequest(nreq: NodeIn, origin: string, signal: AbortSignal): Request {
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
  const init = { method, headers, body, signal, duplex: "half" } as RequestInit;
  return new Request(origin + (nreq.url ?? "/"), init);
}
