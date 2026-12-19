# Research comparison: AC-powered local agent sandbox

Research date: 2026-12-04. This comparison describes the earlier VM-based proposal. The [current plan](local-agent-sandbox-plan.md) now supersedes it after reviewing Pi Durable: reuse its SQLite persistence and scheduling, use Podman with optional Vulkan inference, and stop/resume from durable state on battery. Recommendations below are historical research, not the current implementation specification.

## Summary

The original architecture is defensible: hardware virtualization, host-owned power control, a separate localhost gateway, durable task state, and explicit review of outputs all have close precedents. The most useful improvements are stronger long-running task scaffolding, optional desktop-load policies, explicit live-pause versus checkpoint semantics, and earlier CPU/Vulkan benchmarking.

No inspected product combines all of the requirements out of the box: local inference, a NixOS laptop, battery-triggered whole-sandbox pause, and a localhost task interface. The recommendation is to adopt established patterns, not deploy an entire cloud agent platform.

## 1. BOINC: the closest precedent for opportunistic laptop compute

**Observed design:** BOINC supports suspending computation on battery, separate resource preferences while the computer is in use versus idle, suspending under non-BOINC CPU load, disk/free-space limits, and task checkpoint intervals. It explicitly distinguishes keeping suspended non-GPU tasks in memory (resume without lost work) from removing them and later restarting at a checkpoint.

**Comparison:** The original AC gate, retained guest RAM, checkpoints, and disk limits match this pattern. Its desktop-friendliness policy is less developed: low CPU/IO weights alone do not prevent sustained heat or memory-bandwidth contention while plugged in.

**Recommended changes:**

- Keep AC power as a mandatory gate. Offer an optional `ac-and-idle` mode rather than silently changing the user's requested AC-only behavior.
- Add independent blockers for manual pause, high host pressure, and thermal policy, with hysteresis to avoid repeated pause/resume cycles.
- Represent pause reasons as a set rather than one exclusive enum: reconnecting AC must not clear manual or resource-pressure pauses.
- Name the policies explicitly: `live-pause` retains RAM; `checkpoint-stop` releases resources but may repeat work since the last checkpoint.
- Do not resume guest computation on battery merely to produce a cleaner checkpoint. Checkpoint during normal AC work; optional memory snapshots require a separate tested design.

Source: https://raw.githubusercontent.com/wiki/BOINC/boinc/Computing-preferences.md

## 2. Docker Sandboxes and OpenHands: isolation choices are tradeoffs

**Observed design:** Docker describes a microVM with its own kernel and Docker daemon, host-side network policy/credential injection, and explicit workspace sharing. Its article acknowledges that shared workspace contents can later execute on the host, and that domain allowlisting does not prevent exfiltration through allowed services. OpenHands documents an agent-server running in a Docker workspace, with lifecycle management and a readiness check before use; prebuilt images are preferred over on-demand builds for startup speed.

**Comparison:** A QEMU/KVM guest is aligned with the hardware-isolation approach, though it is not Docker's implementation and does not inherit its startup or memory claims. OpenHands also demonstrates that containers are a practical alternative, not universally inappropriate. The original plan's no-host-workspace-sharing policy is stricter than Docker's developer workflow and appropriate for unattended tasks.

**Recommended changes:**

- Keep the minimal VM for v1. Do not introduce Docker inside it unless a task actually requires container builds.
- Keep separate guest users; Docker's permissive guest-root model is not required here because the guest also holds trusted queue/control services.
- Keep prebuilt, pinned dependencies and health-gated startup.
- Export patches or selected artifacts, not a copied `.git` directory. Review changes to package scripts, CI, IDE tasks, and other executable configuration before using results on the host.
- If online research becomes necessary, use an explicitly scoped host broker/proxy. An allowed domain is not proof that a request is safe, read-only, or non-exfiltrating.
- Keep secrets out of the agent environment. Credential injection, if ever added, hides secret values but does not by itself prevent misuse of the authorized service.

Do not interpret OpenHands' phrase “complete isolation” as an independent guarantee: ordinary containers share the host kernel. Docker's source is a vendor architectural article, not an independent security audit.

Sources:
- https://www.docker.com/blog/untrusted-autonomous-workload-ai-sandboxes/
- https://docs.openhands.dev/sdk/guides/agent-server/docker-sandbox

## 3. E2B: separate the web entry point from sandbox execution

**Observed design:** E2B exposes lifecycle policies for pausing on timeout and optionally resuming on activity, including HTTP requests and SDK operations. It distinguishes memory-restoring snapshots from filesystem-only snapshots that reboot the sandbox. It also documents refusing automatic restoration of an unresponsive guest state.

**Comparison:** The original always-available gateway plus paused guest server is consistent with separating access from execution. However, E2B's traffic-triggered wakeup is specifically wrong for this laptop if it bypasses the AC gate. E2B snapshot pause and QMP live pause are also different operations: QMP pause retains host RAM.

**Recommended changes:**

- Explicitly prohibit HTTP, health probes, SSE reconnects, and queue submissions from waking the guest while battery-gated.
- Keep gateway status available while the guest is stopped. Retain explicit `503` responses for unavailable task operations as the simple v1 contract.
- If receiving messages while unplugged is important, add a small host-owned durable inbox: return `202` only after durable storage, forward on AC using idempotent message IDs, and distinguish “received” from “delivered.” This is an optional functional enhancement, not required for live pause.
- Verify guest health after resume. Repeatedly resuming a wedged process is not recovery; fall back to a supervised restart and task reconciliation, only when AC permits execution.

Source: https://docs.e2b.dev/sandbox/auto-resume

## 4. Anthropic: long-term work needs more than a saved chat session

**Observed design:** Anthropic's long-running coding-agent experiments use an initializer session, an explicit feature/acceptance list, incremental work on one feature per session, Git history, a progress file, and end-to-end tests. They report that context compaction alone is insufficient and that models may prematurely declare success.

**Comparison:** The original queue, bounded steps, checkpoints, and review states are consistent, but the handoff protocol is underspecified. A durable pi transcript is useful evidence, not a complete work-management strategy.

**Recommended changes:**

1. Initialization creates a user-reviewable acceptance checklist, dependency map, test commands, and initial workspace baseline.
2. Each step begins by reading the progress summary and Git history and checking whether the baseline still works.
3. Work on one acceptance item at a time.
4. End each step with test evidence, a checkpoint commit, remaining issues, and a concrete next action.
5. Keep authoritative acceptance criteria outside agent write access. Store proposed completion separately; passing requires independent tests or user review, not merely the model changing a JSON boolean.
6. Include browser-level testing only for tasks that need it; do not add a browser/VNC stack to every sandbox.

These results concern frontier coding models and a web-app benchmark. They do not establish that a local 8B model can complete the same tasks. Evaluate the smaller model on representative tasks and use narrower steps and bounded retries.

Source: https://www.anthropic.com/research/effective-harnesses-for-long-running-agents

## 5. Linux cgroups: freeze completion must be observed

**Observed design:** The kernel documents hierarchical cgroup freezing as asynchronous. Completion is reported through `cgroup.events` with `frozen=1`. Processes moved out of a frozen cgroup can run again. CPU weights distribute available CPU proportionally; they are not absolute usage caps.

**Comparison:** This supports the original freezer fallback but adds important implementation detail. Merely requesting a freeze is not proof that work stopped, and low weights are not a thermal/power ceiling.

**Recommended changes:**

- After requesting fallback freeze, wait for confirmed frozen state with a bounded deadline and inspect CPU accounting.
- Do not delegate permissions that let the workload escape its controlled hierarchy.
- Record whether QMP pause, cgroup freeze, or both are active. A frozen QEMU process cannot answer QMP; recovery must avoid waiting for QMP while its process is still frozen.
- Before thawing a fallback-frozen VM, confirm AC and all other gates; otherwise it may immediately resume guest execution.
- Combine low weights with an optional CPU quota for desktop/thermal policy, calibrated through measurements.

Source: https://raw.githubusercontent.com/torvalds/linux/master/Documentation/admin-guide/cgroup-v2.rst (the fetched portion includes the complete freezer section; the overall document was truncated).

## 6. Radeon 780M inference: benchmark earlier, do not assume CPU wins

**Observed evidence:** A recent llama.cpp issue reports working Vulkan inference on the Radeon 780M and a build-dependent prompt-processing regression, with token generation largely unchanged. This is a user report on another system, not a controlled benchmark of this laptop.

**Comparison:** CPU-only remains a simpler VM baseline, but the original plan defers GPU investigation until CPU performance disappoints. Since local inference is central to usefulness, it is better to establish the performance tradeoff before building the entire harness.

**Recommended changes:**

- During the initial AC-only proof of concept, compare native CPU, KVM CPU, and an isolated Vulkan benchmark with the same model, context, and workload.
- Measure both prompt evaluation and token generation, plus tool-task correctness, heat, memory, and desktop responsiveness.
- Record llama.cpp revision, Mesa/driver version, model hash, and backend settings; upgrades can change performance.
- Keep inference inside the VM if CPU meets the task target. Only split Vulkan inference into a separate hardened host service if measured gains justify the additional network, device, and pause coordination complexity.
- Do not claim that freezing a CPU process cancels already-submitted GPU commands. A GPU design needs explicit quiescence testing before unattended use.

Source: https://github.com/ggml-org/llama.cpp/issues/33625

## Prioritized plan amendments

| Priority | Amendment | Effect on original plan |
| --- | --- | --- |
| P0 | Formalize checkpoint/acceptance/handoff protocol | Strengthens long-term task reliability |
| P0 | Verify cgroup freeze completion and track layered pause mechanisms | Closes a lifecycle implementation gap |
| P0 | Forbid traffic-triggered battery wakeup | Makes the power invariant explicit |
| P1 | Benchmark CPU and Vulkan before full implementation | Tests whether the architecture is useful at acceptable speed |
| P1 | Independent pause reasons; optional idle/pressure/thermal policies | Improves laptop usability without weakening the AC requirement |
| P1 | Review executable artifacts and exclude imported Git metadata | Strengthens the sandbox-to-host output boundary |
| P2 | Optional durable host inbox | Allows communication on battery without waking the sandbox |
| P2 | Optional checkpoint-stop or memory snapshot policy | Addresses retained RAM, with explicit recovery semantics |

## Final recommendation

Retain **minimal NixOS/KVM + pi + llama.cpp + SQLite + host power supervisor + localhost gateway** as the baseline, subject to the early performance gate. Do not replace it wholesale with OpenHands, E2B, or Docker Sandboxes merely because their patterns are useful. Avoid adding a distributed workflow engine, multiple agents, GPU passthrough, or a full browser IDE before one representative task works reliably across unplug/replug and reboot.

The strongest correction to the initial plan is to prioritize **measurable useful progress and durable task handoffs**, not just successful sandbox pause/resume.

## Research limitations

Sources were found with web search and inspected with web fetch; search snippets alone were not used as evidence. Docker's main documentation endpoint returned an unsupported content type, so its fetched vendor architecture article was used instead (truncated after the relevant architecture/security sections). The BOINC GitHub HTML exceeded the fetch limit; the first-party raw wiki text was read instead. OpenHands/E2B extraction omitted some embedded examples/tables, so conclusions are limited to their visible prose. No packages or platforms were installed, and no hardware benchmarks were run.
