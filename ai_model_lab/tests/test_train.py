"""Tests for resumable SkillGPT training and checkpoint recovery."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from ai_lab.skillgpt_config import load_skillgpt_config


def test_train_cli_help() -> None:
    res = subprocess.run(
        [sys.executable, "scripts/train.py", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0
    assert "--config" in res.stdout
    assert "--checkpoint-dir" in res.stdout
    assert "--no-resume" in res.stdout


def test_train_and_resume_checkpoints(tmp_path: Path) -> None:
    pytest.importorskip("torch")
    np = pytest.importorskip("numpy")
    pytest.importorskip("safetensors")

    from ai_lab.trainer import train_skillgpt

    shards_dir = tmp_path / "data" / "processed" / "shards"
    shards_dir.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(7)
    train_tokens = rng.integers(0, 256, size=512, dtype=np.uint16)
    val_tokens = rng.integers(0, 256, size=256, dtype=np.uint16)
    np.save(shards_dir / "train_shard_0000.npy", train_tokens, allow_pickle=False)
    np.save(shards_dir / "val_shard_0000.npy", val_tokens, allow_pickle=False)

    manifest = {
        "seed": 42,
        "dtype": "uint16",
        "vocab_size": 300,
        "context_length": 16,
        "splits": {
            "train": {"split": "train", "examples": 4, "total_tokens": 512, "shard_files": ["train_shard_0000.npy"]},
            "val": {"split": "val", "examples": 2, "total_tokens": 256, "shard_files": ["val_shard_0000.npy"]},
        },
    }
    (shards_dir / "shards_manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    base_cfg = yaml.safe_load(Path("configs/skillgpt.yaml").read_text(encoding="utf-8"))
    base_cfg["tokenizer"]["vocab_size"] = 300
    base_cfg["model"].update(
        {
            "vocab_size": 300,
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
            "keep_checkpoints": 2,
        }
    )
    cfg_path = tmp_path / "skillgpt.yaml"
    cfg_path.write_text(yaml.safe_dump(base_cfg), encoding="utf-8")
    cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)

    rep1 = train_skillgpt(cfg)
    assert rep1.start_step == 1
    assert rep1.end_step == 2
    assert rep1.resumed is False
    assert rep1.tokens_per_sec > 0.0
    assert (cfg.training.checkpoint_dir / "best" / "model.safetensors").exists()
    assert (cfg.training.checkpoint_dir / "latest.json").exists()

    rep2 = train_skillgpt(cfg, max_steps_override=4)
    assert rep2.resumed is True
    assert rep2.start_step == 3
    assert rep2.end_step == 4
    assert rep2.tokens_seen == rep1.tokens_seen * 2


def test_rtx3050_4gb_config_matches_effective_batch_and_model() -> None:
    base_cfg = load_skillgpt_config("configs/skillgpt.yaml")
    rtx_cfg = load_skillgpt_config("configs/skillgpt_rtx3050_4gb.yaml")

    assert rtx_cfg.model == base_cfg.model
    assert rtx_cfg.training.device == "cuda"
    assert rtx_cfg.training.precision == "fp16"
    assert rtx_cfg.training.batch_size == 4
    assert rtx_cfg.training.grad_accum_steps == 16
    assert (
        rtx_cfg.training.batch_size * rtx_cfg.training.grad_accum_steps
        == base_cfg.training.batch_size * base_cfg.training.grad_accum_steps
    )


def test_prefetch_batch_iterator_matches_direct_sampling(tmp_path: Path) -> None:
    torch = pytest.importorskip("torch")
    np = pytest.importorskip("numpy")

    from ai_lab.trainer import ShardBatcher, _PrefetchBatchIterator

    shards_dir = tmp_path / "shards"
    shards_dir.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(11)
    tokens = rng.integers(0, 256, size=256, dtype=np.uint16)
    np.save(shards_dir / "train_shard_0000.npy", tokens, allow_pickle=False)
    manifest = {
        "seed": 42,
        "dtype": "uint16",
        "vocab_size": 300,
        "context_length": 16,
        "splits": {
            "train": {
                "split": "train",
                "examples": 4,
                "total_tokens": 256,
                "shard_files": ["train_shard_0000.npy"],
            },
        },
    }
    (shards_dir / "shards_manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    batcher = ShardBatcher(shards_dir, "train", context_length=16, seed=42)
    device = torch.device("cpu")
    keys = [10, 11, 12, 13]
    expected = [batcher.sample_batch(batch_size=3, step_key=k, device=device) for k in keys]

    with _PrefetchBatchIterator(batcher, batch_size=3, step_keys=keys, device=device, prefetch_count=2) as it:
        actual = list(it)
        worker_thread = it._thread

    assert worker_thread is not None
    assert not worker_thread.is_alive()
    assert len(actual) == len(expected)
    for (ax, ay), (ex, ey) in zip(actual, expected):
        assert torch.equal(ax, ex)
        assert torch.equal(ay, ey)
