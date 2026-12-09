"""Isolation and security boundary tests for ai_model_lab."""

from __future__ import annotations

from pathlib import Path
import pytest

from ai_lab.config import AI_LAB_ROOT, load_config, resolve_confined_path
from ai_lab.security import (
    sanitize_prompt,
    validate_checkpoint_path,
    verify_api_key,
    verify_detached_environment,
)


def test_environment_is_detached_from_skill_bank() -> None:
    report = verify_detached_environment()
    assert report["in_local_venv"] is True
    assert report["leaked_modules"] == []
    assert report["leaked_paths"] == []
    assert report["detached_ok"] is True


def test_confined_paths_reject_traversal() -> None:
    cfg = load_config()
    assert cfg.data_dir.parent == AI_LAB_ROOT.resolve()
    assert cfg.checkpoint_dir.parent == AI_LAB_ROOT.resolve()

    with pytest.raises(ValueError, match="escapes confined root"):
        resolve_confined_path(cfg.checkpoint_dir, "../skill_bank/db.sqlite3")


def test_checkpoint_rejects_unsafe_pickle_formats() -> None:
    ckpt_dir = Path(load_config().checkpoint_dir)
    for bad in ("weights.pkl", "model.pickle", "clf.joblib"):
        with pytest.raises(ValueError, match="Unsafe serialization"):
            validate_checkpoint_path(ckpt_dir, bad)

    safe = validate_checkpoint_path(ckpt_dir, "model_v1.safetensors")
    assert safe.name == "model_v1.safetensors"


def test_prompt_sanitization_and_api_key_verification() -> None:
    assert sanitize_prompt("hello\x00 world\n", 100) == "hello world"
    with pytest.raises(ValueError, match="empty"):
        sanitize_prompt("\x00\x01   ", 100)
    with pytest.raises(ValueError, match="exceeds"):
        sanitize_prompt("a" * 50, 10)

    assert verify_api_key(None, "") is True
    assert verify_api_key(None, "secret") is False
    assert verify_api_key("wrong", "secret") is False
    assert verify_api_key("secret", "secret") is True
