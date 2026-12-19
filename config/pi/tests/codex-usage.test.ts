import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import register from "../extensions/codex-usage/index.ts";
import {
  extractAccountId,
  fetchCodexUsage,
  formatUsageDetails,
  parseCodexUsage,
} from "../extensions/codex-usage/usage.ts";

const response = {
  plan_type: "plus",
  rate_limit: {
    primary_window: { used_percent: 60, limit_window_seconds: 18000, reset_at: 2000000000 },
    secondary_window: { used_percent: 19, limit_window_seconds: 604800, reset_at: 2000600000 },
  },
};

test("Codex usage parsing reports percentages left instead of percentages used", () => {
  const usage = parseCodexUsage(response);
  assert.equal(usage.primary.remainingPercent, 40);
  assert.equal(usage.secondary?.remainingPercent, 81);
  assert.equal(
    formatUsageDetails(usage, 1999996400 * 1000),
    "Codex usage left (plus): 5h 40%, resets in 1h 0m · 7d 81%, resets in 6d 23h",
  );
});

test("Codex usage parsing clamps percentages and rejects missing required fields", () => {
  const usage = parseCodexUsage({
    rate_limit: { primary_window: { used_percent: 120, limit_window_seconds: 3600, reset_at: 1 } },
  });
  assert.equal(usage.primary.remainingPercent, 0);
  assert.throws(() => parseCodexUsage({ rate_limit: {} }), /primary limit window/);
});

test("account ID is read from the Codex JWT claim", () => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${encode({ alg: "none" })}.${encode({
    "https://api.openai.com/auth": { chatgpt_account_id: "account-test" },
  })}.signature`;
  assert.equal(extractAccountId(token), "account-test");
  assert.throws(() => extractAccountId("not-a-jwt"), /not a JWT/);
});

test("usage request sends Codex authentication and parses the response", async () => {
  let request: { input: string | URL | Request; init?: RequestInit } | undefined;
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    request = { input, init };
    return new Response(JSON.stringify(response), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const usage = await fetchCodexUsage("secret-token", "account-test", undefined, mockFetch);
  assert.equal(request?.input, "https://chatgpt.com/backend-api/wham/usage");
  assert.deepEqual(request?.init?.headers, {
    Accept: "application/json",
    Authorization: "Bearer secret-token",
    "chatgpt-account-id": "account-test",
  });
  assert.equal(usage.primary.remainingPercent, 40);
});

test("extension registers only the manual command and no footer lifecycle hooks", () => {
  const events: string[] = [];
  const commands: string[] = [];
  register({
    on: (name: string) => { events.push(name); },
    registerCommand: (name: string) => { commands.push(name); },
  } as unknown as ExtensionAPI);
  assert.deepEqual(events, []);
  assert.deepEqual(commands, ["codex-usage"]);
});
