"""Root-owned reservation shared by the grant daemon and local-pi helper."""
import fcntl
import json
import os
import stat
import re
import subprocess
from contextlib import contextmanager
from pathlib import Path

from validation import GrantError

LOCK_PATH = Path('/run/local-agent-control/session.lock')
MARKER_PATH = Path('/run/local-agent-control/session.json')


def running_ids() -> set[str]:
    result = subprocess.run(['podman', 'ps', '--no-trunc', '--format', '{{.ID}}'],
                            check=True, capture_output=True, text=True, timeout=10)
    return set(result.stdout.split())


def ensure_idle() -> None:
    if not MARKER_PATH.exists():
        return
    try:
        marker = json.loads(MARKER_PATH.read_text())
        cid = marker['containerId']
        if not isinstance(cid, str) or not re.fullmatch(r'[0-9a-f]{64}', cid):
            raise ValueError('invalid container ID')
        if cid in running_ids():
            token = marker.get('token', '')
            if not re.fullmatch(r'[0-9a-f]{32}', token):
                raise ValueError('invalid session token')
            result = subprocess.run(['podman', 'exec', '--user', '65532:977', cid,
                                     '/bin/local-pi-session', 'status', token],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
            if result.returncode != 0:
                raise GrantError('previous session cleanup is unconfirmed; pause and stop the container before retrying')
        MARKER_PATH.unlink()
    except GrantError:
        raise
    except Exception as error:
        raise GrantError('cannot establish that the previous session ended') from error


@contextmanager
def reservation():
    directory = LOCK_PATH.parent.lstat()
    if not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.geteuid() or directory.st_mode & 0o022:
        raise GrantError('unsafe control directory ownership or permissions; apply tmpfiles configuration first')
    fd = os.open(LOCK_PATH, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'a') as lock:
        os.fchmod(lock.fileno(), 0o600)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise GrantError('another Pi session or grant operation is active') from error
        ensure_idle()
        yield
