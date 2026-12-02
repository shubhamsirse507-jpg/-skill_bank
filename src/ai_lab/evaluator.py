"""Evaluation, perplexity reporting, leakage auditing, and 4-task sample checks."""

from __future__ import annotations

import hashlib
import json
import math
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import torch
from safetensors.torch import load_model

from .config import resolve_confined_path
from .data_prep import normalize_text
from .model import SkillGPT, seed_everything
from .security import UNSAFE_WEIGHT_EXTENSIONS
from .skillgpt_config import SkillGPTConfig, format_coaching_prompt
from .tokenizer_shards import load_tokenizer
from .trainer import ShardBatcher, evaluate_split


@dataclass(frozen=True)
class TaskSample:
    task: str
    prompt: str
    generated: str


@dataclass(frozen=True)
class EvalReport:
    weights_path: str
    val_loss: float
    val_perplexity: float
    test_loss: float
    test_perplexity: float
    train_test_overlaps: int
    tokens_evaluated: int
    elapsed_sec: float
    tokens_per_sec: float
    samples: list[TaskSample]


def _safe_perplexity(loss: float) -> float:
    return round(math.exp(loss), 4) if loss < 50.0 else float("inf")


def _read_jsonl_texts(path: Path) -> list[str]:
    if not path.exists():
        raise FileNotFoundError(f"Processed split not found for leakage audit: {path}")
    texts: list[str] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            obj = json.loads(stripped)
            text = obj.get("text", "")
            if isinstance(text, str) and text:
                texts.append(text)
    return texts


def audit_train_test_jsonl(processed_dir: Path) -> int:
    """Verify zero normalized text overlap between ``train.jsonl`` and ``test.jsonl``."""
    train_texts = _read_jsonl_texts(resolve_confined_path(processed_dir, "train.jsonl"))
    test_texts = _read_jsonl_texts(resolve_confined_path(processed_dir, "test.jsonl"))

    train_hashes = {
        hashlib.sha256(normalize_text(t).encode("utf-8")).hexdigest() for t in train_texts
    }
    overlaps = 0
    for text in test_texts:
        h = hashlib.sha256(normalize_text(text).encode("utf-8")).hexdigest()
        if h in train_hashes:
            overlaps += 1
    if overlaps > 0:
        raise ValueError(f"Train/test leakage detected: {overlaps} overlapping examples.")
    return overlaps


def _resolve_weights_path(ckpt_root: Path, weights_override: Path | None) -> Path:
    target = weights_override if weights_override is not None else (ckpt_root / "best" / "model.safetensors")
    suffix = target.suffix.lower()
    if suffix in UNSAFE_WEIGHT_EXTENSIONS or suffix != ".safetensors":
        raise ValueError(f"Checkpoint weights must be a .safetensors file, got: {target}")
    if not target.exists():
        raise FileNotFoundError(f"Model weights not found: {target}")
    return target


def _generate_task_samples(
    cfg: SkillGPTConfig,
    model: SkillGPT,
    device: torch.device,
) -> list[TaskSample]:
    tokenizer = load_tokenizer(cfg)
    end_id = tokenizer.token_to_id(cfg.tasks.tokens["end"])
    eos_id = tokenizer.token_to_id(cfg.tasks.tokens["eos"])
    stop_id = end_id if end_id is not None else eos_id

    samples: list[TaskSample] = []
    ev = cfg.evaluation
    for task in cfg.tasks.allowed:
        prompt = format_coaching_prompt(
            cfg,
            task=task,
            skill=ev.sample_skill,
            user_input=ev.sample_prompts[task],
        )
        prompt_ids = tokenizer.encode(prompt).ids
        max_prompt_len = max(1, cfg.model.context_length - 1)
        prompt_ids = prompt_ids[-max_prompt_len:]

        idx = torch.tensor([prompt_ids], dtype=torch.long, device=device)
        out_ids = model.generate(
            idx,
            max_new_tokens=ev.gen_max_new_tokens,
            temperature=ev.gen_temperature,
            top_k=ev.gen_top_k,
            eos_token_id=stop_id,
        )[0].tolist()

        new_ids = out_ids[len(prompt_ids) :]
        if stop_id is not None and stop_id in new_ids:
            new_ids = new_ids[: new_ids.index(stop_id)]
        decoded = tokenizer.decode(new_ids).strip()
        samples.append(TaskSample(task=task, prompt=prompt, generated=decoded))
    return samples


def evaluate_skillgpt(
    cfg: SkillGPTConfig,
    checkpoint_dir: Path | None = None,
    weights_path: Path | None = None,
    skip_leakage_audit: bool = False,
) -> EvalReport:
    """Audit train/test overlap, evaluate val/test perplexity, and sample all 4 tasks."""
    seed_everything(cfg.project.seed)
    start = time.perf_counter()

    overlaps = 0 if skip_leakage_audit else audit_train_test_jsonl(cfg.data.processed_dir)

    ckpt_root = checkpoint_dir if checkpoint_dir is not None else cfg.training.checkpoint_dir
    resolved_weights = _resolve_weights_path(ckpt_root, weights_path)

    device = torch.device(
        "cuda" if cfg.training.device.startswith("cuda") and torch.cuda.is_available() else "cpu"
    )
    use_amp = device.type == "cuda" and cfg.training.precision == "fp16"

    model = SkillGPT(cfg.model).to(device)
    load_model(model, str(resolved_weights), device=str(device))
    model.eval()

    shards_dir = resolve_confined_path(cfg.data.processed_dir, "shards")
    val_batcher = ShardBatcher(shards_dir, "val", cfg.model.context_length, cfg.project.seed + 1_000_000)
    test_batcher = ShardBatcher(shards_dir, "test", cfg.model.context_length, cfg.project.seed + 2_000_000)

    ev = cfg.evaluation
    val_loss = evaluate_split(
        model,
        val_batcher,
        batch_size=cfg.training.batch_size,
        eval_batches=ev.eval_batches,
        device=device,
        use_amp=use_amp,
        step_seed=10_000,
    )
    test_loss = evaluate_split(
        model,
        test_batcher,
        batch_size=cfg.training.batch_size,
        eval_batches=ev.eval_batches,
        device=device,
        use_amp=use_amp,
        step_seed=20_000,
    )

    tokens_evaluated = 2 * ev.eval_batches * cfg.training.batch_size * cfg.model.context_length
    samples = _generate_task_samples(cfg, model, device)
    elapsed = max(1e-6, time.perf_counter() - start)

    report = EvalReport(
        weights_path=str(resolved_weights),
        val_loss=round(val_loss, 6),
        val_perplexity=_safe_perplexity(val_loss),
        test_loss=round(test_loss, 6),
        test_perplexity=_safe_perplexity(test_loss),
        train_test_overlaps=overlaps,
        tokens_evaluated=tokens_evaluated,
        elapsed_sec=round(elapsed, 4),
        tokens_per_sec=round(tokens_evaluated / elapsed, 2),
        samples=samples,
    )

    ckpt_root.mkdir(parents=True, exist_ok=True)
    report_path = ckpt_root / "eval_report.json"
    payload: dict[str, Any] = asdict(report)
    report_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return report
