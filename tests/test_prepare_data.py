"""Tests for SkillGPT dataset preparation, PII filtering, licensing, and overlap checks."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from ai_lab.data_prep import RawRecord, find_split_overlaps, prepare_dataset
from ai_lab.skillgpt_config import load_skillgpt_config


def _write_test_setup(tmp_path: Path, pii_action: str = "reject", register_source: bool = True) -> Path:
    raw_dir = tmp_path / "data" / "raw"
    proc_dir = tmp_path / "data" / "processed"
    raw_dir.mkdir(parents=True, exist_ok=True)
    proc_dir.mkdir(parents=True, exist_ok=True)

    sources_md = tmp_path / "data" / "SOURCES.md"
    if register_source:
        sources_md.write_text(
            "# Sources\n\n| Source ID | Name | URL | License | PII | Tasks | Notes |\n"
            "| --- | --- | --- | --- | --- | --- | --- |\n"
            "| cc0_seed | Seed | local | CC0-1.0 | No PII | all | smoke test |\n",
            encoding="utf-8",
        )
    else:
        sources_md.write_text(
            "# Sources\n\n| Source ID | Name |\n| --- | --- |\n| *(none yet)* | - |\n",
            encoding="utf-8",
        )

    base_cfg = yaml.safe_load(Path("configs/skillgpt.yaml").read_text(encoding="utf-8"))
    base_cfg["data"]["raw_dir"] = "data/raw"
    base_cfg["data"]["processed_dir"] = "data/processed"
    base_cfg["data"]["sources_doc"] = "data/SOURCES.md"
    base_cfg["data"]["pii_action"] = pii_action
    base_cfg["data"]["train_ratio"] = 0.6
    base_cfg["data"]["val_ratio"] = 0.2
    base_cfg["data"]["test_ratio"] = 0.2

    cfg_path = tmp_path / "skillgpt.yaml"
    cfg_path.write_text(yaml.safe_dump(base_cfg), encoding="utf-8")
    return cfg_path


def _sample_rows() -> list[dict[str, str]]:
    return [
        {
            "task": "assess_level",
            "skill": "Python",
            "input": "I can write loops and functions using lists and dictionaries.",
            "output": "You are at a solid beginner-intermediate level in Python fundamentals.",
            "source_id": "cc0_seed",
        },
        {
            "task": "create_roadmap",
            "skill": "Python",
            "input": "Goal is building REST APIs with Django over 4 weeks.",
            "output": "Week 1: HTTP basics. Week 2: Django models. Week 3: DRF views. Week 4: Tests.",
            "source_id": "cc0_seed",
        },
        {
            "task": "teach_concept",
            "skill": "Git",
            "input": "Explain git rebase versus git merge in simple terms.",
            "output": "Merge keeps branching history intact; rebase replays commits cleanly onto a base.",
            "source_id": "cc0_seed",
        },
        {
            "task": "give_feedback",
            "skill": "SQL",
            "input": "SELECT * FROM users WHERE active = 1 ORDER BY created_at DESC;",
            "output": "Specify needed columns instead of wildcard select and ensure an index on created_at.",
            "source_id": "cc0_seed",
        },
        {
            "task": "teach_concept",
            "skill": "Docker",
            "input": "What is the difference between a Docker image and a container?",
            "output": "An image is a read-only template; a container is a running instance of that image.",
            "source_id": "cc0_seed",
        },
    ]


def test_prepare_data_cli_help() -> None:
    res = subprocess.run(
        [sys.executable, "scripts/prepare_data.py", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0
    assert "--config" in res.stdout
    assert "--input" in res.stdout


def test_prepare_data_requires_registered_source(tmp_path: Path) -> None:
    cfg_path = _write_test_setup(tmp_path, register_source=False)
    (tmp_path / "data" / "raw" / "rows.jsonl").write_text(
        json.dumps(_sample_rows()[0]) + "\n", encoding="utf-8"
    )
    cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)
    with pytest.raises(ValueError, match="No registered dataset sources"):
        prepare_dataset(cfg)


def test_prepare_data_pii_reject_and_redact(tmp_path: Path) -> None:
    rows = _sample_rows()
    rows.append(
        {
            "task": "give_feedback",
            "skill": "Python",
            "input": "Email me at student@example.com or call 555-123-4567.",
            "output": "Do not include contact details inside coding assignments.",
            "source_id": "cc0_seed",
        }
    )

    cfg_reject_path = _write_test_setup(tmp_path, pii_action="reject")
    (tmp_path / "data" / "raw" / "rows.jsonl").write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )
    cfg_reject = load_skillgpt_config(cfg_reject_path.name, root_dir=tmp_path)
    report_reject = prepare_dataset(cfg_reject)
    assert report_reject.rejected_pii == 1
    assert report_reject.valid_kept == 5
    assert report_reject.overlap_count == 0

    cfg_redact_path = _write_test_setup(tmp_path, pii_action="redact")
    cfg_redact = load_skillgpt_config(cfg_redact_path.name, root_dir=tmp_path)
    report_redact = prepare_dataset(cfg_redact)
    assert report_redact.redacted_pii == 1
    assert report_redact.valid_kept == 6

    combined_out = (
        (tmp_path / "data" / "processed" / "train.jsonl").read_text(encoding="utf-8")
        + (tmp_path / "data" / "processed" / "val.jsonl").read_text(encoding="utf-8")
        + (tmp_path / "data" / "processed" / "test.jsonl").read_text(encoding="utf-8")
    )
    assert "student@example.com" not in combined_out
    assert "555-123-4567" not in combined_out
    assert "[EMAIL]" in combined_out
    assert "[PHONE]" in combined_out


def test_prepare_data_is_deterministic_and_blocks_escape(tmp_path: Path) -> None:
    cfg_path = _write_test_setup(tmp_path)
    rows = _sample_rows()
    # Duplicate exact row to verify deduplication
    rows.append(dict(rows[0]))
    (tmp_path / "data" / "raw" / "rows.jsonl").write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )

    cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)
    rep1 = prepare_dataset(cfg)
    train_first = (tmp_path / "data" / "processed" / "train.jsonl").read_text(encoding="utf-8")
    rep2 = prepare_dataset(cfg)
    train_second = (tmp_path / "data" / "processed" / "train.jsonl").read_text(encoding="utf-8")

    assert rep1.deduped_dropped == 1
    assert rep1.train_count == rep2.train_count
    assert train_first == train_second

    with pytest.raises(ValueError, match="escapes confined root"):
        prepare_dataset(cfg, input_files=["../SOURCES.md"])


def test_overlap_detector_catches_train_eval_leakage() -> None:
    tr = [
        RawRecord(
            task="teach_concept",
            skill="Python",
            user_input="Explain list comprehensions briefly.",
            target_output="A list comprehension builds a new list concisely from an iterable.",
            source_id="cc0_seed",
        )
    ]
    ev = [
        RawRecord(
            task="teach_concept",
            skill="Python",
            user_input="Explain list comprehensions briefly.",
            target_output="Different answer text.",
            source_id="cc0_seed",
        )
    ]
    overlaps = find_split_overlaps(tr, ev, ngram_size=5)
    assert len(overlaps) == 1


def test_prepare_dataset_drops_boilerplate_near_duplicates(tmp_path: Path) -> None:
    cfg_path = _write_test_setup(tmp_path)
    rows = _sample_rows()
    # Add two distinct prompts with identical boilerplate output and one near-duplicate output
    rows.append(
        {
            "task": "teach_concept",
            "skill": "Python",
            "input": "Different question one about lists and loops",
            "output": "You are at a solid beginner-intermediate level in Python fundamentals.",
            "source_id": "cc0_seed",
        }
    )
    rows.append(
        {
            "task": "teach_concept",
            "skill": "Python",
            "input": "Different question two about git rebase",
            "output": "Merge keeps branching history intact; rebase replays commits cleanly onto a base branch today.",
            "source_id": "cc0_seed",
        }
    )
    (tmp_path / "data" / "raw" / "rows.jsonl").write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )
    cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)
    report = prepare_dataset(cfg)
    assert report.overlap_count == 0
    assert report.deduped_dropped >= 1
