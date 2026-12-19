# Local Pi container

Run stock Pi against local Qwen3 inference, with direct read-write access to one selected host project:

```sh
cd ~/Documents/projects/example
local-pi
local-pi -- -c
local-pi --project ~/Documents/projects/another -- -r
```

The command confirms new/changed grants. Pi tools and `!` commands run inside the container, but edits affect the original host project immediately. The existing ID-mapped bind mount preserves host ownership; no staging, recursive chown, or automatic Git checkpoint is performed. Review/back up important work before granting access.

## Boundaries and lifecycle

- Only canonical, user-owned directories under the configured project root are eligible. One project and one interactive session are active at a time.
- A root-owned shared reservation blocks grant switching/release during startup, Pi execution, and cleanup. Unconfirmed cleanup fails closed.
- Pi runs as 65532:977 in `/work/projects/<path-hash>`; independent per-project configuration/session/trust state lives in `/pi-state/<path-hash>`.
- Host Pi credentials, home, SSH agent, Podman/Nix sockets, and legacy Durable state are not mounted. Project-local extensions can execute inside the container after Pi trust approval.
- Project state separation prevents accidental session/trust reuse; it is not adversarial isolation between processes sharing a UID.
- The container has no external network. Dependencies/tools must already be installed in the image. The local model is exposed only on container loopback.
- The existing power controller runs inference only after stable AC and resource gates. `local-pi` never starts services or bypasses those gates. Inference remains loaded after Pi exits while those gates permit it.
- Exiting Pi cleans up tool descendants. A 12-second renewable container lease terminates the workload after host-client loss; cleanup confirmation or container shutdown is required before another grant operation.
- Battery, sleep, manual pause, low memory, or low disk stops the container. Resume JSONL history using `local-pi -- -c`; interrupted commands do not resume. Interrupted project writes may be partial.
- The generated model definition is immutable image content, linked into mutable Pi state. The agent can replace its own configuration symlink/settings. Initial compaction and branch-summary reserves are 2048 tokens for the 8192-token context.

The privileged helper can only execute the packaged container launcher in the managed container. It does not grant generic Podman/socket access or execute caller-supplied host commands. Pi arguments after `--` and referenced file paths belong to the container.

## Inspect and pause

```sh
systemctl status local-agent-power local-agent-control podman-local-agent
journalctl -u local-agent-control -u podman-local-agent
sudo touch /persist/local-agent/manual-pause
# Resume only when desired and on AC:
sudo rm /persist/local-agent/manual-pause
```

Persistent Pi state is `/persist/local-agent/pi-state`. Grant metadata is `/persist/local-agent/control/grant.json`. The grant controller's peer-authenticated Unix socket remains at `/run/local-agent-control/control.sock`; the old agent API, token service, SSE bridge, and port 8787 are removed.

If cleanup is unconfirmed, retry after the lease expires. If it remains blocked, pause and stop the container through normal administration, then retry after restarting on AC. Do not delete reservation metadata to bypass an active workload.

## One-time migration (requires an approved maintenance window)

Building this configuration does not migrate or activate it. Do not activate over an active Durable task.

From the repository root, use the root-only migration script:

```sh
sudo bash scripts/migrate-local-agent --dry-run
sudo bash scripts/migrate-local-agent
# Optional: resume via the power controller on AC after activation:
# sudo bash scripts/migrate-local-agent --resume
```

The real run builds before downtime, asks for explicit interruption approval, saves root-only backups and pinned previous/target system paths under `/persist/local-agent-migrations`, retires the old grant, and temporarily activates using the built system's `switch-to-configuration test` entrypoint (equivalent activation mode to `nh os test`). It does not select a new boot generation. `--system /nix/store/...-nixos-system-pradtop-...` uses an already built system instead. `--yes` skips the interruption prompt only when downtime has already been approved.

By default it leaves manual pause set; `--resume` clears only a pause created by the script and requires AC. A failure after downtime leaves the agent paused, with recovery instructions in the backup directory. It rejects already-migrated/ambiguous mount layouts rather than attempting destructive cleanup. Old state and the API token remain intact; no project contents are copied or deleted.

The equivalent manual steps are:

1. Record the currently deployed system/store path, active grant, and `findmnt` output for `/persist/local-agent/work`. Preserve that configuration for rollback.
2. Set manual pause and stop `podman-local-agent` and the old `local-agent-control` service. Confirm the workload is stopped.
3. Create a restrictive, root-only backup directory outside container mounts. Copy the stopped `/persist/local-agent/state` directory (including any SQLite WAL/SHM files), grant metadata, and API token into it. Never copy credentials into this repository or print their contents.
4. Inspect mounts. Unmount only the known legacy `/persist/local-agent/work/project` bind and then its propagation parent if appropriate. Do not recurse into, delete, or move the mounted host project. On unexpected/busy mounts, stop and investigate.
5. After backing it up, move the legacy `grant.json` out of the live control directory into that backup. The new controller deliberately rejects legacy grant records instead of silently reusing an old mount. Keep original workspace/state/token files; they are not mounted by the new image.
6. Temporarily activate the reviewed configuration using `nh os test .` in an interactive terminal. Leave manual pause set until activation and migration checks are complete.
7. Clear manual pause on AC when ready, and run `local-pi` from a disposable project. Confirm ownership, session continuation, and power behavior before granting important work.

The new mount root is `/persist/local-agent/projects`; only its active hashed child is granted. This avoids exposing legacy staging files or mounts. New Pi state is separate from Durable SQLite state; no transcript conversion is performed.

Rollback: pause/stop the new container and controller, inspect/unmount its active project bind, restore the recorded previous configuration and backed-up grant metadata, and re-establish the previous mount using the old controller before resuming. Do not overwrite original project files or a live database. Retain all backups until the user approves cleanup.

## Validation

```sh
nix flake check "path:$PWD"
nix build --no-link "path:$PWD#nixosConfigurations.pradtop.config.system.build.toplevel"
```

The `local-agent` flake check runs grant validation, reservation, helper argument/identity, and Linux descendant-cleanup tests. Full TTY, actual ID-mapped mounts, real inference/compaction, and physical power/sleep checks also require runtime acceptance after authorized activation.
