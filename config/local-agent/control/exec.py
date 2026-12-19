"""Fixed-purpose root entrypoint; only container Pi receives caller arguments."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import sys
import threading
import time

# Python -I intentionally excludes cwd and user Python configuration.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import index as control
import lifecycle
from validation import GrantError, canonical_project

CIDFILE = Path('/run/local-agent/ctr-id')


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Open Pi in a narrowly mounted host project')
    parser.add_argument('--project', default=os.getcwd())
    before, separator, after = partition(argv)
    args = parser.parse_args(before)
    return args.project, after if separator else []


def partition(argv):
    try:
        position = argv.index('--')
    except ValueError:
        return argv, False, []
    return argv[:position], True, argv[position + 1:]


def command(argv, **kwargs):
    return subprocess.run(argv, timeout=kwargs.pop('timeout', 10), **kwargs)


def container_id():
    cid = CIDFILE.read_text().strip()
    if not re.fullmatch(r'[0-9a-f]{64}', cid):
        raise GrantError('invalid managed container ID')
    info = command(['podman', 'inspect', cid], check=True, capture_output=True, text=True)
    record = json.loads(info.stdout)[0]
    if record.get('Id') != cid or record.get('Name', '').lstrip('/') != 'local-agent' or not record.get('State', {}).get('Running'):
        raise GrantError('managed local-agent container is not running')
    return cid


def exec_argv(cid, grant, token, arguments):
    workspace = control.workspace_id(grant['hostPath'])
    cwd = f'/work/projects/{workspace}'
    if grant.get('workspaceId') != workspace or grant.get('containerPath') != cwd:
        raise GrantError('grant identity is inconsistent')
    env = []
    for key in ('TERM', 'COLORTERM'):
        value = os.environ.get(key, '')
        if value and len(value) <= 128 and not any(ord(x) < 32 for x in value):
            env += ['--env', f'{key}={value}']
    return ['podman', 'exec', '--interactive', '--tty', '--user', '65532:977',
            '--workdir', cwd, *env, cid, '/bin/local-pi-session', 'run', token, workspace, *arguments]


def session_command(cid, action, token):
    return command(['podman', 'exec', '--user', '65532:977', cid,
                    '/bin/local-pi-session', action, token],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def ready(cid):
    for _ in range(60):
        if cid not in lifecycle.running_ids():
            raise GrantError('container stopped; check AC, manual pause, resources, and service logs')
        result = command(['podman', 'exec', '--user', '65532:977', cid, '/bin/curl',
                          '--fail', '--silent', '--max-time', '1', 'http://127.0.0.1:8080/health'],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode == 0:
            return
        time.sleep(1)
    raise GrantError('llama.cpp readiness timed out')


def launch(cid, grant, arguments):
    token = secrets.token_hex(16)
    argv = exec_argv(cid, grant, token, arguments)
    lifecycle.MARKER_PATH.write_text(json.dumps({'containerId': cid, 'token': token}))
    stop = threading.Event()

    def heartbeat():
        while not stop.wait(2):
            try:
                session_command(cid, 'heartbeat', token)
            except (OSError, subprocess.SubprocessError):
                return  # Container watchdog expires the lease.

    thread = threading.Thread(target=heartbeat, daemon=True)
    thread.start()
    child = None

    def interrupted(sig, _frame):
        raise InterruptedError(f'terminal interrupted ({sig})')

    old = {sig: signal.signal(sig, interrupted) for sig in (signal.SIGHUP, signal.SIGTERM)}
    # Terminal Ctrl+C belongs to Pi, not the supervising helper.
    old[signal.SIGINT] = signal.signal(signal.SIGINT, signal.SIG_IGN)
    try:
        child = subprocess.Popen(argv, restore_signals=True)
        return child.wait()
    finally:
        stop.set()
        thread.join(timeout=11)
        for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, signal.SIG_IGN)
        confirmed = False
        try:
            session_command(cid, 'cancel', token)
            for _ in range(40):
                if cid not in lifecycle.running_ids() or session_command(cid, 'status', token).returncode == 0:
                    confirmed = True
                    break
                time.sleep(0.2)
        except (OSError, subprocess.SubprocessError):
            pass
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        if confirmed:
            lifecycle.MARKER_PATH.unlink(missing_ok=True)
        else:
            print('Cleanup unconfirmed; grants remain locked until cleanup or container shutdown.', file=sys.stderr)
        for sig, handler in old.items():
            signal.signal(sig, handler)


def main():
    os.umask(0o077)
    requested, arguments = parse_args(sys.argv[1:])
    if os.geteuid() != 0 or not sys.stdin.isatty() or not sys.stdout.isatty():
        raise GrantError('use local-pi from an interactive terminal')
    # Reservation spans confirmation, grant selection, health checks, Pi and cleanup.
    with lifecycle.reservation():
        cid = container_id()
        if Path('/persist/local-agent/manual-pause').exists() or Path('/run/local-agent-sleeping').exists():
            raise GrantError('local agent is paused or sleeping')
        source, _ = canonical_project(requested, control.ALLOWED_ROOTS, control.EXPECTED_UID)
        previous = control.read_state()
        if previous is None or previous.get('hostPath') != source:
            print(f'Grant Pi read-write access to {source!r}? It can delete files in this directory.')
            if input('Type yes to continue: ').strip() != 'yes':
                return 1
        validated, _ = canonical_project(source, control.ALLOWED_ROOTS, control.EXPECTED_UID)
        if validated != source:
            raise GrantError('project identity changed; retry and confirm again')
        grant = control.grant(source, reserved=True)
        ready(cid)
        return launch(cid, grant, arguments)


if __name__ == '__main__':
    try:
        result = main()
        sys.exit(result if result >= 0 else 128 - result)
    except (GrantError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f'local-pi: {error}', file=sys.stderr)
        sys.exit(1)
