"""Resumable fp16 + GradScaler training CLI for SkillGPT."""

from __future__ import annotations

import argparse
import json
import logging
import sys
from dataclasses import asdict
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parents[1] / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from ai_lab.skillgpt_config import DEFAULT_CONFIG_REL, load_skillgpt_config  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Train SkillGPT from pre-tokenized shards with fp16 + GradScaler and checkpoint resume."
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG_REL,
        help=f"Path to SkillGPT YAML config relative to repo root (default: {DEFAULT_CONFIG_REL}).",
    )
    parser.add_argument(
        "--checkpoint-dir",
        default=None,
        help="Optional checkpoint directory override (e.g., Google Drive path on Colab).",
    )
    parser.add_argument(
        "--max-steps",
        type=int,
        default=None,
        help="Optional override for training.max_steps.",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Start fresh instead of resuming from latest.json.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
    args = build_parser().parse_args(argv)
    cfg = load_skillgpt_config(args.config)

    from ai_lab.trainer import train_skillgpt

    ckpt_dir = Path(args.checkpoint_dir).resolve() if args.checkpoint_dir else None
    report = train_skillgpt(
        cfg,
        checkpoint_dir=ckpt_dir,
        max_steps_override=args.max_steps,
        resume=False if args.no_resume else None,
    )
    logging.info(
        "finished step=%d | train_loss=%.4f | best_val_loss=%.4f | tokens/sec=%.1f",
        report.end_step,
        report.last_train_loss,
        report.best_val_loss,
        report.tokens_per_sec,
    )
    print(json.dumps(asdict(report), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
