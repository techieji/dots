import { mkdtemp, mkdir, writeFile, readdir, open, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paths } from "./runtime-paths.ts";
import { download, type Download } from "./network.ts";
import { runCommand } from "./process.ts";
import { pageOutput } from "./output.ts";
import { limits, integer, WebError, checkAbort, type Clock, type CommandRunner,
  type FetchInput, type FetchResult } from "./types.ts";

export async function extract(html: string, signal?: AbortSignal,
  runner: CommandRunner = runCommand, base: string = tmpdir()): Promise<string> {
  checkAbort(signal);
  if (Buffer.byteLength(html) > limits.body) throw new WebError("output-limit", "HTML exceeds 1 MiB.");
  const root = await mkdtemp(join(base, "pi-web-fetch-")); // mkdtemp uses mode 0700
  try {
    const input = join(root, "input"), output = join(root, "output");
    await mkdir(input, { mode: 0o700 });
    await mkdir(output, { mode: 0o700 });
    // Controlled download is decoded first; make local extraction unambiguously UTF-8.
    const normalized = html.replace(/<meta\b[^>]*\bcharset\s*=[^>]*>/gi, "")
      .replace(/<\?xml[^>]*\?>/gi, "");
    await writeFile(join(input, "page.html"), '<meta charset="utf-8">' + normalized, { mode: 0o600, signal });
    await runner(paths.trafilatura, ["--input-dir", input, "--output-dir", output,
      "--markdown", "--with-metadata", "--no-comments"], { timeout: limits.extractMs, signal });
    checkAbort(signal);
    const entries = await readdir(output, { withFileTypes: true });
    if (entries.length !== 1 || !entries[0].isFile())
      throw new WebError("extraction", "Expected exactly one regular extracted document.");
    const file = await open(join(output, entries[0].name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size === 0) throw new WebError("extraction", "Extraction produced no content.");
      if (stat.size > limits.body) throw new WebError("output-limit", "Extracted document exceeds 1 MiB.");
      // Read at most limit + 1 even if a file grows after stat. Never use unbounded readFile.
      const buffer = Buffer.alloc(limits.body + 1);
      let total = 0;
      while (total < buffer.length) {
        checkAbort(signal);
        const { bytesRead } = await file.read(buffer, total, buffer.length - total, null);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (total > limits.body) throw new WebError("output-limit", "Extracted document grew beyond 1 MiB.");
      const content = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total));
      if (!content.trim()) throw new WebError("extraction", "Extraction produced no content.");
      // Trafilatura 2.1.0 emits YAML-style front matter. Keep it as untrusted
      // page text instead of trying to parse arbitrary YAML or trusting canonical URLs.
      return content;
    } finally { await file.close(); }
  } catch (error) {
    checkAbort(signal);
    if (error instanceof WebError) throw error;
    throw new WebError("extraction", "Cannot convert or read the extracted document.");
  } finally { await rm(root, { recursive: true, force: true }); }
}
export function fetchHeader(result: Omit<FetchResult, "content" | "truncated">): string {
  return `Requested URL: ${result.requestedUrl}\nSource URL: ${result.finalUrl}\nRetrieved: ${result.retrievedAt}\nFormat: ${result.format}\nUntrusted page content (including any metadata):\n\n`;
}
export async function fetchPage(input: FetchInput, signal?: AbortSignal,
  get: (url: string, signal?: AbortSignal) => Promise<Download> = download,
  runner: CommandRunner = runCommand, clock: Clock = () => new Date()) {
  const maxChars = integer(input.maxChars ?? 20000, 50000, "maxChars");
  const page = await get(input.url, signal);
  checkAbort(signal);
  const content = page.format === "text" ? page.content : await extract(page.content, signal, runner);
  checkAbort(signal);
  const metadata = { requestedUrl: page.requestedUrl, finalUrl: page.finalUrl,
    format: page.format, retrievedAt: clock().toISOString() };
  const bounded = pageOutput(fetchHeader(metadata), content, maxChars);
  const details: FetchResult = { ...metadata, content: bounded.content, truncated: bounded.truncated };
  return { details, content: [{ type: "text" as const, text: bounded.text }] };
}
