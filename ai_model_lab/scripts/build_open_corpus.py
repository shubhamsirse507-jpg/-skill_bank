"""Convert openly licensed local docs into verified raw JSONL rows for SkillGPT."""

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

from ai_lab.corpus_builder import build_open_corpus  # noqa: E402
from ai_lab.skillgpt_config import DEFAULT_CONFIG_REL, load_skillgpt_config  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Convert openly licensed local .md/.rst/.txt/.py/.c/.h/.cs files into raw SkillGPT JSONL."
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG_REL,
        help=f"Path to SkillGPT YAML config relative to repo root (default: {DEFAULT_CONFIG_REL}).",
    )
    parser.add_argument(
        "--source-id",
        required=True,
        help="Registered Source ID from data/SOURCES.md.",
    )
    parser.add_argument(
        "--skill",
        required=True,
        help="Skill label for generated records (e.g., Python, Django, Git).",
    )
    parser.add_argument(
        "--input-subdir",
        default=None,
        help="Optional subdirectory inside data.sources_dir (defaults to <source-id>).",
    )
    parser.add_argument(
        "--output-name",
        default=None,
        help="Optional output JSONL filename inside data.raw_dir (defaults to <source-id>_corpus.jsonl).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
    args = build_parser().parse_args(argv)
    cfg = load_skillgpt_config(args.config)

    report = build_open_corpus(
        cfg,
        source_id=args.source_id,
        skill=args.skill,
        input_subdir=args.input_subdir,
        output_filename=args.output_name,
    )
    logging.info(
        "loss=n/a (corpus_builder) | files=%d | records=%d | records/sec=%.2f | approx_tokens/sec=%.2f",
        report.files_scanned,
        report.records_written,
        report.records_per_sec,
        report.approx_tokens_per_sec,
    )
    print(json.dumps(asdict(report), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
