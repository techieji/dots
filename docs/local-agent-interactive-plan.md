# Pi bridge for the durable local agent

Status: historical; superseded by [direct Pi access](local-agent-direct-pi-plan.md). The bridge below has been removed from the declarative configuration; migration/activation of the replacement is still pending. The remaining text records the former design.

## 1. Goal and user flow

The normal workflow should be:

```text
host Pi session
  -> /agent-connect [project-path]
  -> dedicated Pi bridge session using Pi's normal editor and transcript
  -> converse with the durable agent and submit a long-running goal
  -> /agent-disconnect
  -> original host Pi session is restored
```

Disconnecting is not aborting. The Durable agent keeps working while AC power and resource gates permit it. Reconnecting attaches to the same Durable conversation and reconstructs the view from Durable's committed state.

Representative use:

1. Run `/agent-connect .` from a project.
2. Confirm a narrow read-write grant for that canonical project path.
3. Pi switches to a session named `Local agent: <project>`.
4. Type normally in Pi's existing editor. The extension forwards the input to Durable instead of invoking the host model.
5. Use `/agent-goal` to edit and submit the structured long-running goal template.
6. Use `/agent-disconnect` once the goal has been durably admitted.
7. Continue using the original host Pi session while the local agent works.
8. Re-run `/agent-connect` to see committed progress and live tool state.

Keep `/longtask`, `/agent-status`, `/agent-log`, `/agent-followup`, and `/agent-abort` as compatibility and recovery commands.

## 2. Architectural decision

Use a **bridge session implemented by a global Pi extension**. Do not build another terminal console, run a second coding agent, or expose llama.cpp as a host Pi model.

```text
                    normal Pi editor, keybindings, transcript, theme
                                      |
                         local-agent bridge extension
                    input handler       custom entry renderers
                           |                    ^
                           v                    |
                    authenticated API + Durable watch stream
                                      |
                         existing Pi Durable conversation
                           |                       |
                    local llama.cpp        tools in /work/project
```

Pi Durable 1.8.0 is a UI-neutral harness, not a TUI application. It already exposes the appropriate frontend primitives:

- `Conversation.watch()` for committed snapshots and updates;
- `ConversationTranscript` for bounded windows, gaps, and reconnects;
- `pi.live` for partial model output, running tools, retries, and failures;
- `pi.inbox` for steer/follow-up state;
- durable submit, reset, compact, continue, and abort operations.

Pi extensions cannot replace the active `AgentSessionRuntime`, so this is not a literal Pi backend plugin. Instead, bridge mode keeps the host Pi agent idle, intercepts interactive input, and renders Durable state as extension-owned transcript entries. This preserves the useful native TUI behavior without patching Pi core.

## 3. Bridge-session lifecycle

### Connect

Add `/agent-connect [path]`.

The command:

1. waits for the host Pi agent to be idle;
2. checks the local-agent service and power state;
3. resolves or requests the file grant;
4. records the current host Pi session path as the return target;
5. creates a dedicated Pi session with `ctx.newSession()`;
6. stores extension-only bridge metadata in that session;
7. names it `Local agent: <project>`;
8. starts the Durable snapshot/watch client in the replacement extension instance.

Use `ctx.newSession({ setup, withSession })` correctly: only plain serialized values may cross the replacement, and post-switch work must use the replacement context. `setup` can append a custom bridge-state entry containing the Durable conversation ID, grant ID, last seen Durable entry ID, and return session path.

Pi normally defers writing a new session file until it receives an assistant message. The implementation must test this behavior for a bridge containing only custom entries. Durable remains authoritative, so bridge transcript entries may be treated as a reconstructible cache; however, the return target and active bridge identity must survive extension reloads and host Pi restarts. If custom-only Pi sessions are not persisted, store only that small control record under `~/.local/state/pi-local-agent/` with mode `0600`, keyed by the host Pi session ID. Do not fabricate model messages merely to force persistence.

### Restore after reload

On `session_start`, scan Pi custom entries and the small control record. If the current session is a bridge session:

- restore bridge mode;
- reconnect from the last Durable cursor;
- rebuild missing transcript entries from Durable;
- update the title/status;
- never trigger the host model.

Start sockets, timers, and watches only from `session_start` or a command. Close them idempotently in `session_shutdown`.

### Disconnect

Add `/agent-disconnect`.

The command:

1. stops the watch client and transient widgets;
2. leaves Durable work and the file grant active;
3. switches back with `ctx.switchSession(returnSessionPath)`;
4. uses only the replacement context after the switch.

If the return session no longer exists, notify the user and create a normal host Pi session rather than leaving input interception enabled. Disconnect must never call Durable abort.

### Detached status

After returning, show a small extension status such as `local: working`, `local: blocked`, `local: idle`, or `local: offline`. A low-frequency status poller may start after first use and must stop on `session_shutdown`.

## 4. Reusing Pi's native interface

### Input routing

Register an `input` handler. While bridge mode is active:

- intercept only `interactive` input;
- forward text and the current grant ID to Durable;
- return `{ action: "handled" }` so the host model does not run;
- let extension commands run normally, since Pi checks them before `input`;
- ignore extension-injected input to prevent loops;
- append no optimistic transcript message—the Durable watch is the authoritative acknowledgement.

Normal Enter submits immediately when Durable is idle and defaults to a follow-up when it is busy. Do not silently interpret ordinary text as a steer. Provide explicit commands for steering.

Images are out of scope for the first milestone because the current adapter accepts string content. Reject them clearly rather than dropping them. Add Durable image fitting later if needed.

### Commands

Add bridge-aware commands:

- `/agent-goal [objective]` — open the existing structured goal template, confirm, and durably submit it;
- `/agent-steer [text]` — steer the active run;
- `/agent-followup [text]` — queue work after the active run;
- `/agent-status` — show full Durable state;
- `/agent-abort` — explicitly confirm and abort Durable work;
- `/agent-reset [handoff]` — confirm and reset Durable model context while preserving transcript/files;
- `/agent-disconnect` — return to the saved host Pi session;
- `/agent-release` — release the project grant only when Durable is idle.

Do not override Pi's existing `Ctrl+G` external-editor binding or duplicate its editor/navigation keybindings. Optional shortcuts may invoke the explicit Durable commands, but commands remain the canonical interface.

### User `!` commands

Bridge mode must intercept `user_bash`; otherwise `!command` would run on the host laptop, violating the sandbox boundary.

Add a bounded authenticated container endpoint for user-invoked shell commands in `/work/project`, or disable `!` commands in bridge mode until that endpoint exists. Never implement this by executing a shell through the host extension. Preserve output truncation, cancellation, timeout, and exit-code behavior.

### Built-in Pi commands

Some built-in commands still refer to the host Pi session:

- `/model` and thinking controls do not change Durable's model;
- `/compact` compacts the bridge cache, not Durable;
- `/tree` navigates host custom entries, not the Durable task graph.

Show a persistent bridge status/header that makes this distinction clear. Prefer dedicated Durable commands over attempting to reinterpret every built-in Pi command. A future Pi core backend interface could remove this mismatch, but maintaining a Pi fork is not part of this plan.

## 5. Transcript and live-state rendering

### Committed transcript

Register entry renderers for extension-owned types such as:

- `local-agent-user`;
- `local-agent-assistant`;
- `local-agent-tool`;
- `local-agent-system`;
- `local-agent-completion`.

Use `pi.appendEntry()` so these records render in Pi but never enter the host model context. Each record stores the Durable conversation ID and immutable Durable entry ID. Before appending, reconstruct the seen-ID set from the current Pi branch to make reconnects idempotent.

Renderers should:

- use Pi's theme;
- remain compact by default;
- support Pi's expanded view for tool details;
- cap output at 50 KiB or 2,000 lines;
- clearly distinguish pending, success, error, aborted, passed, and blocked outcomes.

Durable is the source of truth. The bridge cache can always be rebuilt and must not be used to decide whether a goal completed.

### Partial output

Do not append one Pi entry per partial token or tool-output commit. Use a transient widget for `pi.live`:

- current assistant partial text;
- current tool and bounded output tail;
- retry/compaction state;
- steering/follow-up queue counts.

When Durable commits an immutable transcript entry, clear the corresponding live widget and append one final custom entry.

### Scrolling and history

Use Durable's `ConversationTranscript` semantics server-side or mirror them in the protocol:

- initial window with newest committed entries;
- opaque resume cursor;
- explicit “load earlier” and gap records;
- reconnect from the last seen Durable entry ID;
- full resync when the cursor is no longer valid.

Pi remains responsible for terminal scrolling and transcript layout. The extension does not implement a separate scrollable console.

## 6. Container adapter protocol

Preserve current endpoints and add a stable frontend protocol instead of exposing raw Durable internals.

### Snapshot

Add `GET /session` returning a normalized view:

```json
{
  "ready": true,
  "conversationId": "...",
  "busy": true,
  "phase": "tool",
  "workspace": { "grantId": "...", "containerPath": "/work/project" },
  "queue": { "steering": 0, "followUps": 1 },
  "cursor": "opaque-cursor",
  "entries": [],
  "live": {}
}
```

Normalize entries into a versioned protocol containing role, text, timestamp, tool input/result, diagnostics, usage where useful, and Durable entry ID. Keep bulky schemas and internal task records out of default responses.

### Watch stream

Add authenticated `GET /events?after=<cursor>` using SSE or bounded long polling backed directly by `root.watch()`.

The server should:

- send the current normalized view at attachment;
- emit committed transcript, `pi.live`, inbox, usage, and agent changes;
- heartbeat so power loss is detected promptly;
- resume from the last Durable cursor;
- return an explicit resync event for a stale/gapped cursor;
- close the Durable watch when the client disconnects.

Do not create another durable event log. Durable entries and documents remain authoritative.

### Mutations

Keep request IDs for idempotent admission. Extend submission requests with `grantId`; reject admission if the active grant changed after the user composed the request.

Add or retain endpoints for:

- input with idle/busy policy;
- explicit steer;
- explicit follow-up;
- abort;
- reset/handoff;
- status;
- bounded user bash, if enabled.

Validate all bodies and continue enforcing bearer authentication, localhost Host/Origin checks, request-size limits, and no permissive CORS.

## 7. Read-write project grants

### Boundary

Do not mount the whole home directory, `~/Documents`, `/persist`, secrets, credentials, D-Bus, Podman, or Nix daemon sockets. A read-write grant gives the model authority to damage everything under that project, so it must be narrow, visible, and revocable.

Use one active grant at a time. Initially allow only:

```text
/home/prajasekar/Documents/projects
```

The controller must:

- canonicalize with `realpath`;
- require the path to be the allowlisted root or a descendant;
- reject state/control and configured sensitive paths;
- reject non-directories and paths not owned by the expected user;
- use argument arrays, never shell interpolation;
- return canonical host and container paths for confirmation;
- refuse switching/release while Durable is busy;
- log grant lifecycle without file contents or tokens.

### Host controller

Add a root-owned `local-agent-control` service with a Unix socket under `/run/local-agent-control/`, accessible only to `root:local-agent-api`. Authenticate with Unix peer credentials rather than another bearer token.

Operations:

- `GET /grant`;
- `POST /grant` with `{ "path": "...", "mode": "rw" }`;
- `DELETE /grant` while idle;
- optional deferred release after idle.

The host Pi extension requests grants; the container cannot grant itself access.

### Mount layout

Reserve:

```text
/persist/local-agent/work/project
/work/project
/persist/local-agent/control/grant.json
```

Expose the work bind with one-way recursive host-to-container propagation (`rslave`/`rbind`, after validating the pinned Podman behavior). The controller bind-mounts only the selected source onto the fixed project target. Container-created mounts must not propagate back.

Use `nodev,nosuid`. Keep execution enabled for builds/tests unless the user selects a document-only no-exec grant.

Use an id-mapped mount so host UID 1000 appears writable to container UID 65532 without changing host ownership. Prototype against the pinned kernel, util-linux, Btrfs, and Podman. Fail closed if it is unsupported; never use recursive `:U` chown on a real project. The fallback is a managed copy plus explicit diff/apply review.

### Lifecycle

Set the Durable cwd to `/work/project`. Grant switching is allowed only while idle and requires a confirmed Durable reset/handoff so context from project A cannot silently modify project B.

Disconnecting the Pi bridge does not release the grant. Explicit release or release-after-idle does. AC stop leaves the host mount but no agent process; reconnect resumes with the same grant.

Before granting a Git repository, display branch and dirty state and offer an explicit host-owned checkpoint. Warn that the container can still modify or delete any file inside the grant.

## 8. Code organization

```text
config/pi/extensions/local-agent/
  index.ts                 # commands, bridge lifecycle, input/user_bash hooks
  client.ts                # authenticated mutation/snapshot client
  watch.ts                 # SSE reconnect and cursor handling
  bridge-state.ts          # bridge session metadata and seen Durable IDs
  render.ts                # custom entry renderers and live widget
  control-client.ts        # Unix-socket grant client

config/local-agent/app/src/
  index.ts                 # HTTP route wiring
  protocol.ts              # normalized versioned frontend records
  watch.ts                 # Durable watch to SSE/long-poll adapter
  validation.ts            # request, cursor, and grant validation

config/local-agent/control/
  index.ts                 # narrow privileged grant service
  validation.ts            # canonical path and allowlist checks

config/local-agent/default.nix
  # package wiring, control socket/service, propagation setup, fixed project target
```

Split server construction from process startup so protocol behavior can be integration-tested with temporary storage and sockets.

## 9. Implementation sequence

### Phase 1: bridge session over polling

1. Add normalized `GET /session` using the existing Durable view.
2. Add bridge state, entry renderers, and the `input` interception mode.
3. Implement `/agent-connect`, `/agent-goal`, follow-up/steer, abort/reset, and `/agent-disconnect`.
4. Initially poll the normalized snapshot every 750–1,000 ms.
5. Use the existing isolated `/work` workspace and disable `!` in bridge mode.

This validates the native Pi bridge before changing the filesystem boundary.

### Phase 2: Durable watch transport

1. Expose `root.watch()` over SSE or bounded long polling.
2. Add cursor resume, gap handling, and live widgets.
3. Verify no duplicate custom entries after reconnect, reload, or host session switching.
4. Add bounded container-side user bash and bridge `user_bash` only after cancellation and truncation work correctly.

### Phase 3: project grant prototype

1. Prototype one-way mount propagation and an id-mapped read-write grant with disposable files.
2. Verify container create/write/rename/delete is visible on the host while UID/GID/modes remain unchanged.
3. Verify paths outside the grant are inaccessible and container submounts cannot propagate out.
4. Fall back to managed copy/diff/apply if the pinned stack cannot meet these requirements.

### Phase 4: controller and polish

1. Implement the Unix-socket grant controller and declarative roots.
2. Integrate grant selection into `/agent-connect [path]`.
3. Bind submissions to grant IDs and prevent busy switching.
4. Add detached completion notifications and release-after-idle.

## 10. Verification

### Automated

- Bridge state restoration and session replacement lifecycle tests.
- `input` routing tests proving the host model is never invoked in bridge mode.
- `user_bash` tests proving commands never execute on the host.
- Request-ID reuse, authentication, timeout, reconnect, and stale-cursor tests.
- Entry deduplication, renderer width, truncation, malformed-event, and live-widget tests.
- Container API tests for snapshot/watch normalization, steer/follow-up, reset, abort, grant mismatch, and watch cleanup.
- Grant validation tests for `..`, symlinks, ownership, disallowed roots, sensitive paths, and shell metacharacters.
- Disposable mount integration tests asserting bidirectional writes and unchanged ownership.

Run at minimum:

```sh
nix flake check
nix build .#nixosConfigurations.pradtop.config.system.build.toplevel
nh os test .
```

Never run `nh os switch .` from the agent.

### Manual acceptance

1. Connect from this repository and verify Pi switches to a clearly named bridge session.
2. Type normal messages and verify only the Durable agent responds; the selected host model receives no request.
3. Confirm native Pi editing, external editor, scrolling, theme, reload, and session controls still work.
4. Verify `!command` is blocked or executes inside the container, never on the host.
5. Submit a goal, disconnect, use the original host Pi session, then reconnect and see committed and live progress.
6. Unplug during generation and a file write; verify API disconnection, container/GPU stop, valid files, and durable resume after reconnect.
7. Reject grants for `/home/prajasekar`, `/persist/secrets`, a symlink escape, and a second project while busy.
8. Verify host ownership/modes after agent create/edit/delete operations.
9. Release after idle and verify the project is no longer visible inside the container.
10. Confirm `/agent-disconnect` never aborts Durable work or changes the original host Pi model/session.

## 11. Non-goals

- No custom terminal console or duplicate editor/keybinding implementation.
- No direct host exposure of llama.cpp as the primary solution.
- No second coding agent inside the container.
- No patch or fork of Pi core for a true backend interface.
- No whole-home or credential mounts.
- No host shell execution broker for the model or `!` commands.
- No second durable event log.
- No automatic application of managed-copy changes without review.
- No grant switch while Durable work is active.
- No claim that a container protects a granted project from destructive model actions.
