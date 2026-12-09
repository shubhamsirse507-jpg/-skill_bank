"""Custom Byte-Level BPE tokenizer training and deterministic numpy sharding."""

from __future__ import annotations

import json
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Iterator

from .config import resolve_confined_path
from .security import validate_checkpoint_path
from .skillgpt_config import SkillGPTConfig


@dataclass(frozen=True)
class TokenizerReport:
    vocab_size: int
    examples_used: int
    elapsed_sec: float
    examples_per_sec: float
    approx_tokens_per_sec: float
    tokenizer_path: str


@dataclass(frozen=True)
class SplitShardStats:
    split: str
    examples: int
    total_tokens: int
    shard_files: list[str]


@dataclass(frozen=True)
class ShardReport:
    dtype: str
    vocab_size: int
    total_tokens: int
    elapsed_sec: float
    tokens_per_sec: float
    shards_dir: str
    splits: dict[str, SplitShardStats]


def _require_tokenizers() -> Any:
    try:
        import tokenizers
    except ImportError as exc:
        raise RuntimeError(
            "The 'tokenizers' package is required. Install requirements-train.txt on your training environment."
        ) from exc
    return tokenizers


def _require_numpy() -> Any:
    try:
        import numpy as np
    except ImportError as exc:
        raise RuntimeError(
            "The 'numpy' package is required. Install requirements-train.txt on your training environment."
        ) from exc
    return np


def _iter_jsonl_texts(jsonl_path: Path) -> Iterator[str]:
    if not jsonl_path.exists():
        raise FileNotFoundError(f"Processed split file not found: {jsonl_path}")
    with jsonl_path.open("r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            obj = json.loads(stripped)
            text = obj.get("text", "")
            if isinstance(text, str) and text:
                yield text


def train_tokenizer(cfg: SkillGPTConfig) -> TokenizerReport:
    """Train a Byte-Level BPE tokenizer strictly on ``train.jsonl``."""
    tk = _require_tokenizers()
    start = time.perf_counter()

    train_jsonl = resolve_confined_path(cfg.data.processed_dir, "train.jsonl")
    texts = list(_iter_jsonl_texts(train_jsonl))
    if not texts:
        raise ValueError(f"No training examples found in {train_jsonl}")

    tokenizer = tk.Tokenizer(tk.models.BPE())
    tokenizer.pre_tokenizer = tk.pre_tokenizers.ByteLevel(add_prefix_space=False)
    tokenizer.decoder = tk.decoders.ByteLevel()

    trainer = tk.trainers.BpeTrainer(
        vocab_size=cfg.tokenizer.vocab_size,
        min_frequency=cfg.tokenizer.min_frequency,
        special_tokens=cfg.tasks.special_tokens,
        initial_alphabet=tk.pre_tokenizers.ByteLevel.alphabet(),
    )
    tokenizer.train_from_iterator(texts, trainer=trainer)

    cfg.tokenizer.artifact_dir.mkdir(parents=True, exist_ok=True)
    tok_path = validate_checkpoint_path(cfg.tokenizer.artifact_dir, "tokenizer.json")
    meta_path = validate_checkpoint_path(cfg.tokenizer.artifact_dir, "tokenizer_meta.json")
    tokenizer.save(str(tok_path))

    special_token_ids = {
        key: tokenizer.token_to_id(token) for key, token in cfg.tasks.tokens.items()
    }
    meta_payload = {
        "seed": cfg.project.seed,
        "requested_vocab_size": cfg.tokenizer.vocab_size,
        "actual_vocab_size": tokenizer.get_vocab_size(),
        "special_token_ids": special_token_ids,
        "trained_on": "train.jsonl",
        "examples_used": len(texts),
    }
    meta_path.write_text(json.dumps(meta_payload, indent=2), encoding="utf-8")

    elapsed = max(1e-6, time.perf_counter() - start)
    approx_tokens = sum(len(t) for t in texts) / 4.0
    return TokenizerReport(
        vocab_size=tokenizer.get_vocab_size(),
        examples_used=len(texts),
        elapsed_sec=round(elapsed, 4),
        examples_per_sec=round(len(texts) / elapsed, 2),
        approx_tokens_per_sec=round(approx_tokens / elapsed, 2),
        tokenizer_path=str(tok_path),
    )


def load_tokenizer(cfg: SkillGPTConfig) -> Any:
    """Load the saved HuggingFace ``Tokenizer`` from ``tokenizer.artifact_dir``."""
    tk = _require_tokenizers()
    tok_path = validate_checkpoint_path(cfg.tokenizer.artifact_dir, "tokenizer.json")
    if not tok_path.exists():
        raise FileNotFoundError(f"Tokenizer artifact not found: {tok_path}")
    return tk.Tokenizer.from_file(str(tok_path))


def shard_splits(
    cfg: SkillGPTConfig,
    splits: tuple[str, ...] = ("train", "val", "test"),
) -> ShardReport:
    """Encode processed JSONL splits into deterministic ``numpy`` token shards."""
    np = _require_numpy()
    start = time.perf_counter()
    tokenizer = load_tokenizer(cfg)

    actual_vocab = tokenizer.get_vocab_size()
    if actual_vocab > cfg.model.vocab_size:
        raise ValueError(
            f"Tokenizer vocab_size ({actual_vocab}) exceeds model.vocab_size ({cfg.model.vocab_size})."
        )

    dtype_name = "uint16" if cfg.model.vocab_size <= 65535 else "uint32"
    np_dtype = np.dtype(dtype_name)

    shards_dir = resolve_confined_path(cfg.data.processed_dir, "shards")
    shards_dir.mkdir(parents=True, exist_ok=True)

    shard_cap = cfg.tokenizer.shard_size_tokens
    split_stats: dict[str, SplitShardStats] = {}
    grand_total_tokens = 0

    for split in splits:
        if split not in {"train", "val", "test"}:
            raise ValueError(f"Unsupported split '{split}'.")

        split_path = resolve_confined_path(cfg.data.processed_dir, f"{split}.jsonl")
        texts = list(_iter_jsonl_texts(split_path))
        if not texts:
            raise ValueError(f"Split '{split}' in {split_path} has 0 examples.")

        buffer: list[int] = []
        shard_files: list[str] = []
        split_tokens = 0
        shard_idx = 0

        def _flush(chunk: list[int], idx: int) -> str:
            filename = f"{split}_shard_{idx:04d}.npy"
            out_path = resolve_confined_path(shards_dir, filename)
            arr = np.asarray(chunk, dtype=np_dtype)
            np.save(out_path, arr, allow_pickle=False)
            return filename

        for enc in tokenizer.encode_batch(texts):
            buffer.extend(enc.ids)
            split_tokens += len(enc.ids)
            while len(buffer) >= shard_cap:
                shard_files.append(_flush(buffer[:shard_cap], shard_idx))
                buffer = buffer[shard_cap:]
                shard_idx += 1

        if buffer:
            shard_files.append(_flush(buffer, shard_idx))

        grand_total_tokens += split_tokens
        split_stats[split] = SplitShardStats(
            split=split,
            examples=len(texts),
            total_tokens=split_tokens,
            shard_files=shard_files,
        )

    elapsed = max(1e-6, time.perf_counter() - start)
    report = ShardReport(
        dtype=dtype_name,
        vocab_size=actual_vocab,
        total_tokens=grand_total_tokens,
        elapsed_sec=round(elapsed, 4),
        tokens_per_sec=round(grand_total_tokens / elapsed, 2),
        shards_dir=str(shards_dir),
        splits=split_stats,
    )

    manifest_path = resolve_confined_path(shards_dir, "shards_manifest.json")
    manifest_payload = {
        "seed": cfg.project.seed,
        "dtype": dtype_name,
        "vocab_size": actual_vocab,
        "context_length": cfg.model.context_length,
        "special_token_ids": {
            key: tokenizer.token_to_id(token) for key, token in cfg.tasks.tokens.items()
        },
        "total_tokens": grand_total_tokens,
        "splits": {name: asdict(stats) for name, stats in split_stats.items()},
    }
    manifest_path.write_text(json.dumps(manifest_payload, indent=2), encoding="utf-8")
    return report
