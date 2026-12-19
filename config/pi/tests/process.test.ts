import { test } from "node:test";
import assert from "node:assert/strict";
import { runCommand } from "../extensions/web-search/process.ts";
import { paths } from "../extensions/web-search/runtime-paths.ts";

const run = (code: string, timeout = 5000, signal?: AbortSignal) =>
  runCommand(paths.node, ["-e", code], { timeout, signal });
test("literal argv, ignored stdin and no shell", async () => {
  const value = `--unsafe ; $(echo no) "quoted"`;
  const result = await runCommand(paths.node, ["-e", "process.stdin.on('end', () => console.log(process.argv[1])); process.stdin.resume()", "--", value], { timeout: 5000 });
  assert.equal(result.trim(), value);
});
test("missing executable and exit failures have distinct errors without diagnostics", async () => {
  await assert.rejects(runCommand("/does-not-exist/pi-web-test", [], { timeout: 1000 }), /missing-executable:/);
  await assert.rejects(run("console.error('SECRET'); process.exit(7)"), error =>
    error instanceof Error && /command:.*7/.test(error.message) && !error.message.includes("SECRET"));
});
for (const [stream, size] of [["stdout", 1048577], ["stderr", 65537]] as const) {
  test(`${stream} byte overflow terminates capture`, async () => {
    await assert.rejects(run(`process.${stream}.write(Buffer.alloc(${size})); setInterval(()=>{},100)`), /output-limit:/);
  });
}
test("timeout escalates against an uncooperative process and worker", async () => {
  const start = Date.now();
  await assert.rejects(run(`
    process.on('SIGTERM',()=>{});
    const {spawn} = require('node:child_process');
    spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},100)"], {stdio:'inherit'});
    setInterval(()=>{},100);
  `, 400), /timeout:/);
  assert.ok(Date.now() - start >= 1300);
  assert.ok(Date.now() - start < 4500);
});
test("pre-existing and later cancellation", async () => {
  await assert.rejects(run("process.exit(0)", 1000, AbortSignal.abort()), /cancelled:/);
  const controller = new AbortController();
  const result = run("setInterval(()=>{},100)", 5000, controller.signal);
  setTimeout(() => controller.abort(), 80);
  await assert.rejects(result, /cancelled:/);
});
