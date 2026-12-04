"""Tests for the defensive cybersecurity starter dataset."""

from __future__ import annotations

import shutil
from pathlib import Path

from ai_lab.data_prep import prepare_dataset
from ai_lab.skillgpt_config import load_skillgpt_config


def test_defensive_security_seed_prepares_cleanly(tmp_path: Path) -> None:
    (tmp_path / "data" / "raw").mkdir(parents=True, exist_ok=True)
    shutil.copy2("configs/skillgpt_smoke.yaml", tmp_path / "skillgpt_smoke.yaml")
    shutil.copy2("data/SOURCES.md", tmp_path / "data" / "SOURCES.md")
    shutil.copy2(
        "data/examples/defensive_security_seed.jsonl",
        tmp_path / "data" / "raw" / "defensive_security_seed.jsonl",
    )

    cfg = load_skillgpt_config("skillgpt_smoke.yaml", root_dir=tmp_path)
    report = prepare_dataset(cfg)

    assert report.total_read == 16
    assert report.valid_kept == 16
    assert report.rejected_invalid == 0
    assert report.rejected_pii == 0
    assert report.overlap_count == 0
