import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { extractAccountId, fetchCodexUsage, formatUsageDetails } from "./usage.ts";

const REQUEST_TIMEOUT_MS = 10 * 1000;

export default function registerCodexUsage(pi: ExtensionAPI): void {
  pi.registerCommand("codex-usage", {
    description: "Refresh and show remaining Codex plan usage",
    handler: async (_args, ctx) => {
      const token = await ctx.modelRegistry.getApiKeyForProvider("openai-codex");
      if (!token) {
        ctx.ui.notify("Unable to load Codex usage: log in to the openai-codex provider with /login", "error");
        return;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const usage = await fetchCodexUsage(token, extractAccountId(token), controller.signal);
        ctx.ui.notify(formatUsageDetails(usage), "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        ctx.ui.notify(`Unable to load Codex usage: ${message}`, "error");
      } finally {
        clearTimeout(timeout);
      }
    },
  });
}
