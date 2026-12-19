import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paths } from "../extensions/web-search/runtime-paths.ts";

test("clean locked Pi discovers both tools and their schemas without credentials or a model call", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-web-discovery-"));
  try {
    const marker = join(root, "tools.json"), probe = join(root, "probe.ts");
    await writeFile(probe, `import { writeFileSync } from "node:fs";
      export default function(pi) {
        pi.on("session_start", (_event, ctx) => {
          writeFileSync(${JSON.stringify(marker)}, JSON.stringify(pi.getAllTools().filter(t => t.name.startsWith("web_"))));
          ctx.shutdown();
        });
      }`);
    const entry = join(import.meta.dirname, "../extensions/web-search/index.ts");
    const child = spawn(paths.pi, ["--offline", "--mode", "rpc", "--no-session", "--no-extensions", "--no-skills",
      "--no-prompt-templates", "--no-themes", "--no-context-files", "-e", entry, "-e", probe], {
      cwd: root, env: { HOME: root, PI_CODING_AGENT_DIR: join(root, "agent"), PATH: "/not-used", PI_OFFLINE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.end();
    let diagnostics = "";
    const capture = (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString()).slice(-65536); };
    child.stdout.on("data", capture); child.stderr.on("data", capture);
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject); child.on("close", resolve);
    }).finally(() => clearTimeout(timer));
    assert.equal(code, 0, diagnostics);
    const tools = JSON.parse(await readFile(marker, "utf8"));
    assert.deepEqual(tools.map((t: { name: string }) => t.name).sort(), ["web_fetch", "web_search"]);
    assert.ok(tools.every((t: { parameters: { additionalProperties: boolean } }) => t.parameters.additionalProperties === false));
  } finally { await rm(root, { recursive: true, force: true }); }
});
