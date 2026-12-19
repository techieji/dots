import { test } from "node:test";
import assert from "node:assert/strict";
import { bound, clean, pageOutput, Gate } from "../extensions/web-search/output.ts";

test("Unicode-aware byte, character and line bounds", () => {
  assert.deepEqual(bound("😀éa", 5, 5), { content: "😀", truncated: true });
  assert.deepEqual(bound("😀éa", 99, 5, 2), { content: "😀é", truncated: true });
  assert.equal(bound("a\nb\nc", 99, 2).content, "a\nb");
  assert.equal(bound("abc", 3, 1).truncated, false);
});
test("terminal controls sanitized without losing code indentation", () => {
  assert.equal(clean("\x1b[31mred\x1b[0m\r\n  x\t=1\x00\x9b\u202e"), "red\n  x\t=1");
  assert.equal(clean("\x1b]0;evil title\x07ok"), "ok");
  assert.throws(() => pageOutput("a".repeat(50000), "x", 1), /output-limit:/);
});
test("shared gate rejects excess calls and releases capacity on error and cancellation", async () => {
  const gate = new Gate();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const a = gate.run(undefined, () => wait);
  const b = gate.run(undefined, () => wait);
  await assert.rejects(gate.run(undefined, async () => 3), error =>
    error instanceof Error && "retryable" in error && error.retryable === true);
  release();
  await Promise.all([a, b]);
  await assert.rejects(gate.run(undefined, async () => { throw new Error("failed"); }));
  await assert.rejects(gate.run(AbortSignal.abort(), async () => 0), /cancelled:/);
  assert.equal(await gate.run(undefined, async () => 42), 42);
});
