# Local background agent: simplified implementation plan

Historical design: the Durable/API layer is superseded by [direct Pi access](local-agent-direct-pi-plan.md). Sandbox, inference, project mounts, and power controls are retained. The status and implementation notes below describe the former system, not replacement activation status.

Status: implemented declaratively on 2026-12-04. The NixOS configuration, container image, pinned model, Pi Durable service, API, persistence, and AC controller build successfully. Temporary activation was attempted with `nh os test .` but could not proceed because sudo required an interactive terminal; no configuration was activated. This revision supersedes the VM/custom-scheduler proposal and incorporates the useful findings from [the research comparison](local-agent-sandbox-research.md).

## 1. Decision: reuse durability, keep the sandbox small

Use **Pi Durable + its SQLite backend**, **one Podman container**, and **llama.cpp with Vulkan if benchmarks justify it**. A small host systemd service controls execution from AC power state.

The three requirements are:

1. Persist conversations, queued work, progress, and workspace files across restarts.
2. Run agent tools in an isolated environment without access to the user's files or credentials.
3. Run a local model efficiently, and stop background work on battery.

**Do not build** a second task database, custom recovery engine, VM image/QMP controller, host API gateway, distributed scheduler, subagent system, or event-replay service.

### Deliberate simplifications

- **Battery pause means stop-and-resume from durable state**, not preserving every live process in RAM. This releases model memory and avoids treating CPU freezing as GPU cancellation. On reconnect, Pi Durable recovers interrupted work; inference may repeat its interrupted request. A live shell command does not survive. This changes the original live-freeze semantics explicitly.
- The localhost web server lives in the agent container and is unavailable on battery. Clients retry after reconnect; there is no always-on host inbox or gateway in v1.
- Start with one root conversation and its built-in queued submissions. A set of goals can be submitted in order; no priority/dependency scheduler is needed.
- Containers share the host kernel and are **not VM-equivalent isolation**. This is the performance/simplicity tradeoff. If stronger protection against malicious guest code is required, revisit a VM rather than claiming container hardening solves that threat.

## 2. Hardware basis

Observed and minimally benchmarked on 2026-12-04:

| Resource | Observation | Initial choice |
| --- | --- | --- |
| CPU | Ryzen 7 PRO 7840U, 8 cores / 16 threads, AVX2/AVX-512 | CPU baseline with 4–6 inference threads |
| RAM | 58 GiB usable; 33 GiB available at inspection | One model and one active agent |
| GPU | Integrated Radeon 780M; `/dev/dri/renderD128` present | Benchmark llama.cpp Vulkan early |
| Disk | 499 GiB Linux Btrfs partition, about 181 GiB free | Small model collection and bounded workspace |
| Persistence | Root/home on tmpfs, explicit `/persist` | Store all durable agent data under `/persist/local-agent` |
| Power | AC and USB supplies inspectable through sysfs; UPower enabled | Host-owned AC gate |
| Runtime | Podman enabled; systemd 261; cgroup v2 | Reuse existing container/service infrastructure |

Inspection used `lscpu`, `free`, `lsblk`, `lspci`, `df`, power-supply sysfs, and `configuration.nix`. Available memory/storage are snapshots. The machine was on battery during the original inspection; recheck before benchmarks. The iGPU shares RAM; a render node does not establish usable Vulkan performance or a dedicated VRAM budget.

## 3. Minimal architecture

```text
Host client -> 127.0.0.1:8787
                |
        single Podman container
          small TypeScript HTTP adapter + Pi Durable + SQLite
          built-in coding tools -> /work
                |
          http://127.0.0.1:8080/v1 (container loopback)
                |
          llama-server + read-only model weights
          Radeon render node (Vulkan only)

Host AC controller -> starts/stops one container service
/persist/local-agent -> state/, work/, models/
```

Use one container for a single image, network namespace, and start/stop lifecycle. Agent tools and inference share the sandbox: tools can access the GPU when enabled and interfere with inference. Accept this simplicity tradeoff; there is no security boundary between those processes.

- **Agent:** pinned Node runtime and compatible `@earendil-works/pi-durable`, `pi-ai`, and `chord`; minimal Git/shell/project tools; a small HTTP adapter in the same process as the harness.
- **Inference:** pinned llama.cpp, Mesa Vulkan userspace, and one GGUF model in the same image. Bind llama-server to container loopback on port 8080; publish no model port on the host.
- **Lifecycle:** a small entrypoint under a minimal init starts llama-server, waits for readiness, then starts the harness/API. Forward shutdown signals and reap children. If either main process exits unexpectedly, terminate the other and exit the container; let the AC-gated host service handle recovery.
- **Host:** one NixOS module defining the container, persistence, resource limits, network restrictions, and a small power-control service. Use systemd's supervision instead of inventing a second watchdog daemon.

Run the container with no network interface. Agent-to-model traffic stays on container loopback. The HTTP adapter listens on a bind-mounted Unix socket, and a host `socat` transport exposes that socket only on `127.0.0.1:8787` while the container service runs. This avoids relying on an “internal” container network, whose published-port behavior proved unsuitable during runtime validation, while denying container access to host/LAN/Internet traffic, including IPv6 and DNS. Preinstall dependencies and stage selected task inputs before running.

## 4. Pi Durable replaces custom persistence and scheduling

Pi Durable is a separate experimental framework, **not a switch on the installed pi coding-agent CLI**. The installed CLI documentation previously inspected was 0.80.10; upstream Durable's package metadata inspected for this revision reports 1.8.0 and Node >=22.19.0. Pin a tested compatible package set and lockfile; do not upgrade the host's interactive pi as a side effect.

Use these existing facilities:

| Need | Reuse |
| --- | --- |
| Persist conversations and work | `openNodeSqliteStorage` and `Harness.open` |
| Resume after restart | `harness.resume()` after AC/model readiness gates |
| Queue goals and user guidance | Root conversation's built-in inbox, follow-ups and steers |
| Deduplicate client retries | Submission `requestId` |
| Read/write/edit/bash | `CodingTools` and `NodeExecutionEnv` inside the container |
| Bound runaway work | `maxTurns`, retry limits, restart limits |
| Inspect progress | Conversation views, entries, and built-in live state |
| Compact long context | Built-in compaction, tuned to the actual small-model context |

Important limitations:

- A single process owns the writable harness storage. Run one replica, enforce a lifetime process lock, and route all HTTP access through it.
- Submitting or waiting can start scheduling too; omitting `resume()` is not an execution gate. The host must keep the container stopped on battery.
- Interrupted model requests may be retried. Interrupted tools replay only according to their declared replay policy. Audit the pinned coding tools; do not mark arbitrary bash commands replay-safe.
- Submission deduplication does **not** make shell side effects exactly-once. After interruption, inspect files/tests before retrying changes. No unattended remote writes, deployments, purchases, or pushes.
- SQLite's documented default is WAL with `synchronous=NORMAL`: process-crash recovery is supported, but the latest commits can be lost on host/power failure. Accept and document that v1 tradeoff; if stronger commit durability is required, configure and test FULL synchronization using a supported adapter path. Do not promise zero-loss power-failure recovery.
- Back up using SQLite's backup mechanism or with the application stopped; do not copy just the live main database while ignoring WAL files.
- Experimental API/storage upgrades need a backup and recovery smoke test. Do not auto-update this service.

### Enough structure for long-term work, not a new task platform

Submit a goal with explicit acceptance criteria and a request ID. Ask the agent to work incrementally, test each meaningful change, and leave `PROGRESS.md` with what changed, test results, unresolved issues, and the next action. Use local Git checkpoints in a sandbox-only clone.

Keep original user requirements in the transcript; a model-written checklist is not independent proof of completion. Review patches before applying them to host projects, especially executable configuration, package scripts, and CI files. Do not export sandbox `.git/hooks` into host repositories.

The built-in tool loop continues within a run and queued goals continue afterward. Runs have no hard turn count: task prompts tell the model to continue until acceptance criteria pass or a concrete blocker is recorded. A final model answer still settles the run; use an explicit follow-up when further work is wanted rather than silently resubmitting forever after completion.

Configure sequential tools, no turn limit, and bounded retries. Automatic compaction is enabled so an unbounded run can stay within the 8192-token model context, with 2048 reserve tokens, 2048 recent tokens, and background compaction disabled. Compaction is lossy, while the full durable transcript and `PROGRESS.md` remain available.

## 5. Efficient local inference: decide through an early benchmark

Use **llama.cpp's OpenAI-compatible server** and configure Pi Durable's `pi-ai` model provider explicitly for `http://127.0.0.1:8080/v1` inside the container. Do not assume the CLI's `models.json` automatically configures Durable. Match model ID, supported tools/chat template, context size, output limit, and provider compatibility to the pinned versions.

Start with a tool-capable 7–8B instruct GGUF at Q4_K_M, such as Qwen3-8B, after checking license and provenance. One model, one inference slot, 8192-token context and an initial 2048-token output cap. This is a starting point, not a claim that an 8B model can solve arbitrary long-term goals.

The initial implementation selected Vulkan after a short host benchmark with llama.cpp 10063 and the pinned Qwen3 model: Vulkan measured about 252.83 prompt tokens/s and 15.63 generation tokens/s, versus 54.99 and 6.04 with GPU layers disabled. This microbenchmark establishes backend viability, not representative task quality or container-level performance. Continue validation as follows:

1. On AC, compare CPU and Vulkan with the **same model and workload** in the intended combined container.
2. Record prompt evaluation speed, generation speed, peak RAM/GPU allocation, wall time, temperatures, and desktop responsiveness.
3. Run actual read/edit/bash/tool-result round trips and one representative task. Fast chat with broken tool calling is a failed benchmark.
4. Prefer Vulkan if it provides useful improvement without unacceptable desktop contention. Otherwise keep CPU inference and omit the render device. Do not add ROCm or GPU passthrough in v1.
5. Pin model hash, llama.cpp revision and Mesa versions; a user-reported 780M Vulkan regression shows why backend upgrades need measurement.

Initial container memory budget: approximately 20 GiB, allowing roughly 16 GiB for inference and 4 GiB for the agent, adjusted from measurements. These are planning estimates within one container limit, not separate enforced budgets. Use low CPU/IO weights and PID/log limits; weights are not hard thermal caps. Avoid swap-heavy inference. Keep at least 30 GiB host disk free and bound workspace/model usage. No automatic model downloads or package installs during ordinary runs.

## 6. AC control: simple lifecycle, no freeze/snapshot machinery

A small host controller reconciles power every 2 seconds, including immediately on startup and after resume. Polling is sufficient for v1; no parallel UPower event subsystem is necessary. Validate the actual AC/USB-C input supplies on this laptop; a fully charged battery saying “Not charging” still permits work if external power is online. Unknown power state means stop.

Run policy is:

```text
external_power_confirmed AND NOT manual_pause AND resources_ok
```

Keep these blockers independent; AC reconnection must not clear manual pause. Manual pause can be one host-owned persistent flag. Defer configurable idle/thermal schedulers; add them only if measured desktop impact warrants them.

### Plug in / boot on AC

- Require 5 seconds of stable AC; recheck immediately before launching the container service.
- The container entrypoint starts inference, waits for readiness, then starts the agent and reopens its database.
- Let Durable resume unfinished work. No automatic restart policy may bypass the controller's AC gate.
- Serialize transitions and keep checking AC during model startup so an unplug cancels startup rather than waiting for readiness indefinitely.

### Unplug

- Stop admission by beginning agent shutdown; allow a short bounded graceful close so Durable can record its current state. Do not wait for an entire tool or model response.
- Stop the **single container**, including the harness, all shell descendants, and inference. After a short deadline (initially 2 seconds), force-stop remaining processes and rely on durable recovery.
- Verify both workloads are stopped; record failures in journald. Target quiescence within roughly 5 seconds including detection, then validate the real bound.
- Validate that GPU activity from this inference process ceases. Stopping its owning process is preferable to assuming `podman pause` cancels submitted GPU work; already-issued device operations may still need time to drain. A driver hang is an error, not a successful pause; never reset the laptop display GPU automatically.

### Sleep, crashes, and manual operation

- Stop workloads before host sleep; after wake, reconcile power before starting again. Do not prevent lid sleep or schedule wakeups.
- Use systemd dependencies and bounded cleanup so controller failure stops both workloads. A stuck controller should be detected by systemd's watchdog, not another custom daemon. Test failure and startup ordering rather than relying on `Restart=always` for the container.
- Boot on battery leaves the container stopped. Repeated crashes must be rate-limited rather than turning into perpetual AC restart loops.
- HTTP traffic never starts services. On battery the API is unavailable, and model RAM is released.

This intentionally removes the old QMP/cgroup-freezer fallback hierarchy. If exact in-memory pause is later required, treat it as a separate feature: observe `cgroup.events` frozen completion and test Vulkan quiescence rather than assuming a successful pause command is enough.

## 7. Small localhost API, no gateway

Expose the adapter's Unix socket only through the host transport on **`127.0.0.1:8787`**. The container has no published TCP port or network interface; listening on host `0.0.0.0` is not allowed.

A thin TypeScript adapter exposes:

- `GET /status`: harness readiness and current work while the service is up.
- `POST /messages`: submit a goal/follow-up/steer with a required `requestId`; return success only after durable admission.
- `GET /conversation`: bounded current view/transcript for progress and results.
- `POST /abort`: stop current work through Durable's abort API.

Use polling first. Add SSE from Durable's watch API only if needed; do not create another event log. For files, stage inputs and review the dedicated workspace through ordinary host tools; no upload/artifact subsystem in v1.

Authenticate with a random bearer token, validate Host/Origin, disable permissive CORS, and bound requests. Keep the token out of the repository and Nix store. On battery, clients receive connection failure/timeout rather than a fabricated `503` from a nonexistent gateway. If an acknowledgement is lost during shutdown, retry with the same `requestId` after restart.

## 8. Sandbox and persistence boundaries

Use rootless Podman under a dedicated service account where practical. Verify NixOS device/user-namespace support during the prototype instead of falling back to `--privileged`.

- Read-only container root, bounded temporary writable areas, dropped capabilities, no-new-privileges, normal seccomp, no host network/PID namespace.
- For Vulkan, expose only the selected DRM **render node** to the container, never all of `/dev/dri` or the display device. Agent tools can also access this node; GPU access is not isolated to inference.
- Mount `/persist/local-agent/state` and `/persist/local-agent/work` writable and models read-only into the container. Ensure `/persist` is mounted before startup and configure the dedicated account's container storage persistently too.
- No host home, SSH agent, password store, `.pi` auth/config, D-Bus, Podman socket, or Nix daemon socket in the container.
- `NodeExecutionEnv({cwd})` is **not** a filesystem sandbox. In this minimal design tools and the harness share a container identity: the agent can damage its own workspace/state or read its container-local API token. Host isolation and offline backups limit consequences; do not claim the database is tamper-proof against the agent.
- Keep that API token scoped only to this local sandbox. No valuable host/cloud credentials inside it.
- Import only explicit inputs and export reviewed patches. Add stronger in-sandbox privilege separation only if protecting the harness from its own tools becomes a requirement.

Suggested durable layout:

```text
/persist/local-agent/
  state/agent.sqlite       # Durable owns schema; include WAL in recovery/backup handling
  work/                    # isolated task repositories and progress notes
  models/                  # approved GGUF weights, read-only in the container
  containers/              # dedicated account's persistent container storage
  manual-pause             # optional host-owned flag, not mounted into the container
```

## 9. Small implementation and validation sequence

Proposed files:

```text
config/local-agent/default.nix   # one container, persistence, limits, power service, network
config/local-agent/app/          # small TypeScript adapter, pinned dependencies, tests
scripts/local-agent-power        # reconciliation and bounded lifecycle control
```

1. **Proof of usefulness:** pin Durable and llama.cpp; verify SQLite reopen and local model tool calls; compare CPU/Vulkan on AC. Stop if the model cannot complete a representative task reliably.
2. **Sandbox:** build one minimal image with the entrypoint, persistent mounts, localhost binding, and network restrictions. Confirm the model port is container-local, only the chosen render node is exposed, and the container cannot access host secrets/services. Test that failure of either main process cleans up the entire container.
3. **Power:** implement stop/resume policy before unattended runs. Test boot on battery; unplug during startup, generation, bash, and writes; rapid reconnect; manual pause; host sleep; and controller crash/hang. Verify descendants and GPU work stop.
4. **Durability/API:** kill and restart the agent mid-turn; retry a submitted request ID; inspect interrupted-tool behavior and queued work; test compaction with the actual context limit. Check authentication, limits, and no LAN exposure.
5. **Pilot:** run a small approved goal across unplug/replug and reboot. Confirm useful progress, bounded retries, saved files, and acceptable desktop responsiveness.

Implementation validation ran `nix flake check`, application build/tests, a full NixOS system build, and the short CPU/Vulkan benchmark. `nh os test .` built successfully but its activation was blocked by non-interactive sudo. Never run `nh os switch .` or delete past bootloader generations. Preserve unrelated working-tree changes.

## 10. Sources and remaining decisions

Pi Durable's README was read in full, including persistence, recovery, tools, compaction, HTTP-view building blocks, and storage limitations; its coding-agent and recovery examples and package metadata were also inspected:

- https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/README.md
- https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/25-coding-agent.ts
- https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/test/examples/12-recovery.ts
- https://raw.githubusercontent.com/earendil-works/pi/main/packages/durable/package.json
- https://earendil.com/posts/pi-durable/ (introductory article; fetched portion only)

The README is explicit that this is experimental. During implementation consult the pinned version's linked specification and pi-ai provider documentation for exact APIs; upstream `main` is research evidence, not a dependency pin.

Other evidence retained from research:

- BOINC's battery/checkpoint policies: https://raw.githubusercontent.com/wiki/BOINC/boinc/Computing-preferences.md
- Incremental long-running work: https://www.anthropic.com/research/effective-harnesses-for-long-running-agents
- Container pause is a process operation: https://docs.podman.io/en/latest/markdown/podman-pause.1.html
- 780M Vulkan report, not a benchmark of this laptop: https://github.com/ggml-org/llama.cpp/issues/33625

The baseline pins Pi Durable 1.8.0, llama.cpp 10063 through the flake's nixpkgs revision, and Qwen3-8B-Q4_K_M by SHA-256. Runtime validation confirmed authenticated loopback-only API access, origin rejection, no host model port, a loopback-only container network namespace, Vulkan-class performance, successful model tool use, request deduplication, abort handling, watchdog health, durable conversation recovery, and workspace recovery after a full container restart. The activation-time secret service is persistent and the power controller no longer repeats starts while the container is activating. Physical unplug/replug, suspend/resume, rapid reconnect, and desktop-responsiveness tests remain user-controlled checks. The explicit compromises—checkpoint restart rather than live freeze, unavailable API on battery, and container rather than VM isolation—remain. No additional orchestration platform is needed for the baseline.
