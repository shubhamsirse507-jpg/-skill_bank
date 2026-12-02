"""Tests for the tracked starter seed dataset and smoke YAML config."""

from __future__ import annotations

import shutil
from pathlib import Path

from ai_lab.data_prep import prepare_dataset
from ai_lab.skillgpt_config import load_skillgpt_config


def test_smoke_config_and_seed_dataset_prepare_cleanly(tmp_path: Path) -> None:
    (tmp_path / "data" / "raw").mkdir(parents=True, exist_ok=True)
    shutil.copy2("configs/skillgpt_smoke.yaml", tmp_path / "skillgpt_smoke.yaml")
    shutil.copy2("data/SOURCES.md", tmp_path / "data" / "SOURCES.md")
    shutil.copy2(
        "data/examples/seed_coaching.jsonl",
        tmp_path / "data" / "raw" / "seed_coaching.jsonl",
    )

    cfg = load_skillgpt_config("skillgpt_smoke.yaml", root_dir=tmp_path)
    report = prepare_dataset(cfg)

    assert report.total_read == 40
    assert report.valid_kept == 40
    assert report.rejected_invalid == 0
    assert report.rejected_pii == 0
    assert report.overlap_count == 0
    assert report.train_count + report.val_count + report.test_count == 40
