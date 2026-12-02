"""Tests for SkillGPT tokenizer training and numpy binary sharding."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from ai_lab.data_prep import prepare_dataset
from ai_lab.skillgpt_config import load_skillgpt_config
from ai_lab.tokenizer_shards import load_tokenizer, shard_splits, train_tokenizer


def test_tokenizer_and_shard_cli_help() -> None:
    for script in ("scripts/train_tokenizer.py", "scripts/shard_data.py"):
        res = subprocess.run(
            [sys.executable, script, "--help"],
            capture_output=True,
            text=True,
            check=False,
        )
        assert res.returncode == 0
        assert "--config" in res.stdout


def test_train_tokenizer_and_shard_end_to_end(tmp_path: Path) -> None:
    pytest.importorskip("tokenizers")
    np = pytest.importorskip("numpy")

    raw_dir = tmp_path / "data" / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    sources_md = tmp_path / "data" / "SOURCES.md"
    sources_md.write_text(
        "| Source ID | Name | License |\n| --- | --- | --- |\n| cc0_seed | Seed | CC0-1.0 |\n",
        encoding="utf-8",
    )

    rows = [
        {
            "task": "assess_level",
            "skill": "Python",
            "input": "I know loops, lists, and functions in Python.",
            "output": "Beginner-intermediate level; practice classes and tests next.",
            "source_id": "cc0_seed",
        },
        {
            "task": "create_roadmap",
            "skill": "Django",
            "input": "Need a 2-week plan for Django REST Framework.",
            "output": "Week 1: models and serializers. Week 2: viewsets and pytest.",
            "source_id": "cc0_seed",
        },
        {
            "task": "teach_concept",
            "skill": "SQL",
            "input": "Explain what a foreign key constraint does.",
            "output": "A foreign key enforces referential integrity between two tables.",
            "source_id": "cc0_seed",
        },
        {
            "task": "give_feedback",
            "skill": "Git",
            "input": "I committed .env with secrets by mistake.",
            "output": "Rotate credentials immediately and remove .env from history.",
            "source_id": "cc0_seed",
        },
    ]
    (raw_dir / "seed.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    base_cfg = yaml.safe_load(Path("configs/skillgpt.yaml").read_text(encoding="utf-8"))
    base_cfg["tokenizer"]["vocab_size"] = 512
    base_cfg["tokenizer"]["min_frequency"] = 1
    base_cfg["tokenizer"]["shard_size_tokens"] = 64
    base_cfg["model"]["vocab_size"] = 512
    base_cfg["data"]["train_ratio"] = 0.5
    base_cfg["data"]["val_ratio"] = 0.25
    base_cfg["data"]["test_ratio"] = 0.25
    cfg_path = tmp_path / "skillgpt.yaml"
    cfg_path.write_text(yaml.safe_dump(base_cfg), encoding="utf-8")

    cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)
    prepare_dataset(cfg)

    tok_report = train_tokenizer(cfg)
    assert tok_report.vocab_size <= 512
    assert tok_report.examples_used == 2

    tok = load_tokenizer(cfg)
    for special in cfg.tasks.special_tokens:
        assert tok.token_to_id(special) is not None

    shard_report = shard_splits(cfg)
    assert shard_report.dtype == "uint16"
    assert shard_report.total_tokens > 0
    for split_name in ("train", "val", "test"):
        stats = shard_report.splits[split_name]
        assert len(stats.shard_files) >= 1
        arr = np.load(
            tmp_path / "data" / "processed" / "shards" / stats.shard_files[0],
            mmap_mode="r",
            allow_pickle=False,
        )
        assert arr.dtype == np.uint16
        assert arr.size > 0
