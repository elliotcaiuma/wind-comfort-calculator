"""Shared fixtures for the dataset D3 tests."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import _dataset_factory as F  # noqa: E402
from dataset import pack as P  # noqa: E402


@pytest.fixture(scope="session")
def packed_dataset(tmp_path_factory):
    """A packed standard synthetic dataset (30 accepted + 1 rejected)."""
    root = tmp_path_factory.mktemp("wcc_packed")
    F.build_standard_root(root)
    P.write_pack(root, seed=0, generator_version="test")
    return root
