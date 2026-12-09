"""Evaluate SkillGPT val/test perplexity, leakage audit, and 4-task generations."""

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
        description="Evaluate trained SkillGPT weights on held-out val/test shards and 4 tasks."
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
        "--weights",
        default=None,
        help="Optional explicit .safetensors weights path (defaults to <checkpoint-dir>/best/model.safetensors).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
    args = build_parser().parse_args(argv)
    cfg = load_skillgpt_config(args.config)

    from ai_lab.evaluator import evaluate_skillgpt

    ckpt_dir = Path(args.checkpoint_dir).resolve() if args.checkpoint_dir else None
    weights_path = Path(args.weights).resolve() if args.weights else None
    report = evaluate_skillgpt(cfg, checkpoint_dir=ckpt_dir, weights_path=weights_path)

    logging.info(
        "val_loss=%.4f (ppl=%.2f) | test_loss=%.4f (ppl=%.2f) | overlaps=%d | tokens/sec=%.1f",
        report.val_loss,
        report.val_perplexity,
        report.test_loss,
        report.test_perplexity,
        report.train_test_overlaps,
        report.tokens_per_sec,
    )
    print(json.dumps(asdict(report), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
