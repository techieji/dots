#!/usr/bin/env python3
import grp
import json
import os
import secrets
import socket
import socketserver
import struct
import subprocess
import tempfile
import threading
from contextlib import nullcontext
import hashlib
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any

from validation import GrantError, canonical_project

SOCKET_PATH = os.environ.get("LOCAL_AGENT_CONTROL_SOCKET", "/run/local-agent-control/control.sock")
STATE_PATH = Path(os.environ.get("LOCAL_AGENT_GRANT_STATE", "/persist/local-agent/control/grant.json"))
TARGET = Path('/persist/local-agent/projects')
CONTAINER_PATH = '/work/projects'
EXPECTED_UID = int(os.environ.get("LOCAL_AGENT_EXPECTED_UID", "1000"))
ALLOWED_ROOTS = [value for value in os.environ.get("LOCAL_AGENT_ALLOWED_ROOTS", "/home/prajasekar/Documents/projects").split(":") if value]
API_GROUP = os.environ.get("LOCAL_AGENT_API_GROUP", "local-agent-api")
LOCK = threading.Lock()


def run(argv: list[str], check: bool = True, pass_fds=()) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(argv, check=False, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            pass_fds=pass_fds, timeout=30)
    if check and result.returncode != 0:
        detail = result.stderr.strip() or f"exit code {result.returncode}"
        raise GrantError(f"{Path(argv[0]).name} failed: {detail}")
    return result


def workspace_id(source: str) -> str:
    return hashlib.sha256(source.encode()).hexdigest()


def target_for(source: str) -> Path:
    return TARGET / workspace_id(source)


def mounted(target: Path) -> bool:
    return run(["mountpoint", "-q", str(target)], check=False).returncode == 0


def read_state() -> dict[str, Any] | None:
    try:
        value = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    if not isinstance(value, dict) or not isinstance(value.get("grantId"), str) or not isinstance(value.get("hostPath"), str):
        raise GrantError("stored grant state is invalid")
    return value


def write_state(value: dict[str, Any]) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="grant.", dir=STATE_PATH.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, separators=(",", ":"))
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o640)
        os.chown(temporary, 0, grp.getgrnam(API_GROUP).gr_gid)
        os.replace(temporary, STATE_PATH)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass


def remove_state() -> None:
    try:
        STATE_PATH.unlink()
    except FileNotFoundError:
        pass


def mount_project(source: str, source_gid: int) -> None:
    target = target_for(source)
    target.mkdir(parents=True, exist_ok=True)
    # Pin the validated source before invoking a privileged mount. Revalidate the
    # opened inode's actual path, not a caller-controlled symlink spelling.
    fd = os.open(source, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        actual = os.readlink(f'/proc/self/fd/{fd}')
        validated, gid = canonical_project(actual, ALLOWED_ROOTS, EXPECTED_UID)
        if validated != source or gid != source_gid or os.stat(source).st_ino != os.fstat(fd).st_ino:
            raise GrantError('project changed during grant selection; retry')
        run([
            "mount", "--bind", "--no-canonicalize",
            "--map-users", f"{EXPECTED_UID}:65532:1",
            "--map-groups", f"{source_gid}:977:1",
            f'/proc/self/fd/{fd}', str(target),
        ], pass_fds=(fd,))
    finally:
        os.close(fd)
    try:
        run(["mount", "-o", "remount,bind,rw,nodev,nosuid", str(target)])
    except Exception:
        run(["umount", str(target)], check=False)
        raise


def unmount_project(source: str) -> None:
    target = target_for(source)
    if mounted(target):
        run(["umount", str(target)])


def grant(requested: str, *, reserved: bool = False) -> dict[str, Any]:
    from lifecycle import reservation
    source, source_gid = canonical_project(requested, ALLOWED_ROOTS, EXPECTED_UID)
    with LOCK, (nullcontext() if reserved else reservation()):
        previous = read_state()
        if previous is not None and 'workspaceId' not in previous:
            raise GrantError('legacy grant requires stopped-service migration; see local-agent README')
        if previous is not None and previous.get("hostPath") == source and mounted(target_for(source)):
            return previous

        previous_source = previous.get("hostPath") if previous else None
        previous_gid = os.stat(previous_source).st_gid if isinstance(previous_source, str) and os.path.isdir(previous_source) else None
        if previous_source:
            unmount_project(previous_source)
        try:
            mount_project(source, source_gid)
        except Exception:
            if isinstance(previous_source, str) and previous_gid is not None:
                try:
                    mount_project(previous_source, previous_gid)
                except Exception:
                    remove_state()
            raise

        value = {
            "grantId": secrets.token_urlsafe(24),
            "hostPath": source,
            "containerPath": f'{CONTAINER_PATH}/{workspace_id(source)}',
            "workspaceId": workspace_id(source),
            "mode": "rw",
        }
        try:
            write_state(value)
        except Exception:
            unmount_project(source)
            if isinstance(previous_source, str) and previous_gid is not None:
                mount_project(previous_source, previous_gid)
            raise
        print(f"local-agent grant established for {source}", flush=True)
        return value


def release() -> None:
    from lifecycle import reservation
    with LOCK, reservation():
        previous = read_state()
        if previous is None:
            return
        if 'workspaceId' not in previous:
            raise GrantError('legacy grant requires stopped-service migration')
        unmount_project(previous['hostPath'])
        remove_state()
        print("local-agent grant released", flush=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "local-agent-control/1"

    def log_message(self, format: str, *args: object) -> None:
        return

    def send_json(self, status: int, value: object) -> None:
        encoded = json.dumps(value, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def body(self) -> dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise GrantError("invalid content length") from error
        if length < 0 or length > 16 * 1024:
            raise GrantError("request body is too large")
        value = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(value, dict):
            raise GrantError("body must be an object")
        return value

    def do_GET(self) -> None:
        if self.path != "/grant":
            self.send_json(404, {"error": "not found"})
            return
        try:
            self.send_json(200, {"grant": read_state()})
        except Exception as error:
            self.send_json(500, {"error": str(error)})

    def do_POST(self) -> None:
        if self.path != "/grant":
            self.send_json(404, {"error": "not found"})
            return
        try:
            value = self.body()
            if value.get("mode", "rw") != "rw" or not isinstance(value.get("path"), str):
                raise GrantError("path and mode rw are required")
            self.send_json(200, {"grant": grant(value["path"])})
        except (GrantError, json.JSONDecodeError) as error:
            self.send_json(400, {"error": str(error)})
        except Exception as error:
            self.send_json(500, {"error": f"grant operation failed: {error}"})

    def do_DELETE(self) -> None:
        if self.path != "/grant":
            self.send_json(404, {"error": "not found"})
            return
        try:
            release()
            self.send_json(200, {"released": True})
        except GrantError as error:
            self.send_json(409, {"error": str(error)})
        except Exception as error:
            self.send_json(500, {"error": f"release operation failed: {error}"})


class PeerServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def verify_request(self, request: socket.socket, client_address: object) -> bool:
        pid, uid, _gid = struct.unpack("3i", request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i")))
        allowed = uid in (0, EXPECTED_UID)
        if not allowed:
            print(f"rejected local-agent-control peer pid={pid} uid={uid}", flush=True)
        return allowed


def main() -> None:
    Path(SOCKET_PATH).parent.mkdir(parents=True, exist_ok=True)
    try:
        os.unlink(SOCKET_PATH)
    except FileNotFoundError:
        pass
    server = PeerServer(SOCKET_PATH, Handler)
    os.chown(SOCKET_PATH, 0, grp.getgrnam(API_GROUP).gr_gid)
    os.chmod(SOCKET_PATH, 0o660)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        try:
            os.unlink(SOCKET_PATH)
        except FileNotFoundError:
            pass


if __name__ == "__main__":
    main()
