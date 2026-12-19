import * as http from "node:http";
import * as https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createInflate, createBrotliDecompress } from "node:zlib";
import ipaddr from "ipaddr.js";
import { limits, WebError, checkAbort } from "./types.ts";

export interface Address { address: string; family: number }
export type Resolver = (hostname: string) => Promise<Address[]>;
export interface Response extends Readable {
  statusCode?: number;
  headers: http.IncomingHttpHeaders;
}
export type Transport = (url: URL, address: Address, signal: AbortSignal) => Promise<Response>;
export interface Download { requestedUrl: string; finalUrl: string; format: "markdown" | "text"; content: string }

export function publicAddress(address: string): boolean {
  if (!isIP(address) || address.includes("%")) return false;
  try {
    const parsed = ipaddr.parse(address);
    // Mapped, translation and tunneling ranges are intentionally rejected, even
    // when the embedded IPv4 address is public: only native global unicast.
    if (parsed.range() !== "unicast") return false;
    // ipaddr's default "unicast" also includes unallocated IPv6 space.
    // Restrict to the IANA global-unicast allocation; RFC 9637 documentation
    // space is newer than the library's reserved-range table.
    if (parsed instanceof ipaddr.IPv6) {
      return parsed.match(ipaddr.IPv6.parse("2000::"), 3) &&
        !parsed.match(ipaddr.IPv6.parse("3fff::"), 20);
    }
    return true;
  } catch { return false; }
}
export function parseUrl(value: string): URL {
  if (typeof value !== "string" || Buffer.byteLength(value) > 8192 || /[\x00-\x20\x7f]/.test(value))
    throw new WebError("unsafe-url", "URL is too long or contains whitespace/control characters.");
  let url: URL;
  try { url = new URL(value); } catch { throw new WebError("unsafe-url", "Invalid URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new WebError("unsafe-url", "Only credential-free HTTP(S) URLs are supported.");
  const host = hostname(url).toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.includes("%") ||
      (isIP(host) && !publicAddress(host)))
    throw new WebError("unsafe-url", "Local or non-public destination rejected.");
  return url;
}
function hostname(url: URL) { return url.hostname.replace(/^\[|\]$/g, ""); }
export const resolveHost: Resolver = host => lookup(host, { all: true, verbatim: true });

export function requestOptions(url: URL, address: Address, signal: AbortSignal): http.RequestOptions {
  return {
    method: "GET", agent: false, signal, maxHeaderSize: limits.headers,
    // No second DNS lookup. URL hostname still controls Host, SNI and TLS checks.
    lookup: (_host, _opts, callback) => callback(null, address.address, address.family),
    family: address.family,
    headers: { Accept: "text/html, text/plain", "Accept-Encoding": "identity",
      "User-Agent": "pi-web-fetch/1.0", Connection: "close" },
  };
}
export const transport: Transport = (url, address, signal) => new Promise((resolve, reject) => {
  const request = (url.protocol === "https:" ? https : http).request(url, requestOptions(url, address, signal), resolve);
  request.on("error", reject);
  request.end();
});

async function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
export function decode(body: Buffer, contentType: string): { format: "markdown" | "text"; content: string } {
  const parts = contentType.split(";");
  const media = parts.shift()!.trim().toLowerCase();
  if (media !== "text/html" && media !== "text/plain")
    throw new WebError("content-type", "Only text/html and text/plain are supported.");
  const charsetParts = parts.filter(p => /^\s*charset\b/i.test(p));
  const matches = charsetParts.map(p => /^\s*charset\s*=\s*(?:"([^"]+)"|([^\s]+))\s*$/i.exec(p));
  const charsets = matches.filter(p => p !== null).map(p => (p![1] ?? p![2]).toLowerCase());
  if (matches.some(p => p === null) || charsets.length > 1)
    throw new WebError("encoding", "Ambiguous or invalid charset.");
  const encoding = charsets[0] ?? "utf-8";
  // Explicit allowlist; fatal UTF decoding avoids replacement-character corruption.
  if (!["utf-8", "utf8", "us-ascii", "ascii", "windows-1252", "iso-8859-1", "utf-16le", "utf-16be"].includes(encoding))
    throw new WebError("encoding", "Unsupported character encoding.");
  if (["ascii", "us-ascii"].includes(encoding) && body.some(byte => byte > 127))
    throw new WebError("encoding", "Invalid ASCII response.");
  let content: string;
  try { content = new TextDecoder(encoding, { fatal: true }).decode(body); }
  catch { throw new WebError("encoding", "Invalid response character encoding."); }
  return { format: media === "text/plain" ? "text" : "markdown", content: content.replace(/\r\n?/g, "\n") };
}
async function readBody(response: Response, signal: AbortSignal): Promise<Buffer> {
  const encoding = (response.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  if (!["identity", "gzip", "deflate", "br"].includes(encoding))
    throw new WebError("encoding", "Unsupported content encoding.");
  const chunks: Buffer[] = [];
  let compressed = 0;
  for await (const chunk of response) {
    checkAbort(signal);
    const bytes = Buffer.from(chunk);
    compressed += bytes.length;
    if (compressed > limits.body) throw new WebError("output-limit", "Compressed download exceeds 1 MiB.");
    chunks.push(bytes);
  }
  if (encoding === "identity") return Buffer.concat(chunks);
  const output: Buffer[] = [];
  let decoded = 0;
  const inflater = encoding === "gzip" ? createGunzip() : encoding === "br" ? createBrotliDecompress() : createInflate();
  await pipeline(Readable.from(chunks), inflater, new Writable({
    write(chunk: Buffer, _encoding, done) {
      decoded += chunk.length;
      if (decoded > limits.body) done(new WebError("output-limit", "Decoded download exceeds 1 MiB."));
      else { output.push(chunk); done(); }
    },
  }), { signal });
  return Buffer.concat(output);
}
export async function download(value: string, signal?: AbortSignal,
  resolver: Resolver = resolveHost, send: Transport = transport, timeout: number = limits.networkMs): Promise<Download> {
  checkAbort(signal);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new WebError("timeout", "Network deadline exceeded.")), timeout);
  const abort = () => controller.abort(new WebError("cancelled", "Operation cancelled."));
  signal?.addEventListener("abort", abort, { once: true });
  const activeSignal = controller.signal;
  let response: Response | undefined;
  try {
    let url = parseUrl(value);
    const requestedUrl = url.href;
    for (let redirects = 0; ; redirects++) {
      const host = hostname(url);
      const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] :
        await cancellable(resolver(host), activeSignal);
      if (!addresses.length || addresses.some(a => !publicAddress(a.address) || isIP(a.address) !== a.family))
        throw new WebError("unsafe-url", "DNS returned a non-public or invalid address set.");
      const current: Response = await cancellable(send(url, addresses[0], activeSignal).then(res => {
        if (activeSignal.aborted) res.destroy();
        return res;
      }), activeSignal);
      response = current;
      const destroy = () => current.destroy();
      activeSignal.addEventListener("abort", destroy, { once: true });
      try {
        if ([301, 302, 303, 307, 308].includes(current.statusCode ?? 0)) {
          if (redirects >= 5) throw new WebError("http", "More than five redirects.");
          const location = current.headers.location;
          if (!location) throw new WebError("http", "Redirect has no Location.");
          let target: string;
          try { target = new URL(location, url).href; } catch { throw new WebError("unsafe-url", "Invalid redirect URL."); }
          url = parseUrl(target);
          continue;
        }
        if (!current.statusCode || current.statusCode < 200 || current.statusCode >= 300)
          throw new WebError("http", `HTTP status ${current.statusCode ?? "missing"}.`);
        const contentType = current.headers["content-type"];
        if (!contentType) throw new WebError("content-type", "Missing Content-Type.");
        const body = await cancellable(readBody(current, activeSignal), activeSignal);
        return { requestedUrl, finalUrl: url.href, ...decode(body, contentType) };
      } finally {
        activeSignal.removeEventListener("abort", destroy);
        current.destroy();
      }
    }
  } catch (error) {
    if (activeSignal.aborted) throw activeSignal.reason;
    if (error instanceof WebError) throw error;
    throw new WebError("network", "Download failed (DNS, connection, TLS, stream, or compression error).");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    response?.destroy();
  }
}
