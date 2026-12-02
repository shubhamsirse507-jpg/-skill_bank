"""Train the SkillGPT Byte-Level BPE tokenizer on train.jsonl only."""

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
from ai_lab.tokenizer_shards import train_tokenizer  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Train SkillGPT Byte-Level BPE tokenizer strictly on the training split."
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG_REL,
        help=f"Path to SkillGPT YAML config relative to repo root (default: {DEFAULT_CONFIG_REL}).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
    args = build_parser().parse_args(argv)
    cfg = load_skillgpt_config(args.config)
    report = train_tokenizer(cfg)

    logging.info(
        "loss=n/a (tokenizer) | vocab_size=%d | examples=%d | examples/sec=%.2f | approx_tokens/sec=%.2f",
        report.vocab_size,
        report.examples_used,
        report.examples_per_sec,
        report.approx_tokens_per_sec,
    )
    print(json.dumps(asdict(report), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
