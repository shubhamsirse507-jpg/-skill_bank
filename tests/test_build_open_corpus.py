"""Tests for the open-licensed corpus builder CLI and license/PII guards."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from ai_lab.corpus_builder import build_open_corpus
from ai_lab.data_prep import prepare_dataset
from ai_lab.skillgpt_config import load_skillgpt_config


def _setup_corpus_env(tmp_path: Path, pii_action: str = "reject") -> Path:
    (tmp_path / "data" / "sources" / "python_docs_psf").mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "raw").mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "SOURCES.md").write_text(
        "| Source ID | Name | License |\n| --- | --- | --- |\n"
        "| python_docs_psf | Python Docs | PSF-2.0 |\n",
        encoding="utf-8",
    )

    base_cfg = yaml.safe_load(Path("configs/skillgpt.yaml").read_text(encoding="utf-8"))
    base_cfg["data"]["pii_action"] = pii_action
    base_cfg["data"]["corpus_chunk_chars"] = 140
    base_cfg["data"]["train_ratio"] = 0.6
    base_cfg["data"]["val_ratio"] = 0.2
    base_cfg["data"]["test_ratio"] = 0.2
    cfg_path = tmp_path / "skillgpt.yaml"
    cfg_path.write_text(yaml.safe_dump(base_cfg), encoding="utf-8")
    return cfg_path


def test_build_open_corpus_cli_help() -> None:
    res = subprocess.run(
        [sys.executable, "scripts/build_open_corpus.py", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0
    assert "--source-id" in res.stdout
    assert "--skill" in res.stdout


def test_build_open_corpus_parses_md_rst_enforces_source_and_feeds_prepare(tmp_path: Path) -> None:
    cfg_path = _setup_corpus_env(tmp_path)
    src_dir = tmp_path / "data" / "sources" / "python_docs_psf"

    (src_dir / "basics.md").write_text(
        "# Functions\n\nFunctions encapsulate reusable blocks of logic with clear inputs and outputs.\n\n"
        "# Learning Roadmap\n\nWeek 1 covers syntax and loops, then functions, testing, and packaging.\n\n"
        "# Contact PII\n\nSend questions to private.student@example.com for grading.\n",
        encoding="utf-8",
    )
    (src_dir / "classes.rst").write_text(
        "Classes\n=======\n\nClasses bundle data attributes and methods into reusable objects cleanly.\n",
        encoding="utf-8",
    )

    cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)
    with pytest.raises(ValueError, match="not registered"):
        build_open_corpus(cfg, source_id="unregistered_id", skill="Python")

    with pytest.raises(ValueError, match="escapes confined root"):
        build_open_corpus(cfg, source_id="python_docs_psf", skill="Python", input_subdir="../raw")

    report = build_open_corpus(cfg, source_id="python_docs_psf", skill="Python")
    assert report.files_scanned == 2
    assert report.records_written == 3
    assert report.rejected_pii == 1

    prep_report = prepare_dataset(cfg)
    assert prep_report.valid_kept == 3
    assert prep_report.overlap_count == 0
