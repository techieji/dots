export const limits = {
  body: 1024 * 1024, stdout: 1024 * 1024, stderr: 64 * 1024,
  headers: 32 * 1024, bytes: 50000, lines: 2000,
  searchMs: 20000, networkMs: 15000, extractMs: 10000,
} as const;

export type ErrorCode = "input" | "busy" | "missing-executable" | "command" | "parse" |
  "output-limit" | "timeout" | "cancelled" | "network" | "unsafe-url" |
  "http" | "content-type" | "encoding" | "extraction";
export class WebError extends Error {
  code: ErrorCode;
  retryable: boolean;
  constructor(code: ErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.retryable = code === "busy";
  }
}
export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new WebError("cancelled", "Operation cancelled.");
}
export function integer(value: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new WebError("input", `${name} must be an integer from 1 to ${max}.`);
  return value;
}
export interface SearchInput { query: string; maxResults?: number; region?: string }
export interface Source { title: string; url: string; snippet?: string; rank: number }
export interface SearchResult {
  query: string; provider: "duckduckgo via ddgr"; retrievedAt: string;
  results: Source[]; truncated: boolean;
}
export interface FetchInput { url: string; maxChars?: number }
export interface FetchResult {
  requestedUrl: string; finalUrl: string; title?: string;
  format: "markdown" | "text"; content: string; truncated: boolean; retrievedAt: string;
}
export interface CommandOptions { timeout: number; signal?: AbortSignal }
export type CommandRunner = (executable: string, args: string[], options: CommandOptions) => Promise<string>;
export type Clock = () => Date;
