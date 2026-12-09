"""Security helpers and isolation checks for the detached AI Model Lab."""

from __future__ import annotations

import hmac
import sys
from pathlib import Path

from .config import AI_LAB_ROOT, resolve_confined_path

UNSAFE_WEIGHT_EXTENSIONS = {".pkl", ".pickle", ".joblib", ".dill"}
SAFE_WEIGHT_EXTENSIONS = {".safetensors", ".json"}


def verify_api_key(provided_key: str | None, expected_key: str) -> bool:
    """Constant-time API key check; passes when no key is configured."""
    if not expected_key:
        return True
    if not provided_key:
        return False
    return hmac.compare_digest(provided_key.encode("utf-8"), expected_key.encode("utf-8"))


def sanitize_prompt(text: str, max_chars: int) -> str:
    """Strip control characters (except newlines/tabs) and enforce length bounds."""
    cleaned = "".join(ch for ch in text if ch >= " " or ch in "\n\t").strip()
    if not cleaned:
        raise ValueError("Prompt cannot be empty after sanitization.")
    if len(cleaned) > max_chars:
        raise ValueError(f"Prompt exceeds maximum length of {max_chars} characters.")
    return cleaned


def validate_checkpoint_path(checkpoint_dir: Path, filename: str) -> Path:
    """Ensure a model checkpoint path is confined and avoids unsafe pickle formats."""
    target = resolve_confined_path(checkpoint_dir, filename)
    suffix = target.suffix.lower()
    if suffix in UNSAFE_WEIGHT_EXTENSIONS:
        raise ValueError(
            f"Unsafe serialization extension '{suffix}' rejected; use safetensors or json."
        )
    return target


def verify_detached_environment() -> dict[str, object]:
    """Verify the interpreter runs inside ai_model_lab's own venv with no external repo coupling."""
    venv_root = (AI_LAB_ROOT / ".venv").resolve()
    prefix = Path(sys.prefix).resolve()
    in_local_venv = prefix == venv_root or venv_root in prefix.parents

    leaked_modules = [
        name for name in sys.modules if name == "django" or name.startswith(("django.", "skill_bank"))
    ]
    ai_root_resolved = AI_LAB_ROOT.resolve()
    leaked_paths = []
    for p in sys.path:
        if not p:
            continue
        try:
            resolved_p = Path(p).resolve()
            if resolved_p == ai_root_resolved or ai_root_resolved in resolved_p.parents:
                continue
        except OSError:
            pass
        if "skill_bank" in p.replace("\\", "/").lower():
            leaked_paths.append(p)

    return {
        "ai_lab_root": str(AI_LAB_ROOT),
        "sys_prefix": str(prefix),
        "in_local_venv": in_local_venv,
        "leaked_modules": leaked_modules,
        "leaked_paths": leaked_paths,
        "detached_ok": in_local_venv and not leaked_modules and not leaked_paths,
    }
