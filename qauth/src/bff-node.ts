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
 *
 * A handler that cancels the request body (a forwarder does when it is over the
 * size limit), or refuses a request (400 and above) before all of it arrived,
 * still gets its answer to the browser: the answer is sent, a little more of the
 * request is read and thrown away, and the connection is closed, after at most
 * two seconds whatever the browser does (unless it goes on sending far beyond the
 * limit, the answer reaches it). Below 400, an answer longer than those two
 * seconds after a cancel is cut off.
 */
interface NodeIn extends AsyncIterable<Uint8Array> {
  method?: string;
  url?: string;
  /** node:http: the whole request has arrived. */
  complete?: boolean;
  httpVersionMajor?: number;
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
async function send(nres: NodeOut, res: Response, head: boolean, gone: AbortSignal, before?: () => Promise<void>): Promise<void> {
  const left = () => gone.aborted || nres.destroyed === true;
  if (head || !res.body) {
    discard(res.body); // a HEAD answer has no body: don't read (or wait for) one
    // with nothing to write, only this sends the answer before the wait, which may end by closing the connection
    if (before && !left()) nres.flushHeaders?.();
    await before?.();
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
    if (complete) {
      await before?.();
      if (!left()) nres.end();
    }
  } finally {
    gone.removeEventListener("abort", stop);
    if (!complete) {
      stop();
      breakOff(nres);
    }
  }
}

/** After an answer to a request whose body was cancelled: how much more of it is read, and how long the connection stays. */
const LINGER_BYTES = 1 << 20;
const LINGER_MS = 2_000;

/**
 * Read and drop what the browser is still sending, so that closing does not reset the connection before the answer
 * is read. Past LINGER_BYTES nothing more is read. Returns when the request has ended or the connection has closed;
 * the deadline closes it.
 */
async function linger(nres: NodeOut, rest: AsyncIterator<Uint8Array>, over: Promise<void>): Promise<void> {
  if (nres.destroyed) return;
  let done = () => {};
  const closed = new Promise<void>((ok) => (done = ok));
  nres.once("close", done);
  const read = async () => {
    for (let n = 0; n <= LINGER_BYTES; ) {
      const r = await rest.next();
      if (r.done) return;
      n += r.value.byteLength;
    }
    await closed;
  };
  try {
    await Promise.race([read().catch(() => closed), closed, over]);
  } finally {
    nres.removeListener("close", done);
  }
}

/** The whole of an answer's body; reading stops, and the stream is cancelled, when the browser has gone. */
async function readAll(res: Response, gone: AbortSignal): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const stop = () => discard(reader);
  gone.addEventListener("abort", stop);
  if (gone.aborted) stop();
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
  } finally {
    gone.removeEventListener("abort", stop);
  }
  const whole = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    whole.set(c, at);
    at += c.byteLength;
  }
  return whole;
}

/**
 * Close the connection LINGER_MS from now, however far the answer and the request have got; resolves then, or when
 * the answer has closed. The request is destroyed too: the answer to a second request on a connection has no socket
 * while the first is being answered, so destroying it alone would close nothing.
 */
function deadline(nreq: NodeIn, nres: NodeOut): Promise<void> {
  if (nres.destroyed) return Promise.resolve();
  return new Promise((over) => {
    const done = () => {
      clearTimeout(timer);
      over();
    };
    const timer = setTimeout(() => {
      nres.destroy();
      nreq.destroy();
      done(); // an answer that never got a socket never says "close"
    }, LINGER_MS);
    nres.once("close", done);
  });
}

export function toNodeHandler(handler: (req: Request) => Promise<Response>, o: { origin: string }): (req: NodeIn, res: NodeOut) => Promise<void> {
  const origin = new URL(o.origin).origin;
  return async (nreq, nres) => {
    const ac = new AbortController();
    nres.once("close", () => ac.abort());
    if (nres.destroyed) ac.abort(); // closed before we were called: "close" will not come again
    let res: Response;
    const body: Unread = {};
    try {
      res = await handler(toRequest(nreq, origin, ac.signal, body));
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
      let before: (() => Promise<void>) | undefined;
      // a refusal made at once runs before node has marked a request that came whole as complete: one turn later it has
      if (res.status >= 400 && nreq.complete === false) await new Promise((ok) => setTimeout(ok, 0));
      // cancelled by the handler, or refused while the request is still arriving
      const unread = body.cancelled || (res.status >= 400 && nreq.complete === false) ? body.rest : undefined;
      if (unread) {
        if ((nreq.httpVersionMajor ?? 1) < 2) nres.setHeader("connection", "close");
        if (res.status >= 400) {
          // a refusal is short: with its length stated, the browser has all of it while the connection is still open
          const over = deadline(nreq, nres); // from here: an answer that never ends must not hold the connection either
          const whole = await readAll(res, ac.signal);
          if (ac.signal.aborted || nres.destroyed) return;
          res = new Response(whole.byteLength ? whole : null, { status: res.status });
          nres.setHeader("content-length", String(whole.byteLength));
          before = () => linger(nres, unread, over);
        } else {
          before = () => linger(nres, unread, deadline(nreq, nres));
        }
      }
      await send(nres, res, nreq.method?.toUpperCase() === "HEAD", ac.signal, before);
    } catch {
      // the upstream broke, or the answer could not be written: the browser must see a failure
      discard(res.body);
      breakOff(nres);
    }
  };
}

/** The request body's iterator, and whether the handler cancelled the body. */
interface Unread {
  rest?: AsyncIterator<Uint8Array>;
  cancelled?: boolean;
}

function toRequest(nreq: NodeIn, origin: string, signal: AbortSignal, unread: Unread): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(nreq.headers)) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) headers.append(k, x);
  }
  const method = (nreq.method ?? "GET").toUpperCase();
  let body: ReadableStream<Uint8Array> | undefined;
  if (method !== "GET" && method !== "HEAD") {
    const it = nreq[Symbol.asyncIterator]();
    unread.rest = it;
    body = new ReadableStream<Uint8Array>({
      async pull(c) {
        const r = await it.next();
        if (r.done) c.close();
        else c.enqueue(new Uint8Array(r.value));
      },
      cancel() {
        // destroying the request here would take the connection, and the answer with it
        unread.cancelled = true;
      },
    });
  }
  const init = { method, headers, body, signal, duplex: "half" } as RequestInit;
  return new Request(origin + (nreq.url ?? "/"), init);
}
