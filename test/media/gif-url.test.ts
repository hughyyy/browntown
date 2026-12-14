/**
 * `POST /api/uploads/gif-url` — mirroring one remote GIF (`D-27`, FR-18).
 * Scheme, host shape, redirects, size and type are checked before a row exists,
 * and DNS is resolved once and pinned to the socket.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../../src/server/errors.js";
import {
  downloadGif,
  MAX_GIF_REDIRECTS,
  type GifTransport,
  type HostResolver,
  type ResolvedAddress,
} from "../../src/server/media/gif-url.js";
import { createHarness, TINY_GIF } from "./helpers.js";

interface StubReply {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer;
}

interface TransportStub {
  transport: GifTransport;
  calls: Array<{ url: string; addressed: ResolvedAddress }>;
}

function stubTransport(handler: (url: string, addressed: ResolvedAddress) => StubReply): TransportStub {
  const calls: Array<{ url: string; addressed: ResolvedAddress }> = [];
  const transport: GifTransport = (target, addressed) => {
    calls.push({ url: target.href, addressed });
    const reply = handler(target.href, addressed);
    return Promise.resolve({
      status: reply.status,
      headers: {
        get(name: string): string | null {
          return reply.headers?.[name.toLowerCase()] ?? null;
        },
      },
      body: (async function* () {
        if (reply.body !== undefined && reply.body.byteLength > 0) yield reply.body;
      })(),
      abort(): void {},
    });
  };
  return { transport, calls };
}

const PUBLIC: ReadonlyArray<ResolvedAddress> = [{ address: "93.184.216.34", family: 4 }];

function resolverOf(answers: ReadonlyArray<ResolvedAddress>): HostResolver {
  return () => Promise.resolve(answers);
}

function isAppError(code: string) {
  return (error: unknown): boolean => error instanceof AppError && error.code === code;
}

test("the mirror refuses plain http before any request is made", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  const response = await h.inject(alice, {
    method: "POST",
    url: "/api/uploads/gif-url",
    payload: { url: "http://example.com/cat.gif" },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "gif_url_insecure");
});

test("the mirror refuses literal addresses and local names up front", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const alice = h.user("alice");

  for (const url of [
    "https://169.254.169.254/latest/meta-data/",
    "https://127.0.0.1/cat.gif",
    "https://[::1]/cat.gif",
    "https://localhost/cat.gif",
    "https://printer.local/cat.gif",
    "https://user:pass@example.com/cat.gif",
  ]) {
    const response = await h.inject(alice, {
      method: "POST",
      url: "/api/uploads/gif-url",
      payload: { url },
    });
    assert.equal(response.statusCode, 400, url);
    assert.match(response.json().error.code, /^gif_url_(forbidden|insecure)$/);
  }
});

test("a mirror connects to the resolved, validated address", async () => {
  const stub = stubTransport(() => ({ status: 200, body: TINY_GIF }));
  const result = await downloadGif("https://cdn.example/cat.gif", {
    resolver: resolverOf(PUBLIC),
    transport: stub.transport,
  });
  assert.equal(result.mime, "image/gif");
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0]?.addressed.address, "93.184.216.34");
});

test("a host that resolves to a private address is refused before connecting", async () => {
  const stub = stubTransport(() => ({ status: 200, body: TINY_GIF }));
  for (const answers of [
    [{ address: "10.1.2.3", family: 4 }],
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: "169.254.169.254", family: 4 }],
    [{ address: "192.168.0.10", family: 4 }],
    [{ address: "::1", family: 6 }],
    [{ address: "fe80::1", family: 6 }],
    [{ address: "fd00::1", family: 6 }],
    [{ address: "::ffff:10.0.0.1", family: 6 }],
    // One public answer does not launder a private one.
    [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.7", family: 4 },
    ],
  ] satisfies Array<ReadonlyArray<ResolvedAddress>>) {
    await assert.rejects(
      downloadGif("https://rebind.example/cat.gif", {
        resolver: resolverOf(answers),
        transport: stub.transport,
      }),
      isAppError("gif_url_forbidden"),
      JSON.stringify(answers),
    );
  }
  assert.equal(stub.calls.length, 0, "no socket is opened for a refused answer");
});

test("an unresolvable host is a 502", async () => {
  const stub = stubTransport(() => ({ status: 200, body: TINY_GIF }));
  await assert.rejects(
    downloadGif("https://nx.example/cat.gif", {
      resolver: () => Promise.reject(new Error("ENOTFOUND")),
      transport: stub.transport,
    }),
    isAppError("gif_download_failed"),
  );
});

test("three redirects are followed, a fourth is refused", async () => {
  const hopFetcher = stubTransport((url) => {
    const next = Number(new URL(url).pathname.replace(/\D/g, ""));
    if (next < 4) {
      const target = next === 1 ? "/2.gif" : `https://cdn.example/${next + 1}.gif`;
      return { status: 302, headers: { location: target } };
    }
    return { status: 200, body: TINY_GIF };
  });

  const result = await downloadGif("https://cdn.example/1.gif", {
    resolver: resolverOf(PUBLIC),
    transport: hopFetcher.transport,
  });
  assert.equal(result.mime, "image/gif");
  assert.equal(hopFetcher.calls.length, MAX_GIF_REDIRECTS + 1, "1 initial + 3 hops");

  const longChain = stubTransport((url) => {
    const next = Number(new URL(url).pathname.replace(/\D/g, ""));
    if (next <= 5) {
      return { status: 307, headers: { location: `/hop${next + 1}.gif` } };
    }
    return { status: 200, body: TINY_GIF };
  });
  await assert.rejects(
    downloadGif("https://cdn.example/hop1.gif", {
      resolver: resolverOf(PUBLIC),
      transport: longChain.transport,
    }),
    isAppError("gif_download_failed"),
  );
});

test("a redirect to plain http is refused", async () => {
  const stub = stubTransport(() => ({
    status: 301,
    headers: { location: "http://cdn.example/cat.gif" },
  }));
  await assert.rejects(
    downloadGif("https://cdn.example/cat.gif", {
      resolver: resolverOf(PUBLIC),
      transport: stub.transport,
    }),
    isAppError("gif_url_insecure"),
  );
});

test("a redirect is re-checked against the resolver", async () => {
  const stub = stubTransport(() => ({
    status: 302,
    headers: { location: "https://internal.example/cat.gif" },
  }));
  const resolver: HostResolver = (hostname) =>
    Promise.resolve(
      hostname === "internal.example" ? [{ address: "10.0.0.9", family: 4 }] : PUBLIC,
    );
  await assert.rejects(
    downloadGif("https://cdn.example/cat.gif", { resolver, transport: stub.transport }),
    isAppError("gif_url_forbidden"),
  );
});

test("a body over the cap is refused without buffering it all", async () => {
  const big = stubTransport(() => ({ status: 200, body: Buffer.alloc(4_096, 1) }));
  await assert.rejects(
    downloadGif("https://cdn.example/cat.gif", {
      resolver: resolverOf(PUBLIC),
      transport: big.transport,
      maxBytes: 1_024,
    }),
    isAppError("gif_too_large"),
  );

  const liars = stubTransport(() => ({
    status: 200,
    headers: { "content-length": String(50 * 1024 * 1024) },
    body: TINY_GIF,
  }));
  await assert.rejects(
    downloadGif("https://cdn.example/cat.gif", {
      resolver: resolverOf(PUBLIC),
      transport: liars.transport,
    }),
    isAppError("gif_too_large"),
  );
});

test("a response that is not an image is refused", async () => {
  const stub = stubTransport(() => ({
    status: 200,
    headers: { "content-type": "image/gif" },
    body: Buffer.from("<html>not a gif</html>"),
  }));
  await assert.rejects(
    downloadGif("https://cdn.example/not-a-gif.gif", {
      resolver: resolverOf(PUBLIC),
      transport: stub.transport,
    }),
    isAppError("unsupported_media_type"),
  );
});
