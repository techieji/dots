# Direct Pi implementation and acceptance

Design authority: [local-agent-direct-pi-plan.md](local-agent-direct-pi-plan.md).

Status: implementation complete in the working tree; **not activated**. Existing deployed services/data were not interrupted or migrated. Unrelated staged/unstaged work is preserved.

## Implemented

- [x] Install pinned Pi alongside existing local llama.cpp/Qwen inference and coding tools.
- [x] Simplify the entrypoint to inference only, retaining tini, hardening, resource limits, AC/resource controller, and sleep behavior.
- [x] Add `local-pi [--project PATH] [-- PI_ARGUMENTS...]`, defaulting to the host cwd, with explicit confirmation for changed/new grants.
- [x] Retain the peer-authenticated grant controller, allowed-root/ownership checks, ID-mapped bind mounts, and one-way propagation.
- [x] Pin and revalidate the mount source via a passed directory FD; disable mount path recanonicalization.
- [x] Use `/persist/local-agent/projects/<path-hash>` → `/work/projects/<path-hash>` and a separate `/persist/local-agent/pi-state/<path-hash>` for sessions/config/trust.
- [x] Add an immutable, sudo-scoped helper: sanitized environment, fixed managed container/UID/cwd, bounded readiness checks, argv-only argument forwarding, and no generic Podman access.
- [x] Coordinate grant selection and execution with a root-owned exclusive reservation; ambiguous cleanup blocks further grant changes.
- [x] Supervise Pi with a Linux subreaper, tool-descendant cleanup, and a renewable 12-second lease for host-client loss.
- [x] Configure local model compatibility and initial 2048-token compaction/branch-summary reserves for the 8192-token context. Immutable model JSON is linked into writable project state; the agent can replace its own symlink.
- [x] Remove Durable application/API/SSE, token generation, host API proxy, bridge extension, and obsolete tests/packaging. Keep the grant socket/group.
- [x] Avoid mounting or modifying old Durable state, old staging trees, host credentials, or host Pi configuration.
- [x] Add the `local-agent` flake check and document migration, invocation, failure recovery, and rollback in `config/local-agent/README.md`.

## Verification performed

- [x] 20 Python tests: canonical-path/ownership rejection, stable project IDs, FD-based mount argv, legacy-grant rejection, reservation concurrency/stale state, unsafe control-directory rejection, helper parsing/identity/environment, readiness failures, lease expiration, and cleanup of detached descendants.
- [x] `nix flake check "path:$PWD"`.
- [x] `nix build --no-link "path:$PWD#nixosConfigurations.pradtop.config.system.build.toplevel"`.
- [x] `git diff --check` and packaged shell checks during the Nix build.
- [x] Isolated rootless image smoke: Pi lists the configured local model without credentials/network access.
- [x] Isolated rootless PTY smoke: stock Pi starts with the local model selected and `/quit` returns zero.
- [x] Isolated rootless client-loss smoke: terminate the host client during `!sleep 60`; the container session exits 129 through watchdog cleanup.

The image smoke tests did **not** run a second GPU/model workload or change the deployed root-owned container. Local model discovery/TUI startup is not verification of actual model responses or compaction quality.

## Pending: approved migration and temporary activation

Use `sudo bash scripts/migrate-local-agent --dry-run`, then `sudo bash scripts/migrate-local-agent` from the repository root. The script automates the steps below, builds before downtime, pins recovery paths, and leaves the agent paused unless `--resume` is requested on AC. Bash syntax, ShellCheck, help, and non-root rejection were tested; privileged migration has not been executed.

The running previous services remain active. Noninteractive sudo requires a password, and safe migration also requires a maintenance window. Do not activate over an active task.

- [ ] Record deployed configuration/store path, grant metadata, mount table, and rollback setup.
- [ ] With user approval, set manual pause and stop the old container and controller.
- [ ] Back up the stopped SQLite directory including WAL/SHM files, grant metadata, and token to restrictive storage outside new mounts. Preserve all original project data/ownership.
- [ ] Inspect/unmount only known legacy grant/propagation targets after stopping consumers. Fail closed on unexpected/busy mounts; never delete or move a mounted host project.
- [ ] Move the backed-up legacy grant record out of the live control directory. The new controller intentionally rejects legacy metadata.
- [ ] Run `nh os test .` in an authorized interactive environment, keeping manual pause until checks are complete.
- [ ] Resume on AC when approved; allow the existing controller to start the workload.

## Pending: live acceptance

- [ ] From disposable project A, grant access and verify actual ID-mapped propagation, immediate read/create/edit/rename/delete on the host, and unchanged UID/GID/modes.
- [ ] Verify real local-model streaming, tool calls, and compaction with the configured 8192-token context.
- [ ] Quit/resume using `local-pi -- -c`; select project B and verify no accidental reuse of A's session/trust identity.
- [ ] Verify concurrency rejection and switch/release blocking against the deployed controller/helper, including failed startup and terminal loss.
- [ ] Verify terminal resize/cancellation and no unintended tool descendants after normal exit, disconnection, or restart.
- [ ] Verify host files outside the grant, secrets, credentials, D-Bus, and Podman/Nix sockets are unavailable.
- [ ] Confirm port 8787/agent API sockets are absent while the grant control socket remains; confirm unrelated host Pi extensions still load.
- [ ] Perform user-controlled unplug/replug and suspend/resume checks. Inspect interrupted files; never promise atomic writes or resumed shell commands.

## Rollback and safety

Follow `config/local-agent/README.md`: pause/stop the new workload, inspect/unmount its known project target, restore the recorded prior configuration and grant setup, then resume only after verification. Do not overwrite project files or a live database. Keep old database/token backups until cleanup is separately approved.

Never run `nh os switch .` or delete past bootloader generations. Report disk-space problems rather than deleting generations. Completion of live acceptance remains distinct from a successful build.
