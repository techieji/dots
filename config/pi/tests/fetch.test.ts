import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, readdir, rm, writeFile, mkdir, symlink, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extract, fetchPage } from "../extensions/web-search/fetch.ts";
import { limits, type CommandRunner } from "../extensions/web-search/types.ts";
import { runCommand } from "../extensions/web-search/process.ts";

const fixture = (name: string) => readFile(join(import.meta.dirname, "fixtures", name), "utf8");
const fake: CommandRunner = async (exe, args, opts) => {
  assert.ok(exe.startsWith("/nix/store/"));
  assert.deepEqual(args.filter(a => a.startsWith("--")), ["--input-dir", "--output-dir", "--markdown", "--with-metadata", "--no-comments"]);
  assert.equal(opts.timeout, 10000);
  const input = args[1], output = args[3];
  assert.equal((await stat(input)).mode & 0o777, 0o700);
  assert.equal((await stat(join(input, "page.html"))).mode & 0o777, 0o600);
  await writeFile(join(output, "arbitrary-name.txt"), "# Heading\n\nUseful extracted paragraph.");
  return "";
};
test("private extraction directories, exact argv and normal cleanup", async () => {
  const base = await mkdtemp(join(tmpdir(), "pi-web-test-"));
  try {
    const content = await extract("<p>hello</p>", undefined, fake, base);
    assert.match(content, /Useful extracted/);
    assert.deepEqual(await readdir(base), []);
  } finally { await rm(base, { recursive: true, force: true }); }
});
for (const mode of ["none", "multiple", "large", "directory", "symlink", "empty", "whitespace", "failure", "cancel", "timeout"] as const) {
  test(`extraction ${mode} rejects and cleans up`, async () => {
    const base = await mkdtemp(join(tmpdir(), "pi-web-test-"));
    const controller = new AbortController();
    const runner: CommandRunner = async (_exe, args) => {
      const out = args[3];
      if (mode === "multiple") { await writeFile(join(out, "a"), "a"); await writeFile(join(out, "b"), "b"); }
      if (mode === "large") await writeFile(join(out, "a"), Buffer.alloc(limits.body + 1));
      if (mode === "directory") await mkdir(join(out, "a"));
      if (mode === "symlink") await symlink("/etc/passwd", join(out, "a"));
      if (mode === "empty") await writeFile(join(out, "a"), "");
      if (mode === "whitespace") await writeFile(join(out, "a"), " \n");
      if (mode === "failure") throw new Error("fake command failure");
      if (mode === "cancel") controller.abort();
      if (mode === "timeout") return runCommand(process.execPath, ["-e", "setInterval(()=>{},100)"], { timeout: 20 });
      return "";
    };
    try {
      await assert.rejects(extract("<p>x</p>", controller.signal, runner, base));
      assert.deepEqual(await readdir(base), []);
    } finally { await rm(base, { recursive: true, force: true }); }
  });
}
test("locked Trafilatura article keeps paragraphs and headings; metadata stays untrusted", async () => {
  const content = await extract(await fixture("article.html"));
  assert.match(content, /Reproducible research/);
  assert.match(content, /## Careful measurements/);
  assert.match(content, /title: Public research article/);
  const result = await fetchPage({ url: "https://source.example/article" }, undefined, async url => ({
    requestedUrl: url, finalUrl: "https://source.example/final", format: "markdown", content: await fixture("article.html"),
  }));
  assert.equal(result.details.finalUrl, "https://source.example/final");
  assert.equal(result.details.title, undefined);
  assert.match(result.content[0].text, /Source URL: https:\/\/source.example\/final/);
});
test("locked Trafilatura documentation: useful prose, headings, supported code/table content", async () => {
  const content = await extract(await fixture("documentation.html"));
  assert.match(content, /reproducible deployment workflow/);
  assert.match(content, /## Example configuration/);
  // 2.1.0 keeps these tokens but does not promise complete formatting preservation.
  assert.match(content, /enabled = true/);
  assert.match(content, /Download.*15/);
});
test("locked Trafilatura no-output is extraction failure", async () => {
  await assert.rejects(extract(await fixture("extraction-failure.html")), /extraction:/);
});
test("plain text bypasses runner, preserves indentation and line breaks", async () => {
  const result = await fetchPage({ url: "https://example.com" }, undefined, async url => ({
    requestedUrl: url, finalUrl: url, format: "text", content: "one\n  two\n\tthree\n",
  }), async () => { throw new Error("must not extract"); });
  assert.equal(result.details.content, "one\n  two\n\tthree\n");
  assert.equal(result.details.format, "text");
  assert.equal(result.details.truncated, false);
});
test("fetch maxChars counts code points, caps bytes/lines including metadata and details", async () => {
  for (const [text, maxChars] of [["😀é".repeat(40000), 1], ["😀é".repeat(40000), 50000], ["x\n".repeat(5000), 50000]] as const) {
    const result = await fetchPage({ url: "https://example.com/" + "a".repeat(8100), maxChars }, undefined, async url => ({
      requestedUrl: url, finalUrl: url, format: "text", content: text,
    }));
    assert.equal(result.details.truncated, true);
    assert.ok([...result.details.content].length <= maxChars);
    assert.ok(!result.details.content.endsWith("\ud83d"));
    assert.ok(Buffer.byteLength(result.content[0].text) <= limits.bytes);
    assert.ok(result.content[0].text.split("\n").length <= limits.lines);
    assert.ok(Buffer.byteLength(result.details.content) <= limits.bytes);
  }
  for (const maxChars of [0, 50001, 1.5]) await assert.rejects(fetchPage({ url: "x", maxChars }), /input:/);
});
