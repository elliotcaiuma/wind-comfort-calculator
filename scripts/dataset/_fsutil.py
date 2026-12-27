"""Filesystem helpers shared by the dataset storage tools (stdlib only).

- ``atomic_write_bytes`` / ``atomic_write_text`` / ``atomic_write_json`` write
  to a uniquely named temp file in the destination directory (``mkstemp`` —
  never a fixed ``.tmp`` sibling, so concurrent writers cannot collide), fsync
  the file, then ``os.replace`` onto the target. A reader sees either the old
  file or the complete new one, never a partial write.
- ``exclusive_lock`` holds an ``O_CREAT|O_EXCL`` lock file carrying the holder
  PID, timestamp and unique token; a lock older than ``stale_after`` seconds,
  or one whose recorded PID is no longer alive (best effort, after a 1 s grace
  period), is reclaimed (a reclaim failure raises ``LockError`` rather than
  spinning); only the lock this context created (matching token) is removed on
  exit.
"""
from __future__ import annotations

import json
import os
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path


class LockError(RuntimeError):
    """Raised when an exclusive lock is already held by another process."""


def _fsync_dir(path: Path) -> None:
    """Best-effort directory fsync (no-op on platforms that refuse it)."""
    try:
        fd = os.open(str(path), os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def atomic_write_bytes(path, data: bytes, *, fsync: bool = True) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(
        dir=str(path.parent), prefix=path.name + ".", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            if fsync:
                f.flush()
                os.fsync(f.fileno())
        os.replace(tmp, path)
        if fsync:
            _fsync_dir(path.parent)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def atomic_write_text(path, text: str, encoding: str = "utf-8", *,
                      fsync: bool = True) -> None:
    atomic_write_bytes(path, text.encode(encoding), fsync=fsync)


def atomic_write_json(path, obj, *, indent: int = 2,
                      fsync: bool = True) -> None:
    atomic_write_text(
        path, json.dumps(obj, indent=indent) + "\n", fsync=fsync
    )


def _lock_age(path: Path) -> float:
    """Seconds since the lock was created (timestamp in payload, else mtime)."""
    try:
        raw = path.read_text(encoding="utf-8")
        created = float(json.loads(raw).get("created"))
        return time.time() - created
    except (OSError, ValueError, TypeError, AttributeError):
        try:
            return time.time() - path.stat().st_mtime
        except OSError:
            return 0.0


def _lock_payload(path: Path):
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, AttributeError):
        return None
    return obj if isinstance(obj, dict) else None


def _write_all(fd: int, data: bytes) -> None:
    """Write all bytes to ``fd`` (os.write may be partial)."""
    view = memoryview(data)
    while view:
        n = os.write(fd, view)
        if n <= 0:
            raise OSError("short write")
        view = view[n:]


def _pid_alive(pid) -> bool:
    """Best-effort liveness check for a recorded holder PID.

    Returns False only when the process is known to be gone (or the PID is
    invalid); unknown errors count as alive so a live holder is never robbed.
    """
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    if pid == os.getpid():
        return True
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        # Explicit prototypes: HANDLE is pointer-sized, so without restype/
        # argtypes the 64-bit handle would be truncated to c_int and leaked.
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL,
                                         wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.GetExitCodeProcess.argtypes = [
            wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)
        ]
        kernel32.GetExitCodeProcess.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        handle = kernel32.OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION, False, pid
        )
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            return code.value == STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


@contextmanager
def exclusive_lock(path, *, stale_after: float | None = 3600.0):
    """Acquire an exclusive lock file; raise ``LockError`` if already held.

    A lock is reclaimed if it is older than ``stale_after`` seconds, or if its
    recorded PID is no longer alive (after a 1 s grace period). Pass
    ``stale_after=None`` to disable age-based reclaim; a dead holder's lock is
    still reclaimed. A reclaim failure raises ``LockError``.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    token = uuid.uuid4().hex
    payload = json.dumps(
        {"pid": os.getpid(), "created": time.time(), "token": token}
    ).encode()
    for _attempt in range(2):
        try:
            fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except OSError as exc:
            # Windows raises PermissionError (not FileExistsError) when the
            # lock path is an existing directory.
            exists_err = isinstance(exc, FileExistsError) or (
                isinstance(exc, PermissionError) and path.exists()
            )
            if not exists_err:
                raise
            age = _lock_age(path)
            holder = _lock_payload(path)
            pid = holder.get("pid") if holder is not None else None
            holder_dead = age > 1.0 and (
                holder is None or (
                    pid is not None and not _pid_alive(pid)
                )
            )
            if (stale_after is not None and age > stale_after) or holder_dead:
                # Reclaim atomically: move the lock aside, verify the moved
                # file still carries the stale token, then delete it. If a
                # new holder created the lock between our read and the rename,
                # restore it rather than deleting someone else's lock.
                reclaim = path.with_name(
                    f"{path.name}.reclaim-{uuid.uuid4().hex}"
                )
                try:
                    os.replace(path, reclaim)
                except FileNotFoundError:
                    # The holder released it between our check and the rename.
                    continue
                except OSError as exc2:
                    raise LockError(
                        f"stale lock could not be reclaimed: {path} ({exc2})"
                    ) from None
                try:
                    moved_holder = _lock_payload(reclaim)
                except OSError:
                    moved_holder = None
                expected_token = holder.get("token") if holder else None
                moved_token = moved_holder.get("token") if moved_holder else None
                same_lock = (
                    (holder is None and moved_holder is None)
                    or (holder is not None and moved_holder is not None
                        and moved_token == expected_token)
                )
                if not same_lock:
                    # Not the lock we inspected: try to put it back intact.
                    try:
                        raw_moved = reclaim.read_bytes()
                    except OSError:
                        raw_moved = b""
                    try:
                        fd2 = os.open(
                            str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY
                        )
                        try:
                            _write_all(fd2, raw_moved)
                        finally:
                            os.close(fd2)
                    except OSError:
                        pass
                    try:
                        reclaim.unlink()
                    except OSError:
                        pass
                    raise LockError(
                        f"lock changed while reclaiming: {path}"
                    ) from None
                try:
                    reclaim.unlink()
                except OSError as exc2:
                    raise LockError(
                        f"stale lock could not be reclaimed: {path} ({exc2})"
                    ) from None
                continue
            raise LockError(f"lock already held: {path}") from None
        try:
            _write_all(fd, payload)
        finally:
            os.close(fd)
        break
    else:
        raise LockError(f"lock already held: {path}")
    try:
        yield path
    finally:
        # Only remove the lock this context created (a slow holder whose lock
        # was reclaimed as stale must not delete the new holder's lock).
        try:
            raw = path.read_text(encoding="utf-8")
            if json.loads(raw).get("token") == token:
                path.unlink()
        except (OSError, ValueError, AttributeError):
            pass
