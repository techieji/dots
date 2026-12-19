import { paths } from "./runtime-paths.ts";
import { runCommand } from "./process.ts";
import { bound, clean } from "./output.ts";
import { limits, WebError, integer, checkAbort, type Clock, type CommandRunner, type SearchInput,
  type SearchResult, type Source } from "./types.ts";

// ddgr passes kl through without an enum. Verified against DDG /params for ddgr 2.2.
export const regions = new Set(`xa-ar xa-en ar-es au-en at-de be-fr be-nl br-pt bg-bg ca-en ca-fr
ct-ca cl-es cn-zh co-es hr-hr cz-cs dk-da ee-et fi-fi fr-fr de-de gr-el hu-hu in-en id-id id-en
ie-en il-he it-it jp-jp kr-kr lv-lv lt-lt xl-es my-ms my-en mx-es nl-nl nz-en no-no pe-es ph-en
ph-tl pl-pl pt-pt ro-ro ru-ru sg-en sk-sk sl-sl za-en es-es se-sv ch-de ch-fr ch-it th-th tr-tr
ua-uk uk-en us-en ue-es ve-es vn-vi wt-wt`.split(/\s+/));
export function searchArgs(input: SearchInput) {
  if (typeof input.query !== "string" || /[\x00-\x1f\x7f-\x9f]/.test(input.query))
    throw new WebError("input", "Query must be text without control characters.");
  const query = input.query.trim();
  if (!query || Buffer.byteLength(query) > 2000)
    throw new WebError("input", "Query must contain 1–2000 UTF-8 bytes.");
  // ddgr 2.2 also launches a browser when the query's SECOND character is !.
  if (query[1] === "!" || query.split(/\s+/).some(token => token.startsWith("!")))
    throw new WebError("input", "DuckDuckGo bang routing is unsupported.");
  const maxResults = integer(input.maxResults ?? 5, 10, "maxResults");
  if (input.region !== undefined && !regions.has(input.region))
    throw new WebError("input", "Unsupported ddgr region token.");
  return { query, maxResults, args: ["--json", "--np", "--num", String(maxResults),
    ...(input.region ? ["--reg", input.region] : []), "--", query] };
}
export function parseResults(stdout: string, maxResults: number): Source[] {
  let data: unknown;
  try { data = JSON.parse(stdout); } catch { throw new WebError("parse", "ddgr returned invalid JSON."); }
  if (!Array.isArray(data)) throw new WebError("parse", "ddgr JSON must be an array.");
  const seen = new Set<string>(), results: Source[] = [];
  // Validate every record, even those beyond the requested count.
  for (const row of data) {
    if (!row || typeof row !== "object" || typeof row.title !== "string" ||
        typeof row.url !== "string" || (row.abstract !== undefined && typeof row.abstract !== "string"))
      throw new WebError("parse", "ddgr returned a malformed result record.");
    let url: URL;
    try {
      if (Buffer.byteLength(row.url) > 8192 || /[\x00-\x20\x7f]/.test(row.url)) continue;
      url = new URL(row.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
    } catch { continue; }
    const normalized = url.href; // URL canonicalization only; retain query order and fragments.
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (results.length >= maxResults) continue;
    results.push({ title: bound(row.title, 600, 1).content, url: normalized,
      ...(row.abstract !== undefined ? { snippet: bound(row.abstract, 1200, 4).content } : {}),
      rank: results.length + 1 });
  }
  return results;
}
export function renderSearch(result: SearchResult): string {
  return `Query: ${clean(result.query)}\nProvider: ${result.provider}\nRetrieved: ${result.retrievedAt}\n` +
    (result.results.length ? result.results.map(row =>
      `\n${row.rank}. ${row.title}\n${row.url}\nSnippet: ${row.snippet ?? "(not provided)"}`).join("\n") :
      "No results returned. Empty JSON can also reflect an upstream issue; it does not prove no matches exist.") +
    (result.truncated ? "\n[Output truncated]" : "");
}
export async function search(input: SearchInput, signal?: AbortSignal,
  runner: CommandRunner = runCommand, clock: Clock = () => new Date()): Promise<SearchResult> {
  const { query, maxResults, args } = searchArgs(input);
  const stdout = await runner(paths.ddgr, args, { timeout: limits.searchMs, signal });
  checkAbort(signal);
  const result: SearchResult = { query, provider: "duckduckgo via ddgr", retrievedAt: clock().toISOString(),
    results: parseResults(stdout, maxResults), truncated: false };
  // Retain full URLs: remove whole records instead of silently cutting source addresses.
  while (Buffer.byteLength(renderSearch(result)) > limits.bytes || renderSearch(result).split("\n").length > limits.lines) {
    result.results.pop();
    result.truncated = true;
  }
  return result;
}
