import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { searchArgs, parseResults, search, renderSearch } from "../extensions/web-search/search.ts";
import { limits } from "../extensions/web-search/types.ts";

const fixture = (name: string) => readFile(join(import.meta.dirname, "fixtures", name), "utf8");
test("search argv is literal, preserves quotes/metacharacters and terminates options", async () => {
  const query = `--unsafe "quoted words" ; $(touch /tmp/not-run)`;
  const args = searchArgs({ query: `  ${query}  `, maxResults: 3, region: "us-en" }).args;
  assert.deepEqual(args, ["--json", "--np", "--num", "3", "--reg", "us-en", "--", query]);
  const result = await search({ query }, undefined, async (exe, actual, opts) => {
    assert.ok(exe.startsWith("/nix/store/"));
    assert.equal(actual.at(-1), query);
    assert.equal(opts.timeout, 20000);
    return "[]";
  }, () => new Date("2026-01-01T00:00:00Z"));
  assert.equal(result.retrievedAt, "2026-01-01T00:00:00.000Z");
  assert.match(renderSearch(result), /upstream issue/);
});
for (const query of ["", "   ", "x\0", "x\n", "x\t", "x\x7f", "é".repeat(1001), "!wiki nix", "nix !g", "x!g nix", "\"!g nix\""]) {
  test(`reject invalid query ${JSON.stringify(query.slice(0, 12))}`, () => {
    assert.throws(() => searchArgs({ query }), /input:/);
  });
}
test("regions and integer counts are validated", () => {
  for (const maxResults of [0, 11, 1.5, NaN]) assert.throws(() => searchArgs({ query: "x", maxResults }));
  for (const region of ["us", "--unsafe", "US-en", ""]) assert.throws(() => searchArgs({ query: "x", region }));
  assert.equal(searchArgs({ query: "é".repeat(1000) }).maxResults, 5);
});
test("real ddgr JSON mapping and conservative deduplication", async () => {
  const results = parseResults(await fixture("ddgr-results.json"), 5);
  assert.equal(results.length, 1);
  assert.equal(results[0].rank, 1);
  assert.equal(results[0].snippet, "NixOS");
  const rows = [
    { title: "unsafe", url: "file:///tmp/x" },
    { title: "secret", url: "https://user:pass@example.com" },
    { title: "bad", url: "not a URL" },
    { title: "first", url: "https://EXAMPLE.com:443/a?q=1&b=2" },
    { title: "duplicate", url: "https://example.com/a?q=1&b=2" },
    { title: "different", url: "https://example.com/a?b=2&q=1" },
  ];
  assert.deepEqual(parseResults(JSON.stringify(rows), 5).map(r => [r.title, r.rank]), [["first", 1], ["different", 2]]);
});
test("malformed JSON/records are errors, not empty results", () => {
  for (const stdout of ["oops", "{}", '[{"title":"x"}]', '[{"title":"x","url":"https://example.com","abstract":5}]', "[null]"])
    assert.throws(() => parseResults(stdout, 5), /parse:/);
  assert.deepEqual(parseResults("[]", 5), []);
});
test("snippets, titles and full search response are bounded and sanitized", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ title: "\x1b[31m" + "é".repeat(5000),
    url: `https://example.com/${i}?${"x".repeat(7800)}`, abstract: "😀\n".repeat(5000) }));
  const result = await search({ query: "x", maxResults: 10 }, undefined, async () => JSON.stringify(rows));
  const text = renderSearch(result);
  assert.ok(Buffer.byteLength(text) <= limits.bytes);
  assert.ok(text.split("\n").length <= limits.lines);
  assert.equal(result.truncated, true);
  for (const row of result.results) {
    assert.ok(Buffer.byteLength(row.title) <= 600);
    assert.ok(Buffer.byteLength(row.snippet!) <= 1200);
    assert.ok(!row.title.includes("\x1b"));
  }
});
