import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import register from "../extensions/web-search/index.ts";

test("Pi registration uses strict schemas, default rendering, bounded implementations and cancellation", async () => {
  const tools: ToolDefinition[] = [];
  register({ registerTool: (tool: ToolDefinition) => tools.push(tool) } as unknown as ExtensionAPI);
  assert.deepEqual(tools.map(t => t.name), ["web_search", "web_fetch"]);
  for (const tool of tools) {
    assert.equal((tool.parameters as unknown as { additionalProperties: boolean }).additionalProperties, false);
    assert.ok(tool.promptSnippet);
    assert.ok(tool.promptGuidelines?.every(g => g.includes(tool.name)));
    assert.equal(tool.renderCall, undefined);
    assert.equal(tool.renderResult, undefined);
    await assert.rejects(tool.execute("test", {}, AbortSignal.abort(), undefined, {} as never), /cancelled:/);
  }
  await assert.rejects(tools[0].execute("test", { query: "!g x" }, undefined, undefined, {} as never), /input:/);
  await assert.rejects(tools[1].execute("test", { url: "http://127.0.0.1" }, undefined, undefined, {} as never), /unsafe-url:/);
});
