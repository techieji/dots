import os
from pathlib import Path


class GrantError(ValueError):
    pass


def canonical_project(requested: str, allowed_roots: list[str], expected_uid: int) -> tuple[str, int]:
    if not requested or "\x00" in requested:
        raise GrantError("path is required")
    try:
        path = Path(requested).resolve(strict=True)
    except (FileNotFoundError, RuntimeError, OSError) as error:
        raise GrantError("path does not resolve to an existing directory") from error
    if not path.is_dir():
        raise GrantError("path must be a directory")

    roots = [Path(root).resolve(strict=True) for root in allowed_roots]
    if not any(path == root or root in path.parents for root in roots):
        raise GrantError("path is outside the configured project roots")

    forbidden = [Path("/persist"), Path("/run"), Path("/etc"), Path("/home/prajasekar/.ssh"), Path("/home/prajasekar/.config")]
    if any(path == item or item in path.parents for item in forbidden):
        raise GrantError("path overlaps a sensitive location")

    stat = os.stat(path, follow_symlinks=False)
    if stat.st_uid != expected_uid:
        raise GrantError("project directory is not owned by the configured user")
    return str(path), stat.st_gid
