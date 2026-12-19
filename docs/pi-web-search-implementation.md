# Pi Web Search Implementation Checklist

Design authority: [pi-web-search-plan.md](pi-web-search-plan.md).

This document orders implementation work. Preserve unrelated repository changes. Build only `web_search` and `web_fetch`, without subagents or custom TUI renderers.

## Implementation record

Implemented in `config/pi/`, with the Nix-backed runner at
`scripts/test-pi-web-search` and development launcher at
`scripts/pi-web-search-dev`. See [usage and boundaries](pi-web-search.md).
The original task boxes below are retained as the detailed review checklist;
this record reports actual verification rather than treating them as a blanket
completion claim.

- Steps 1–7: implemented and covered by type checks and deterministic tests,
  including locked-backend probes, real local extraction, pinned transport
  assertions, process-group escalation, and cleanup.
- Step 8: strict schemas/default renderers/cancellation forwarding are tested;
  an isolated offline process using locked Pi verifies real discovery. Interactive
  model-driven calls, cancellation, and concurrency remain manual checks.
- Step 9: Home Manager source path evaluated to the staged store extension;
  `nix flake check "path:$PWD"` passed. Plain `nix flake check` reports the new
  sources as untracked; they must be tracked before normal Git-flake deployment.
  No unrelated changes were staged or committed.
- Step 10: 92 deterministic tests passed; `git diff --check` passed. Live backend
  checks returned two search results and successfully extracted Trafilatura and
  Nix documentation as Markdown and RFC 9309 as plain text. No activation or
  deployed `/reload` was performed; these remain user actions.

Verified backend differences: ddgr 2.2 also treats a second-character `!` as
browser routing, which is explicitly rejected; Trafilatura emits generated
`.txt` Markdown with YAML-style front matter, retained as untrusted text.
Development uses a temporary working-tree snapshot rather than writing generated
paths/modules into the source directory. Restart the launcher after edits.

## 1. Verify Locked Dependencies and APIs

- [ ] Inspect the repository's locked nixpkgs and Pi packages, not the ambient `nixpkgs#` registry.
- [ ] Verify `ddgr` availability, version, `--json`, `--np`, `--num`, `--reg`, and `--` behavior.
- [ ] Capture representative JSON output and confirm supported region tokens.
- [ ] Verify Trafilatura availability in the locked Python package set.
- [ ] Exercise local-directory extraction, Markdown metadata, generated filenames, exit codes, and no-output behavior.
- [ ] Read the installed Pi extension, package, and tool APIs and relevant examples completely before implementation; follow relevant documentation cross-references.
- [ ] Select the maintained IP classification dependency and verify required address cases.
- [ ] Select pinned Node, TypeScript test tooling, and any metadata parser needed.

**Exit criterion:** Runtime and test dependencies are available reproducibly; backend contracts are verified. Update the design if a locked API differs from its assumptions rather than silently changing behavior.

## 2. Establish the Skeleton and Test Command

- [ ] Create the modules and tests listed in the design.
- [ ] Define input/output types, named error categories, and shared limit constants.
- [ ] Separate Pi registration from testable implementation functions.
- [ ] Introduce injectable command runner, resolver, transport, executable paths, and clock where needed.
- [ ] Add a Nix-backed development/test environment and `scripts/test-pi-web-search`.
- [ ] Make the command run type checks and Node-based tests without `npx` downloads or live network dependencies.
- [ ] Add a first smoke test proving the test runner works.

**Exit criterion:** One documented repository-root command runs the initial test suite using locked tooling.

## 3. Implement Shared Output and Concurrency Controls

- [ ] Implement byte-aware and line-aware output limiting, reserving metadata and truncation-notice space.
- [ ] Implement Unicode code-point limiting for `maxChars`.
- [ ] Sanitize terminal control characters without destroying normal Markdown or code indentation.
- [ ] Bound snippets and structured result content as well as model-visible text.
- [ ] Add the shared two-call concurrency gate and retryable busy error.
- [ ] Ensure capacity is released in all success, failure, and cancellation paths.

**Tests:** Multibyte text, surrogate pairs, many short lines, long URLs, metadata overhead, concurrent calls, and failure release.

## 4. Implement the Bounded Subprocess Runner

- [ ] Use `child_process.spawn()` with a fixed executable, argv array, ignored stdin, and no shell.
- [ ] Count stdout/stderr bytes as chunks arrive; terminate on overflow.
- [ ] Track spawn failure, non-zero exit, timeout, abort, and output overflow separately.
- [ ] Propagate pre-existing and later cancellation.
- [ ] Terminate, escalate after one second, and await closure before resolving.
- [ ] Handle relevant worker/descendant cleanup and remove timers/listeners.
- [ ] Avoid logging secrets or returning uncontrolled diagnostics.

**Tests:** Fake processes covering each error, oversized output, uncooperative termination, and cancellation. Confirm no child is left writing after cleanup begins.

**Exit criterion:** The runner enforces capture limits that `pi.exec()` does not provide.

## 5. Implement `web_search`

- [ ] Validate query length, control characters, unsupported bang tokens, result count, and regions.
- [ ] Build `ddgr --json --np --num N [--reg REGION] -- QUERY` as literal argv.
- [ ] Call the bounded runner with the 20-second deadline and cancellation signal.
- [ ] Parse and validate JSON; distinguish malformed output from a valid empty array.
- [ ] Map `abstract` to `snippet`.
- [ ] Filter unsafe URL forms, conservatively normalize and deduplicate, then assign ranks and limit count.
- [ ] Return bounded search metadata and results with explicit source URLs.
- [ ] Document upstream-empty-result ambiguity and inherited proxy behavior.

**Tests:** Fixtures plus fake `ddgr`; include queries starting with flags, spaces, quotes, shell metacharacters, duplicates, empty arrays, and malformed records.

## 6. Implement Controlled HTTP Fetching

- [ ] Parse URLs and validate schemes, credentials, length, hostnames, and numeric IP forms.
- [ ] Classify all resolved IPv4/IPv6 addresses and reject any non-public result set.
- [ ] Pin connections to validated addresses while preserving Host, TLS SNI, and certificate verification.
- [ ] Prevent proxy inheritance, automatic redirects, and connection reuse that could bypass checks.
- [ ] Resolve and validate every redirect, closing previous response streams.
- [ ] Enforce one 15-second network deadline including DNS, redirects, and body reads.
- [ ] Enforce header size, streamed compressed/decoded byte limits, and supported content encodings.
- [ ] Validate HTTP status and content type; decode supported character encodings explicitly.
- [ ] Propagate aborts and close outstanding sockets/streams.

**Tests:** Mock resolver/transport for all address categories, DNS changes, redirects, slow bodies, compression, errors, and encoding edge cases. Assert the transport uses the approved address rather than resolving again.

**Exit criterion:** Network validation and actual connection establishment cannot diverge through a second uncontrolled DNS lookup.

## 7. Implement Trafilatura Extraction and `web_fetch`

- [ ] Preserve plain-text indentation and bypass extraction for `text/plain`.
- [ ] Create private per-call input/output directories for HTML.
- [ ] Write only the bounded downloaded HTML; invoke Trafilatura with the documented argv and a ten-second timeout.
- [ ] Require exactly one nonempty regular output file inside the output directory.
- [ ] Check output size and perform bounded reads before parsing metadata/content.
- [ ] Preserve authoritative request/final URLs separately from page metadata.
- [ ] Return the typed fetch result and apply all shared output limits.
- [ ] Await process termination before cleanup in `finally`.
- [ ] Document residual temp files after crashes or forced process termination.

**Tests:** Fake extraction commands for error paths; real locked Trafilatura against article and documentation fixtures. Verify useful content, known extraction limitations, metadata, no-output failure, and cleanup.

## 8. Register and Exercise Pi Tools

- [ ] Register `web_search` and `web_fetch` with strict TypeBox schemas.
- [ ] Add concise snippets and tool-named guidelines about source inspection, URL citations, and untrusted content.
- [ ] Use Pi's default renderers and bounded `details`.
- [ ] Surface actionable errors without representing failures as successful empty results.
- [ ] Pass Pi's cancellation signal through every stage.
- [ ] Launch a clean development Pi process against the working-tree entry point and generated runtime paths.
- [ ] Verify both schemas, tool invocation, failure rendering, and cancellation.

**Exit criterion:** Both tools are usable in Pi independently of Home Manager deployment.

## 9. Wire Declarative Deployment

- [ ] Add `config/pi/default.nix` and import it from `home.nix`.
- [ ] Stage the extension source with Nix-generated absolute runtime executable paths and required module dependencies.
- [ ] Link only the extension directory under `~/.pi/agent/extensions/web-search/`.
- [ ] Preserve existing Pi state, credentials, other extensions, and persistence configuration.
- [ ] Ensure new source files are included in flake evaluation; report untracked-file issues without committing unrelated changes.
- [ ] Document working-tree development versus immutable-store deployment.
- [ ] Run `nix flake check` and inspect the generated extension/module paths.

**Exit criterion:** The system configuration evaluates and deploys a self-contained extension using the repository's locked dependencies.

## 10. End-to-End Validation and Handoff

- [ ] Run `scripts/test-pi-web-search` and report the observed test counts/results.
- [ ] Run `git diff --check` and `nix flake check`.
- [ ] Run optional live search/article/documentation/plain-text checks; separate upstream failures from deterministic regressions.
- [ ] Check cancellation and concurrency behavior in a real Pi session.
- [ ] If activation is authorized, use `nh os test .`, then `/reload` and verify the deployed extension. Otherwise leave activation to the user and explicitly report it as pending.
- [ ] Never run `nh os switch .` or delete past bootloader generations.
- [ ] Update usage documentation with limits, dependencies, error behavior, citation expectations, rebuild/reload steps, proxy limitations, and cleanup caveats.
- [ ] Summarize changed files, actual verification results, remaining limitations, and any required user action.

**Done when:** Every acceptance criterion in the design is verified or explicitly reported as blocked. No subagents, browser automation, or custom UI have been added incidentally.
