"""CLI check to confirm the AI Model Lab is strictly detached and secure."""

from __future__ import annotations

import json
import sys
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parents[1] / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from ai_lab.config import load_config  # noqa: E402
from ai_lab.security import verify_detached_environment  # noqa: E402


def main() -> int:
    cfg = load_config()
    report = verify_detached_environment()
    report["host"] = cfg.host
    report["port"] = cfg.port
    report["api_key_configured"] = bool(cfg.api_key)
    report["data_dir"] = str(cfg.data_dir)
    report["checkpoint_dir"] = str(cfg.checkpoint_dir)

    print(json.dumps(report, indent=2))
    return 0 if report["detached_ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
