"""Tests for scripts/dataset/_fsutil.py (atomic writes + exclusive lock)."""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from dataset import _fsutil as F  # noqa: E402


def test_atomic_write_bytes_leaves_no_tmp_and_replaces(tmp_path):
    target = tmp_path / "sub" / "a.bin"
    F.atomic_write_bytes(target, b"one")
    assert target.read_bytes() == b"one"
    F.atomic_write_bytes(target, b"two")
    assert target.read_bytes() == b"two"
    assert [p.name for p in target.parent.iterdir()] == ["a.bin"]


def test_atomic_write_json_round_trip(tmp_path):
    target = tmp_path / "j.json"
    obj = {"b": 1, "a": [1, 2]}
    F.atomic_write_json(target, obj)
    assert json.loads(target.read_text()) == obj
    assert target.read_text().endswith("\n")
    assert not list(tmp_path.glob("*.tmp"))


def test_exclusive_lock_blocks_second_holder(tmp_path):
    lock = tmp_path / "x.lock"
    with F.exclusive_lock(lock):
        assert lock.exists()
        payload = json.loads(lock.read_text())
        assert payload["pid"] == os.getpid()
        with pytest.raises(F.LockError):
            with F.exclusive_lock(lock):
                pass  # pragma: no cover
    assert not lock.exists()
    # re-acquirable after release
    with F.exclusive_lock(lock):
        assert lock.exists()


def test_exclusive_lock_reclaims_stale(tmp_path):
    lock = tmp_path / "x.lock"
    lock.write_text(json.dumps({"pid": 999999, "created": time.time() - 10_000}))
    with F.exclusive_lock(lock, stale_after=60.0):
        assert json.loads(lock.read_text())["pid"] == os.getpid()
    assert not lock.exists()


def test_exclusive_lock_stale_reclaim_failure_raises_not_spins(tmp_path):
    lock = tmp_path / "x.lock"
    lock.mkdir()  # unlink on a directory fails on every platform
    with pytest.raises(F.LockError, match="could not be reclaimed"):
        with F.exclusive_lock(lock, stale_after=-1.0):
            pass  # pragma: no cover


def test_exclusive_lock_release_keeps_lock_with_other_token(tmp_path):
    lock = tmp_path / "x.lock"
    with F.exclusive_lock(lock):
        # simulate a stale reclaim by another holder: replace payload token
        lock.write_text(json.dumps({"pid": 1, "created": time.time(),
                                    "token": "someone-else"}))
    # the original holder must not unlink a lock it no longer owns
    assert lock.exists()


def test_exclusive_lock_reclaims_recent_dead_pid(tmp_path):
    lock = tmp_path / "x.lock"
    lock.write_text(json.dumps({"pid": 999999, "created": time.time() - 2.0}))
    with F.exclusive_lock(lock, stale_after=None):
        assert json.loads(lock.read_text())["pid"] == os.getpid()
    assert not lock.exists()


def test_exclusive_lock_keeps_recent_live_pid(tmp_path):
    lock = tmp_path / "x.lock"
    lock.write_text(json.dumps({"pid": os.getpid(),
                                "created": time.time() - 2.0}))
    with pytest.raises(F.LockError):
        with F.exclusive_lock(lock, stale_after=None):
            pass  # pragma: no cover


def test_exclusive_lock_malformed_payload_reclaimed_only_after_grace(tmp_path):
    lock = tmp_path / "x.lock"
    lock.write_text("not json")
    # fresh malformed payload: still respected (could be mid-write)
    with pytest.raises(F.LockError):
        with F.exclusive_lock(lock, stale_after=None):
            pass  # pragma: no cover
    # old malformed payload: reclaimable (no live PID to trust)
    old = time.time() - 5.0
    os.utime(lock, (old, old))
    with F.exclusive_lock(lock, stale_after=None):
        assert json.loads(lock.read_text())["pid"] == os.getpid()
    assert not lock.exists()


def test_pid_alive_validation():
    assert F._pid_alive(os.getpid()) is True
    assert F._pid_alive(0) is False
    assert F._pid_alive(-1) is False
    assert F._pid_alive(True) is False
    assert F._pid_alive("123") is False
    assert F._pid_alive(None) is False


def test_write_all_handles_partial_writes(tmp_path, monkeypatch):
    p = tmp_path / "w.bin"
    fd = os.open(str(p), os.O_CREAT | os.O_WRONLY)
    real_write = os.write
    calls = []

    def fake_write(fd_, data):
        chunk = bytes(data)[:2]
        calls.append(len(chunk))
        return real_write(fd_, chunk)

    monkeypatch.setattr(F.os, "write", fake_write)
    try:
        F._write_all(fd, b"abcdefg")
    finally:
        os.close(fd)
    assert p.read_bytes() == b"abcdefg"
    assert len(calls) > 1
