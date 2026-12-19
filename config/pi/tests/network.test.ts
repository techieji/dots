import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { gzipSync, deflateSync, brotliCompressSync } from "node:zlib";
import { download, parseUrl, publicAddress, requestOptions, decode, type Response,
  type Resolver, type Transport } from "../extensions/web-search/network.ts";

export function response(body: string | Buffer = "hello", headers: Response["headers"] = { "content-type": "text/plain" }, statusCode = 200): Response {
  return Object.assign(Readable.from([Buffer.from(body)]), { headers, statusCode });
}
const resolver: Resolver = async () => [{ address: "93.184.215.14", family: 4 }];
const mock = (body: string | Buffer, headers?: Response["headers"]): Transport => async () => response(body, headers);
for (const address of ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0",
  "224.0.0.1", "240.0.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1", "100.64.0.1", "198.18.0.1",
  "::1", "::", "fe80::1", "fc00::1", "ff02::1", "2001:db8::1", "4000::1", "3fff::1", "100::1", "64:ff9b::808:808", "2002:808:808::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "fe80::1%eth0", "nonsense"]) {
  test(`reject non-native-global address ${address}`, () => assert.equal(publicAddress(address), false));
}
test("native public IPv4 and IPv6", () => {
  assert.equal(publicAddress("8.8.8.8"), true);
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
});
for (const url of ["http://localhost", "http://a.localhost./", "http://127.1", "http://2130706433", "http://0x7f000001", "http://0177.0.0.1",
  "http://[::ffff:127.0.0.1]", "http://[fe80::1%25eth0]", "file:///tmp/a", "https://u:p@example.com", "http://x/\n", "https://x/" + "x".repeat(8192)]) {
  test(`URL rejection ${url.slice(0, 50)}`, () => assert.throws(() => parseUrl(url), /unsafe-url:/));
}
test("mixed DNS answers fail before transport; DNS never re-resolves during dial", async () => {
  let calls = 0;
  await assert.rejects(download("https://example.com", undefined,
    async () => [...await resolver(""), { address: "10.0.0.1", family: 4 }], async () => {
      throw new Error("must not dial");
    }), /unsafe-url:/);
  const result = await download("https://example.com/a", undefined, async () => { calls++; return resolver(""); }, async (url, address, signal) => {
    assert.equal(url.hostname, "example.com");
    assert.equal(address.address, "93.184.215.14");
    const options = requestOptions(url, address, signal);
    assert.equal(options.agent, false);
    assert.equal(options.maxHeaderSize, 32768);
    assert.deepEqual(options.headers, { Accept: "text/html, text/plain", "Accept-Encoding": "identity", "User-Agent": "pi-web-fetch/1.0", Connection: "close" });
    await new Promise<void>((resolve, reject) => {
      (options.lookup as Function)("example.com", {}, (err: unknown, ip: string, family: number) => {
        if (err) reject(err);
        else { assert.equal(ip, address.address); assert.equal(family, 4); resolve(); }
      });
    });
    return response();
  });
  assert.equal(calls, 1);
  assert.equal(result.finalUrl, "https://example.com/a");
});
test("relative redirects revalidate DNS and close streams", async () => {
  let calls = 0;
  const prior: Response[] = [];
  const result = await download("https://example.com/a", undefined, async () => { calls++; return resolver(""); }, async url => {
    if (url.pathname === "/a") { const res = response("", { location: "/b" }, 302); prior.push(res); return res; }
    return response("final");
  });
  assert.equal(calls, 2);
  assert.equal(result.finalUrl, "https://example.com/b");
  assert.ok(prior.every(r => r.destroyed));
  await assert.rejects(download("https://example.com", undefined, resolver,
    async () => response("", { location: "http://127.0.0.1" }, 302)), /unsafe-url:/);
});
test("DNS rebinding on redirect, loops and malformed redirects", async () => {
  let calls = 0;
  await assert.rejects(download("https://example.com", undefined, async () => ++calls === 1 ? resolver("") : [{ address: "127.0.0.1", family: 4 }],
    async () => response("", { location: "/next" }, 302)), /unsafe-url:/);
  let sends = 0;
  await assert.rejects(download("https://example.com", undefined, resolver, async () => {
    sends++; return response("", { location: "/loop" }, 302);
  }), /five redirects/);
  assert.equal(sends, 6);
  await assert.rejects(download("https://example.com", undefined, resolver, async () => response("", {}, 302)), /Location/);
});
test("network deadline includes DNS, connections, redirects and slow body", async () => {
  await assert.rejects(download("https://example.com", undefined, () => new Promise(() => {}), mock(""), 30), /timeout:/);
  await assert.rejects(download("https://example.com", undefined, resolver, () => new Promise(() => {}), 30), /timeout:/);
  const slow = new Readable({ read() {} }) as Response;
  slow.headers = { "content-type": "text/plain" }; slow.statusCode = 200;
  await assert.rejects(download("https://example.com", undefined, resolver, async () => slow, 30), /timeout:/);
  assert.ok(slow.destroyed);
});
test("abort closes active response; pre-cancel prevents requests", async () => {
  await assert.rejects(download("https://example.com", AbortSignal.abort(), resolver, mock("")), /cancelled:/);
  const controller = new AbortController();
  const res = new Readable({ read() {} }) as Response;
  res.headers = { "content-type": "text/plain" }; res.statusCode = 200;
  const promise = download("https://example.com", controller.signal, resolver, async () => res);
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(promise, /cancelled:/);
  assert.ok(res.destroyed);
});
test("compressed and decoded byte limits, supported compression formats", async () => {
  for (const [encoding, compress] of [["gzip", gzipSync], ["deflate", deflateSync], ["br", brotliCompressSync]] as const) {
    const headers = { "content-type": "text/plain", "content-encoding": encoding };
    const result = await download("https://example.com", undefined, resolver, mock(compress("hello"), headers));
    assert.equal(result.content, "hello");
    await assert.rejects(download("https://example.com", undefined, resolver, mock(compress(Buffer.alloc(1048577)), headers)), /output-limit:/);
  }
  await assert.rejects(download("https://example.com", undefined, resolver, mock(Buffer.alloc(1048577))), /output-limit:/);
  const chunks = Object.assign(Readable.from([Buffer.alloc(600000), Buffer.alloc(600000)]), { headers: { "content-type": "text/plain" }, statusCode: 200 });
  await assert.rejects(download("https://example.com", undefined, resolver, async () => chunks), /output-limit:/);
});
test("status, missing type, unsupported types and content encodings fail explicitly", async () => {
  for (const [headers, code, pattern] of [
    [{ "content-type": "text/plain" }, 403, /http:/], [{}, 200, /content-type:/],
    [{ "content-type": "application/pdf" }, 200, /content-type:/],
    [{ "content-type": "text/html", "content-encoding": "zstd" }, 200, /encoding:/],
  ] as const) await assert.rejects(download("https://example.com", undefined, resolver, async () => response("hello", headers, code)), pattern);
});
test("explicit charset decoding and plain text preservation", () => {
  assert.equal(decode(Buffer.from("a\r\n  b\rc"), "TEXT/PLAIN; charset=UTF-8").content, "a\n  b\nc");
  assert.equal(decode(Buffer.from([0x80]), "text/html; charset=windows-1252").content, "€");
  assert.equal(decode(Buffer.from([0xe9]), "text/plain; charset=iso-8859-1").content, "é");
  assert.equal(decode(Buffer.from("😀", "utf16le"), 'text/plain; charset="utf-16le"').content, "😀");
  assert.equal(decode(Buffer.from([0, 65]), "text/plain; charset=utf-16be").content, "A");
  for (const type of ["text/plain; charset=shift-jis", "text/plain; charset=", "text/plain; charset=utf-8; charset=ascii", "text/plain; charset=; charset=utf-8"])
    assert.throws(() => decode(Buffer.from("x"), type), /encoding:/);
  assert.throws(() => decode(Buffer.from([255]), "text/plain"), /encoding:/);
  assert.throws(() => decode(Buffer.from([128]), "text/plain; charset=ascii"), /encoding:/);
});
