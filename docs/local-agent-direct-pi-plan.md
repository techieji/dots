# Direct Pi in the local-agent container

Status: implemented declaratively; activation and live project-mount/power acceptance are pending. Supersedes the interaction design in `local-agent-interactive-plan.md` and the Durable layer in `local-agent-sandbox-plan.md`.

Implementation checklist: [local-agent-direct-pi-implementation.md](local-agent-direct-pi-implementation.md).

## Goal

Run one host command from an existing project:

```sh
cd /home/prajasekar/Documents/projects/example
local-pi
local-pi -- -c  # continue this project's saved Pi session
local-pi --project /home/prajasekar/Documents/projects/other
```

`local-pi [--project PATH] [-- PI_ARGUMENTS...]` uses the current directory by default. It grants that narrow host directory to the container and opens stock interactive Pi using the local Qwen model. Arguments following `--` refer to the container environment.

**Keep the existing direct project-mount mechanism.** Files are not staged or copied: container edits immediately change the original host files. Show the canonical path and obtain confirmation before establishing or changing a read-write grant. Warn that the agent can delete anything within that project.

## Architecture

```text
host terminal: local-pi
    ├── existing Unix-socket grant controller
    │     └── validated, ID-mapped project bind mount
    └── restricted sudo exec helper
          └── podman exec -it → Pi (65532:977, granted project cwd)
                                 ├── tools edit host project directly
                                 ├── persistent project-specific Pi state
                                 └── local llama-server → Qwen3 + Vulkan

existing power controller → starts/stops the container
```

No host Pi bridge, Durable harness, agent HTTP API, SSH, or custom TUI.

## Keep

- NixOS module, root-owned Podman container, pinned llama.cpp/Qwen model and Vulkan render node.
- Network isolation, read-only root, dropped capabilities, no-new-privileges, resource/log limits, temporary storage, and existing coding tools.
- Existing power controller, AC/resource gates, sleep hook, manual pause, and bounded shutdown.
- `config/local-agent/control/`: peer-authenticated grant controller, canonical-path/ownership validation, ID-mapped bind mounts, and one-way mount propagation.
- One active grant at a time, limited to user-owned directories under `/home/prajasekar/Documents/projects`. Never mount the whole home or use recursive `:U` chown.
- Host Pi and unrelated web-search/Codex usage extensions.

## Remove

- `config/local-agent/app/`: Durable, SQLite scheduler, HTTP/SSE, custom completion gate.
- `config/pi/extensions/local-agent/` and local-agent-only tests/packaging: bridge commands and UI.
- Agent API token generation, API socket mounts, port 8787 proxy, and their dependencies.
- The grant controller's dependency on the removed Durable `/session` endpoint.

Keep the **grant control socket** and its access group; they are distinct from the removed agent API socket. Do not automatically delete legacy data, tokens, or workspace contents.

## Change

### Container and model

Install locked `pkgs.pi-coding-agent`. Simplify the entrypoint to run llama-server under the existing init; Pi is started separately by exec. Inference failure must terminate the container.

Configure Pi with provider `llamacpp`, endpoint `http://127.0.0.1:8080/v1`, placeholder key `local`, model `Qwen3-8B-Q4_K_M.gguf`, context 8192, output limit 2048, and existing Qwen compatibility settings. Verify compaction headroom against this small context and the pinned Pi version.

Mount a new dedicated `/persist/local-agent/pi-state` for Pi state, not the legacy Durable state directory. Use `PI_OFFLINE=1`; do not forward host `.pi`, cloud credentials, SSH agents, or provider settings. Keep model configuration declarative and read-only while sessions/settings/trust remain writable.

### Project identity and persistence

Extend grant metadata with a stable workspace ID derived from the canonical host path. Use that ID for:

- container cwd: `/work/projects/<workspace-id>`;
- Pi configuration/state directory: `/pi-state/<workspace-id>`.

Adapt the existing ID-mapped mount target accordingly. Expose only the active project mount, not prior grants. Separate Pi state directories prevent accidental reuse of another project's session or trust decision; they are not a security boundary between processes sharing the container identity. Parent-directory trust decisions must not silently authorize another project's resources.

Retain grant metadata and mount propagation rather than adding a second project-management service. A grant may remain mounted after Pi exits; switching or release is allowed only once its workload has ended. No separate user-facing release command is required for the initial CLI.

### Command and privileges

Provide a thin host wrapper and an immutable, fixed-purpose privileged exec helper. The helper calls the shared grant-controller implementation under the same reservation lock; the existing Unix control service remains available without adding another launch protocol. Authorize only that helper for the intended user, never arbitrary Podman commands or the root Podman socket.

The launch sequence must:

1. Canonicalize/validate the requested path through the controller and confirm the read-write grant.
2. Atomically coordinate grant selection with acquisition of an exclusive interactive-session reservation.
3. Verify the running managed container ID and wait for llama.cpp health with a bounded timeout.
4. Execute a fixed in-container launcher as 65532:977, using cwd and state identity from root-owned grant metadata.
5. Pass Pi arguments as argv after the fixed executable, forward only required terminal variables, and return Pi's exit status.

Use absolute host executables and a sanitized environment. Require a TTY. Never bypass power gates or start services behind the power controller's back.

### Replace Durable busy checks

Retain the controller but replace its HTTP busy query with exclusive session coordination shared with the exec helper. Reserve the grant **before** launching Pi, and keep it reserved until Pi and its tool workload have ended. A check-then-exec sequence or a lock acquired only after exec is insufficient.

Use kernel-backed locking and verify workload termination; stale PID files alone are insufficient. Reject a second invocation and all grant switching/release while reserved. If terminal/client loss leaves container processes alive, fail closed on grant changes until bounded cleanup has finished. The controller must never assume that losing the host client means the container workload is gone.

Prefer a small shared lifecycle implementation over a new daemon or durable job database. Test races, failed launches, container restart, and abrupt disconnection explicitly. Container-local locks are convenience, not protection against the agent running under the same UID.

## Lifecycle and limitations

- Pi exits when the user quits. Terminal loss must clean up the exec workload; verify pinned Podman behavior and add a small session supervisor if required.
- Power/resource shutdown kills Pi and its tools. JSONL history persists, but requests and shell commands do not automatically resume.
- Interrupted writes may leave partial host files; neither session persistence nor bind mounting provides transactional recovery. Review Git changes and use normal backups.
- No Durable transcript import, background scheduling, tmux, rootless migration, or host command broker.
- The model stays loaded while the existing power controller permits the container to run, even after Pi exits.
- Containers share the host kernel. The agent can damage the granted project and its own writable state.

## Migration and acceptance

Pause and stop the old workload with user approval before switching. Back up stopped Durable state and grant metadata. Preserve existing project data/ownership. When adapting legacy mount targets, inspect and unmount only known grants after stopping consumers; never recursively delete or move a mounted host project.

Keep old data and tokens outside the new container mounts for rollback. Do not automatically import host Pi state or copy projects.

Success: `local-pi` opens native Pi in the selected host project; edits appear immediately with unchanged host ownership; sessions resume for the correct project; concurrent launch and grant switching are blocked safely. Verify terminal controls, cleanup, power interruption, narrow filesystem access, and absence of the old agent API/bridge. The grant controller remains available.
