/**
 * `POST /api/uploads/gif-url` — mirror one remote GIF (`D-27`, FR-18).
 *
 * The URL is attacker-controlled, so this is deliberately narrow: https only,
 * no credentials in the URL, no literal local address, at most three redirects
 * (each re-checked), 10 s of wall clock, 10 MB of body, and the type is decided
 * by magic bytes — the remote `Content-Type` is ignored.
 *
 * DNS rebinding is closed at the socket, not at the URL: every A/AAAA answer is
 * resolved up front and *any* private, loopback, link-local, unique-local or
 * reserved address refuses the download; the chosen address is then handed to
 * `https.request` as a pinned `lookup`, so the connection cannot be re-resolved
 * to the private answer of a second DNS reply. TLS still verifies the hostname
 * (SNI and certificate name come from the URL, not from the IP).
 */
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { fileTypeFromBuffer } from "file-type";
import { AppError } from "../errors.js";

/** Hard cap for a mirrored GIF, independent of the 25 MB multipart limit. */
const MAX_GIF_URL_BYTES = 10 * 1024 * 1024;
/** Redirect hops followed before the download is refused. */
export const MAX_GIF_REDIRECTS = 3;
/** Wall clock for the whole download, redirects included. */
const GIF_URL_TIMEOUT_MS = 10_000;

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const ACCEPTED_GIF_MIME: Record<string, true> = {
  "image/gif": true,
  "image/webp": true,
};

export interface ResolvedAddress {
  address: string;
  family: number;
}

/** DNS resolution seam; the default is `dns.promises.lookup(..., {all:true})`. */
export type HostResolver = (hostname: string) => Promise<ReadonlyArray<ResolvedAddress>>;

/** One HTTP GET whose socket is already pinned to `addressed`. */
export interface GifTransportResponse {
  status: number;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Buffer>;
  /** Releases the socket when the caller stops early. */
  abort(): void;
}

export type GifTransport = (
  target: URL,
  addressed: ResolvedAddress,
  options: { timeoutMs: number; headers: Record<string, string> },
) => Promise<GifTransportResponse>;

export interface DownloadGifOptions {
  maxBytes?: number;
  timeoutMs?: number;
  resolver?: HostResolver;
  transport?: GifTransport;
}

export interface DownloadedGif {
  buffer: Buffer;
  /** Sniffed: `image/gif` or `image/webp`. */
  mime: "image/gif" | "image/webp";
}

/** Every answer, not the first: a second answer may be the interesting one. */
const defaultResolver: HostResolver = async (hostname) => {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return answers.map((answer) => ({ address: answer.address, family: answer.family }));
};

const defaultTransport: GifTransport = (target, addressed, options) =>
  new Promise<GifTransportResponse>((resolve, reject) => {
    const request = httpsRequest(
      {
        hostname: target.hostname,
        port: target.port === "" ? 443 : Number(target.port),
        path: `${target.pathname}${target.search}`,
        method: "GET",
        headers: options.headers,
        // The server name stays the hostname (certificate + SNI); only the
        // address the socket goes to is pinned. Node asks with `all: true`
        // since v20 and then expects an array of answers.
        lookup: (_hostname, options, callback) => {
          if (options.all === true) {
            callback(null, [{ address: addressed.address, family: addressed.family }]);
            return;
          }
          callback(null, addressed.address, addressed.family);
        },
      },
      (response: IncomingMessage) => {
        resolve({
          status: response.statusCode ?? 0,
          headers: {
            get(name: string): string | null {
              const value = response.headers[name.toLowerCase()];
              return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
            },
          },
          body: response,
          abort(): void {
            response.destroy();
            request.destroy();
          },
        });
      },
    );
    request.setTimeout(options.timeoutMs, () => {
      request.destroy(new Error("gif download timed out"));
    });
    request.on("error", reject);
    request.end();
  });

function isPublicIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  const [a = 0, b = 0, c = 0] = octets;
  if (octets.length !== 4) return false;
  if (a === 0 || a === 10 || a === 127) return false; // this-host, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/**
 * True only for a globally routable address. Anything that is not an IP literal
 * is false as well, so a resolver answer that is not an address never passes.
 */
function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;

  const value = address.toLowerCase();
  // `::`, `::1` and every IPv4-mapped/translated form.
  if (value.startsWith("::")) return false;
  if (/^fe[89ab]/.test(value)) return false; // fe80::/10 link-local
  if (/^f[cd]/.test(value)) return false; // fc00::/7 unique local
  if (value.startsWith("ff")) return false; // multicast
  if (value.startsWith("2001:db8")) return false; // documentation
  return true;
}

/**
 * Parses and vets the target's *shape*. Address checks happen after resolution.
 * Every hop of a redirect goes through this, so an `https` URL that redirects to
 * `http://`, to a literal address or to a local name is refused.
 */
function assertAllowedTarget(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AppError("invalid_url", "That is not a valid URL", 400);
  }
  if (url.protocol !== "https:") {
    throw new AppError("gif_url_insecure", "Only https URLs can be mirrored", 400);
  }
  if (url.username !== "" || url.password !== "") {
    throw new AppError("gif_url_insecure", "URLs with credentials are refused", 400);
  }
  // WHATWG parsing canonicalises numeric hosts, so both `127.0.0.1` and
  // `0x7f.1` arrive here as dotted quads.
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isAddressLiteral = isIP(host) !== 0;
  const isLocalName =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal");
  if (isAddressLiteral || isLocalName) {
    throw new AppError("gif_url_forbidden", "That host is not reachable from the server", 400);
  }
  return url;
}

/** Resolves the target and refuses the whole answer if any part of it is private. */
async function resolvePublicAddress(
  target: URL,
  resolver: HostResolver,
): Promise<ResolvedAddress> {
  let answers: ReadonlyArray<ResolvedAddress>;
  try {
    answers = await resolver(target.hostname);
  } catch {
    throw new AppError("gif_download_failed", "That host could not be resolved", 502);
  }
  if (answers.length === 0) {
    throw new AppError("gif_download_failed", "That host could not be resolved", 502);
  }
  for (const answer of answers) {
    if (!isPublicAddress(answer.address)) {
      throw new AppError(
        "gif_url_forbidden",
        "That host resolves to an address the server will not contact",
        400,
      );
    }
  }
  // All answers are public; any of them is a safe socket target.
  return answers[0] as ResolvedAddress;
}

/** Reads a response body without ever exceeding `maxBytes` in memory. */
async function readCapped(
  response: GifTransportResponse,
  maxBytes: number,
): Promise<Buffer> {
  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    response.abort();
    throw new AppError("gif_too_large", "That GIF is larger than 10 MB", 413);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      response.abort();
      throw new AppError("gif_too_large", "That GIF is larger than 10 MB", 413);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

/**
 * Downloads one image and proves it is a GIF or a WebP. Throws `AppError` with
 * `gif_url_insecure` / `gif_url_forbidden` / `gif_too_large` /
 * `gif_download_failed` / `unsupported_media_type`.
 */
export async function downloadGif(
  rawUrl: string,
  options: DownloadGifOptions = {},
): Promise<DownloadedGif> {
  const resolver = options.resolver ?? defaultResolver;
  const transport = options.transport ?? defaultTransport;
  const maxBytes = options.maxBytes ?? MAX_GIF_URL_BYTES;
  const deadline = Date.now() + (options.timeoutMs ?? GIF_URL_TIMEOUT_MS);

  let target = assertAllowedTarget(rawUrl);
  for (let hop = 0; ; hop += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new AppError("gif_download_failed", "The GIF download timed out", 504);
    }

    const addressed = await resolvePublicAddress(target, resolver);

    let response: GifTransportResponse;
    try {
      response = await transport(target, addressed, {
        timeoutMs: remaining,
        headers: {
          accept: "image/gif,image/webp;q=0.9,*/*;q=0.1",
          "user-agent": "BrownTown/0.1 (gif mirror)",
        },
      });
    } catch {
      throw new AppError("gif_download_failed", "The GIF could not be downloaded", 502);
    }

    if (REDIRECT_STATUS.has(response.status)) {
      const location = response.headers.get("location");
      response.abort();
      if (location === null || location === "") {
        throw new AppError("gif_download_failed", "The redirect had no target", 502);
      }
      if (hop >= MAX_GIF_REDIRECTS) {
        throw new AppError("gif_download_failed", "The GIF redirects too many times", 502);
      }
      target = assertAllowedTarget(new URL(location, target).href);
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      response.abort();
      throw new AppError(
        "gif_download_failed",
        `The GIF server answered ${response.status}`,
        502,
      );
    }

    const buffer = await readCapped(response, maxBytes);
    if (buffer.byteLength === 0) {
      throw new AppError("unsupported_media_type", "The URL returned an empty file", 415);
    }
    const detected = await fileTypeFromBuffer(buffer);
    if (detected === undefined || ACCEPTED_GIF_MIME[detected.mime] !== true) {
      throw new AppError(
        "unsupported_media_type",
        "That URL does not point at a GIF or WebP image",
        415,
      );
    }
    return { buffer, mime: detected.mime === "image/gif" ? "image/gif" : "image/webp" };
  }
}
