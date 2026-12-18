from __future__ import annotations

import os

import pytest

from ingest.config import ConfigError, check_db_dir


def test_existing_writable_dir_passes(tmp_path):
    check_db_dir(str(tmp_path / "s.sqlite"))


def test_existing_db_file_passes(tmp_path):
    db = tmp_path / "s.sqlite"
    db.write_bytes(b"")
    check_db_dir(str(db))


def test_missing_dir_raises(tmp_path):
    missing = tmp_path / "missing"
    with pytest.raises(ConfigError, match=f"{missing} does not exist"):
        check_db_dir(str(missing / "s.sqlite"))


def test_parent_is_a_file_raises(tmp_path):
    parent = tmp_path / "file"
    parent.write_text("x")
    with pytest.raises(ConfigError, match=f"{parent} is not a directory"):
        check_db_dir(str(parent / "s.sqlite"))


@pytest.mark.skipif(os.geteuid() == 0, reason="root bypasses directory permissions")
def test_read_only_dir_raises(tmp_path):
    ro = tmp_path / "ro"
    ro.mkdir()
    ro.chmod(0o500)
    try:
        with pytest.raises(ConfigError, match=f"{ro} is not writable"):
            check_db_dir(str(ro / "s.sqlite"))
    finally:
        ro.chmod(0o700)


def test_bare_filename_checks_cwd(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    check_db_dir("ingest.sqlite")


@pytest.mark.skipif(os.geteuid() == 0, reason="root bypasses directory permissions")
def test_bare_filename_in_read_only_cwd_raises(tmp_path, monkeypatch):
    ro = tmp_path / "ro"
    ro.mkdir()
    monkeypatch.chdir(ro)
    ro.chmod(0o500)
    try:
        with pytest.raises(ConfigError, match=f"{ro} is not writable"):
            check_db_dir("ingest.sqlite")
    finally:
        ro.chmod(0o700)
