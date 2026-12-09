"""Prepare, anonymize, split, and audit raw JSONL datasets for SkillGPT."""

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

from ai_lab.data_prep import prepare_dataset  # noqa: E402
from ai_lab.skillgpt_config import DEFAULT_CONFIG_REL, load_skillgpt_config  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Clean, anonymize, split, and verify zero-overlap SkillGPT datasets."
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG_REL,
        help=f"Path to SkillGPT YAML config relative to repo root (default: {DEFAULT_CONFIG_REL}).",
    )
    parser.add_argument(
        "--input",
        action="append",
        default=None,
        help="Optional relative JSONL path inside data.raw_dir (repeatable).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
    args = build_parser().parse_args(argv)
    cfg = load_skillgpt_config(args.config)
    report = prepare_dataset(cfg, input_files=args.input)

    logging.info(
        "loss=n/a (data_prep) | records/sec=%.2f | approx_tokens/sec=%.2f | "
        "train=%d val=%d test=%d | rejected_pii=%d overlaps=%d",
        report.records_per_sec,
        report.approx_tokens_per_sec,
        report.train_count,
        report.val_count,
        report.test_count,
        report.rejected_pii,
        report.overlap_count,
    )
    print(json.dumps(asdict(report), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
