"""Isolated configuration loader for the detached AI Model Lab.

Reads environment variables strictly from ``ai_model_lab/.env`` without
touching or inheriting configuration from any external repository.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

AI_LAB_ROOT: Path = Path(__file__).resolve().parents[2]
_LOCAL_ENV_FILE: Path = AI_LAB_ROOT / ".env"

if _LOCAL_ENV_FILE.exists():
    load_dotenv(dotenv_path=_LOCAL_ENV_FILE, override=False)


def resolve_confined_path(base_dir: Path, relative_or_name: str) -> Path:
    """Resolve a path and enforce that it remains strictly inside ``base_dir``."""
    base_resolved = base_dir.resolve()
    candidate = (base_resolved / relative_or_name).resolve()
    if candidate != base_resolved and base_resolved not in candidate.parents:
        raise ValueError(f"Path escapes confined root {base_resolved}: {relative_or_name}")
    return candidate


@dataclass(frozen=True)
class LabConfig:
    """Immutable runtime settings for the detached AI environment."""

    env: str
    host: str
    port: int
    api_key: str
    max_prompt_chars: int
    max_tokens: int
    data_dir: Path
    checkpoint_dir: Path


def load_config() -> LabConfig:
    """Load validated settings scoped exclusively to ``AI_LAB_ROOT``."""
    data_rel = os.environ.get("AI_LAB_DATA_DIR", "data").strip() or "data"
    ckpt_rel = os.environ.get("AI_LAB_CHECKPOINT_DIR", "checkpoints").strip() or "checkpoints"

    data_dir = resolve_confined_path(AI_LAB_ROOT, data_rel)
    checkpoint_dir = resolve_confined_path(AI_LAB_ROOT, ckpt_rel)
    data_dir.mkdir(parents=True, exist_ok=True)
    checkpoint_dir.mkdir(parents=True, exist_ok=True)

    return LabConfig(
        env=os.environ.get("AI_LAB_ENV", "development").strip() or "development",
        host=os.environ.get("AI_LAB_HOST", "127.0.0.1").strip() or "127.0.0.1",
        port=max(1, min(65535, int(os.environ.get("AI_LAB_PORT", "8100")))),
        api_key=os.environ.get("AI_LAB_API_KEY", "").strip(),
        max_prompt_chars=max(64, int(os.environ.get("AI_LAB_MAX_PROMPT_CHARS", "2000"))),
        max_tokens=max(16, int(os.environ.get("AI_LAB_MAX_TOKENS", "256"))),
        data_dir=data_dir,
        checkpoint_dir=checkpoint_dir,
    )
