"""Container-side Pi supervisor. A short host-renewed lease prevents detached work."""
import ctypes
import fcntl
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

RUNTIME = Path('/run/pi-sessions')
STATE_ROOT = Path('/pi-state')


def session_path(token: str) -> Path:
    if not re.fullmatch(r'[0-9a-f]{32}', token):
        raise ValueError('invalid session token')
    return RUNTIME / token


def children(pid: int) -> set[int]:
    try:
        direct = {int(x) for x in Path(f'/proc/{pid}/task/{pid}/children').read_text().split()}
    except FileNotFoundError:
        return set()
    result = set(direct)
    for child in direct:
        result.update(children(child))
    return result


def cleanup() -> None:
    # Subreaper adoption also catches shell jobs that created their own session.
    for sig, duration in ((signal.SIGTERM, 1), (signal.SIGKILL, 3)):
        deadline = time.monotonic() + duration
        while True:
            descendants = children(os.getpid())
            if not descendants:
                return
            for pid in descendants:
                try:
                    os.kill(pid, sig)
                except ProcessLookupError:
                    pass
            while True:
                try:
                    if os.waitpid(-1, os.WNOHANG)[0] == 0:
                        break
                except ChildProcessError:
                    break
            if time.monotonic() >= deadline:
                break
            time.sleep(0.05)
    if children(os.getpid()):
        raise RuntimeError('tool descendants did not terminate')


def run_pi(token: str, workspace: str, arguments: list[str]) -> int:
    if not re.fullmatch(r'[0-9a-f]{64}', workspace):
        raise ValueError('invalid workspace identity')
    RUNTIME.mkdir(mode=0o700, exist_ok=True)
    lease = session_path(token)
    lease.touch()
    done = lease.with_suffix('.done')
    cancel = lease.with_suffix('.cancel')
    if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
        raise OSError('cannot enable child subreaper')
    stopped = False

    def stop(_sig, _frame):
        nonlocal stopped
        stopped = True

    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, stop)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    lock = (RUNTIME / 'active.lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    state = STATE_ROOT / workspace
    state.mkdir(mode=0o700, exist_ok=True)
    # The target is immutable in the image; the agent may replace its own symlink.
    models = state / 'models.json'
    if not models.exists() and not models.is_symlink():
        models.symlink_to('/etc/local-pi/models.json')
    settings = state / 'settings.json'
    if not settings.exists():
        settings.write_text(json.dumps({
            'compaction': {'enabled': True, 'reserveTokens': 2048, 'keepRecentTokens': 2048},
            'branchSummary': {'reserveTokens': 2048},
            'enableInstallTelemetry': False,
        }))
    env = dict(os.environ, PI_CODING_AGENT_DIR=str(state), PI_OFFLINE='1')

    def child_signals():
        signal.signal(signal.SIGINT, signal.SIG_DFL)
        signal.signal(signal.SIGHUP, signal.SIG_DFL)
        signal.signal(signal.SIGTERM, signal.SIG_DFL)

    proc = None
    try:
        proc = subprocess.Popen(['/bin/pi', '--provider', 'llamacpp', '--model',
                                 'Qwen3-8B-Q4_K_M.gguf', *arguments],
                                env=env, preexec_fn=child_signals)
        while proc.poll() is None and not stopped:
            if cancel.exists() or time.time() - lease.stat().st_mtime > 12:
                stopped = True
                break
            time.sleep(0.2)
        return proc.returncode if proc.returncode is not None else 129
    finally:
        cleanup()
        # Publish completion only once all tool descendants have been reaped.
        done.touch()


def main() -> int:
    action, token, *args = sys.argv[1:]
    path = session_path(token)
    if action == 'run':
        workspace, *arguments = args
        return run_pi(token, workspace, arguments)
    if action == 'heartbeat':
        if not path.exists():
            return 1
        path.touch()
        return 0
    if action == 'cancel':
        path.with_suffix('.cancel').touch()
        return 0
    if action == 'status':
        return 0 if path.with_suffix('.done').exists() else 1
    raise ValueError('unknown session action')


if __name__ == '__main__':
    try:
        result = main()
        sys.exit(result if result >= 0 else 128 - result)
    except Exception as error:
        print(f'local-pi session: {error}', file=sys.stderr)
        sys.exit(1)
