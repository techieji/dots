import { spawn } from "node:child_process";
import { limits, WebError, checkAbort, type CommandRunner } from "./types.ts";

// A new process group lets cancellation also reach Python multiprocessing workers.
// Never include argv, environment, or raw backend stderr in errors (proxy secrets).
export const runCommand: CommandRunner = async (executable, args, options) => {
  checkAbort(options.signal);
  return new Promise<string>((resolve, reject) => {
    const child = spawn(executable, args, {
      shell: false, stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    let failure: WebError | undefined;
    let stdoutBytes = 0, stderrBytes = 0;
    const chunks: Buffer[] = [];
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals) => {
      if (child.pid) {
        try { process.kill(-child.pid, signal); } catch { /* already exited */ }
      }
    };
    const stop = (error: WebError) => {
      if (failure) return;
      failure = error;
      kill("SIGTERM");
      escalation = setTimeout(() => kill("SIGKILL"), 1000);
    };
    const abort = () => stop(new WebError("cancelled", "Operation cancelled."));
    const timer = setTimeout(() => stop(new WebError("timeout", "Backend deadline exceeded.")), options.timeout);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > limits.stdout) stop(new WebError("output-limit", "Backend stdout exceeded 1 MiB."));
      else if (!failure) chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > limits.stderr) stop(new WebError("output-limit", "Backend stderr exceeded 64 KiB."));
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      failure ??= new WebError(error.code === "ENOENT" ? "missing-executable" : "command",
        "Cannot start backend; rebuild the Nix runtime.");
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (escalation) clearTimeout(escalation);
      // Kill remaining group members even if the leader exited before them.
      kill("SIGKILL");
      options.signal?.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else if (code !== 0) reject(new WebError("command", `Backend exited with status ${code}.`));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
};
