import { limits, WebError, checkAbort } from "./types.ts";

export function clean(text: string): string {
  return text.replace(/\r\n?/g, "\n")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}
export function bound(text: string, bytes: number, lines: number, chars = Infinity) {
  const safe = clean(text);
  let used = 0, count = 0, line = 1, end = 0;
  for (const cp of safe) {
    const size = Buffer.byteLength(cp);
    if (used + size > bytes || count >= chars || (cp === "\n" && line >= lines)) break;
    used += size;
    count++;
    if (cp === "\n") line++;
    end += cp.length;
  }
  return { content: safe.slice(0, end), truncated: end < safe.length };
}
export const notice = "\n[Output truncated]";
export function pageOutput(header: string, text: string, maxChars: number) {
  const safeHeader = clean(header);
  const bytes = limits.bytes - Buffer.byteLength(safeHeader + notice);
  const lines = limits.lines - (safeHeader + notice).split("\n").length;
  if (bytes < 0 || lines < 1) throw new WebError("output-limit", "Source metadata exceeds response limit.");
  const result = bound(text, bytes, lines, maxChars);
  return { ...result, text: safeHeader + result.content + (result.truncated ? notice : "") };
}
export class Gate {
  private active = 0;
  async run<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    checkAbort(signal);
    if (this.active >= 2) throw new WebError("busy", "Two web calls are active; retry later.");
    this.active++;
    try { return await work(); } finally { this.active--; }
  }
}
