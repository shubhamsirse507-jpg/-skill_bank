"""Tests for SkillGPT evaluation, perplexity, leakage audit, and 4-task sampling."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from ai_lab.data_prep import prepare_dataset
from ai_lab.skillgpt_config import load_skillgpt_config


def test_evaluate_cli_help() -> None:
    res = subprocess.run(
        [sys.executable, "scripts/evaluate.py", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0
    assert "--config" in res.stdout
    assert "--checkpoint-dir" in res.stdout
    assert "--weights" in res.stdout


def test_evaluate_end_to_end_and_leakage_guard(tmp_path: Path) -> None:
    pytest.importorskip("torch")
    pytest.importorskip("numpy")
    pytest.importorskip("tokenizers")
    pytest.importorskip("safetensors")

    from ai_lab.evaluator import audit_train_test_jsonl, evaluate_skillgpt
    from ai_lab.tokenizer_shards import shard_splits, train_tokenizer
    from ai_lab.trainer import train_skillgpt

    raw_dir = tmp_path / "data" / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "SOURCES.md").write_text(
        "| Source ID | Name | License |\n| --- | --- | --- |\n| cc0_seed | Seed | CC0-1.0 |\n",
        encoding="utf-8",
    )

    rows = [
        {
            "task": "assess_level",
            "skill": "Python",
            "input": "I know loops and lists.",
            "output": "Beginner-intermediate level; practice functions and testing next.",
            "source_id": "cc0_seed",
        },
        {
            "task": "create_roadmap",
            "skill": "Python",
            "input": "Four weeks to learn Django APIs.",
            "output": "Week 1 HTTP, Week 2 models, Week 3 DRF serializers, Week 4 pytest.",
            "source_id": "cc0_seed",
        },
        {
            "task": "teach_concept",
            "skill": "Python",
            "input": "Explain decorators briefly.",
            "output": "A decorator wraps a function to extend its behavior cleanly.",
            "source_id": "cc0_seed",
        },
        {
            "task": "give_feedback",
            "skill": "Python",
            "input": "for i in range(len(items)): print(items[i])",
            "output": "Iterate directly over items instead of indexing by range(len).",
            "source_id": "cc0_seed",
        },
        {
            "task": "teach_concept",
            "skill": "Git",
            "input": "Difference between fetch and pull.",
            "output": "Fetch downloads commits safely; pull fetches and merges immediately.",
            "source_id": "cc0_seed",
        },
    ]
    (raw_dir / "seed.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    base_cfg = yaml.safe_load(Path("configs/skillgpt.yaml").read_text(encoding="utf-8"))
    base_cfg["data"]["train_ratio"] = 0.6
    base_cfg["data"]["val_ratio"] = 0.2
    base_cfg["data"]["test_ratio"] = 0.2
    base_cfg["tokenizer"]["vocab_size"] = 512
    base_cfg["tokenizer"]["min_frequency"] = 1
    base_cfg["model"].update(
        {
            "vocab_size": 512,
            "context_length": 16,
            "d_model": 32,
            "n_layers": 2,
            "n_heads": 4,
            "d_ff": 64,
            "dropout": 0.0,
        }
    )
    base_cfg["training"].update(
        {
            "device": "cpu",
            "batch_size": 2,
            "grad_accum_steps": 1,
            "warmup_steps": 1,
            "max_steps": 2,
            "eval_interval": 2,
            "eval_batches": 2,
            "save_interval": 2,
            "log_interval": 1,
        }
    )
    base_cfg["evaluation"]["eval_batches"] = 2
    base_cfg["evaluation"]["gen_max_new_tokens"] = 8

    cfg_path = tmp_path / "skillgpt.yaml"
    cfg_path.write_text(yaml.safe_dump(base_cfg), encoding="utf-8")
    cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)

    prepare_dataset(cfg)
    train_tokenizer(cfg)
    shard_splits(cfg)
    train_skillgpt(cfg)

    report = evaluate_skillgpt(cfg)
    assert report.train_test_overlaps == 0
    assert report.val_loss > 0.0 and report.test_loss > 0.0
    assert report.val_perplexity > 1.0 and report.test_perplexity > 1.0
    assert report.tokens_per_sec > 0.0
    assert [s.task for s in report.samples] == list(cfg.tasks.allowed)
    assert (cfg.training.checkpoint_dir / "eval_report.json").exists()

    # Injecting a train row into test.jsonl must trigger leakage failure
    train_line = (cfg.data.processed_dir / "train.jsonl").read_text(encoding="utf-8").splitlines()[0]
    (cfg.data.processed_dir / "test.jsonl").write_text(train_line + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="leakage detected"):
        audit_train_test_jsonl(cfg.data.processed_dir)
