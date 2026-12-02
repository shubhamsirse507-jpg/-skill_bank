"""Encode and pack SkillGPT splits into deterministic numpy token shards."""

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
from ai_lab.tokenizer_shards import shard_splits  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Encode train/val/test JSONL splits into uint16/uint32 numpy shards."
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG_REL,
        help=f"Path to SkillGPT YAML config relative to repo root (default: {DEFAULT_CONFIG_REL}).",
    )
    parser.add_argument(
        "--splits",
        default="train,val,test",
        help="Comma-separated list of splits to shard (default: train,val,test).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
    args = build_parser().parse_args(argv)
    cfg = load_skillgpt_config(args.config)
    splits = tuple(s.strip() for s in args.splits.split(",") if s.strip())
    report = shard_splits(cfg, splits=splits)

    logging.info(
        "loss=n/a (sharding) | total_tokens=%d | tokens/sec=%.2f | shards_dir=%s",
        report.total_tokens,
        report.tokens_per_sec,
        report.shards_dir,
    )
    print(json.dumps(asdict(report), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
