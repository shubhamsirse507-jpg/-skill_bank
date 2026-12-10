"""Resumable fp16 + GradScaler training loop for SkillGPT on T4 GPUs."""

from __future__ import annotations

import json
import logging
import math
import os
import queue
import shutil
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Iterable

import numpy as np
import torch
from safetensors.torch import load_model, save_model

from .config import resolve_confined_path
from .model import SkillGPT, seed_everything
from .skillgpt_config import SkillGPTConfig, TrainingConfig


@dataclass(frozen=True)
class TrainReport:
    start_step: int
    end_step: int
    last_train_loss: float
    best_val_loss: float
    tokens_seen: int
    elapsed_sec: float
    tokens_per_sec: float
    checkpoint_dir: str
    resumed: bool


class ShardBatcher:
    """Memory-mapped deterministic batch sampler over pre-tokenized ``.npy`` shards."""

    def __init__(self, shards_dir: Path, split: str, context_length: int, seed: int) -> None:
        manifest_path = resolve_confined_path(shards_dir, "shards_manifest.json")
        if not manifest_path.exists():
            raise FileNotFoundError(f"Shards manifest not found: {manifest_path}")

        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        split_info = manifest.get("splits", {}).get(split)
        if not split_info or not split_info.get("shard_files"):
            raise ValueError(f"Split '{split}' has no shard files in {manifest_path}")

        self.context_length = context_length
        self.seed = seed
        raw_arrays: list[np.ndarray] = []
        for fname in split_info["shard_files"]:
            shard_path = resolve_confined_path(shards_dir, str(fname))
            arr = np.load(shard_path, mmap_mode="r", allow_pickle=False)
            raw_arrays.append(arr)

        eligible = [arr for arr in raw_arrays if arr.size >= context_length + 1]
        if eligible:
            self.arrays = eligible
        else:
            combined = np.concatenate(raw_arrays)
            if combined.size < context_length + 1:
                raise ValueError(
                    f"Split '{split}' has {combined.size} tokens, need at least {context_length + 1}."
                )
            self.arrays = [combined]

        weights = np.array([arr.size - context_length for arr in self.arrays], dtype=np.float64)
        self.probs = weights / weights.sum()

    def sample_batch(
        self,
        batch_size: int,
        step_key: int,
        device: torch.device,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        rng = np.random.default_rng(self.seed + step_key)
        shard_indices = rng.choice(len(self.arrays), size=batch_size, p=self.probs)

        x_rows = np.empty((batch_size, self.context_length), dtype=np.int64)
        y_rows = np.empty((batch_size, self.context_length), dtype=np.int64)
        for row_idx, shard_idx in enumerate(shard_indices):
            arr = self.arrays[int(shard_idx)]
            max_start = int(arr.size - self.context_length - 1)
            start = int(rng.integers(0, max_start + 1))
            window = arr[start : start + self.context_length + 1].astype(np.int64, copy=False)
            x_rows[row_idx] = window[:-1]
            y_rows[row_idx] = window[1:]

        x = torch.from_numpy(x_rows)
        y = torch.from_numpy(y_rows)
        if device.type == "cuda":
            x = x.pin_memory().to(device, non_blocking=True)
            y = y.pin_memory().to(device, non_blocking=True)
        else:
            x = x.to(device)
            y = y.to(device)
        return x, y


_PREFETCH_DONE = object()


class _PrefetchBatchIterator:
    """Overlap CPU batch sampling/pinning with GPU forward-backward execution."""

    def __init__(
        self,
        batcher: ShardBatcher,
        batch_size: int,
        step_keys: Iterable[int],
        device: torch.device,
        prefetch_count: int = 2,
    ) -> None:
        self._batcher = batcher
        self._batch_size = batch_size
        self._step_keys = step_keys
        self._device = device
        self._queue: queue.Queue[Any] = queue.Queue(maxsize=max(1, prefetch_count))
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    def __enter__(self) -> "_PrefetchBatchIterator":
        self._thread = threading.Thread(target=self._worker, name="skillgpt-cpu-prefetch", daemon=True)
        self._thread.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def _put_with_stop(self, item: Any) -> bool:
        while not self._stop_event.is_set():
            try:
                self._queue.put(item, timeout=0.05)
                return True
            except queue.Full:
                continue
        return False

    def _worker(self) -> None:
        try:
            for step_key in self._step_keys:
                if self._stop_event.is_set():
                    break
                batch = self._batcher.sample_batch(
                    self._batch_size,
                    step_key=step_key,
                    device=self._device,
                )
                if not self._put_with_stop(("ok", batch)):
                    break
        except BaseException as exc:  # noqa: BLE001
            self._put_with_stop(("err", exc))
        finally:
            self._put_with_stop(("done", _PREFETCH_DONE))

    def __iter__(self) -> "_PrefetchBatchIterator":
        return self

    def __next__(self) -> tuple[torch.Tensor, torch.Tensor]:
        while True:
            if self._stop_event.is_set():
                raise StopIteration
            try:
                kind, payload = self._queue.get(timeout=0.05)
            except queue.Empty:
                if self._thread is not None and not self._thread.is_alive():
                    raise StopIteration
                continue
            if kind == "ok":
                return payload
            if kind == "err":
                raise payload
            raise StopIteration

    def close(self) -> None:
        self._stop_event.set()
        while True:
            try:
                self._queue.get_nowait()
            except queue.Empty:
                break
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2.0)


def get_lr(step: int, tr: TrainingConfig) -> float:
    """Linear warmup followed by cosine decay down to ``min_learning_rate``."""
    if step <= tr.warmup_steps and tr.warmup_steps > 0:
        return tr.learning_rate * step / tr.warmup_steps
    if step >= tr.max_steps:
        return tr.min_learning_rate
    span = max(1, tr.max_steps - tr.warmup_steps)
    progress = (step - tr.warmup_steps) / span
    coeff = 0.5 * (1.0 + math.cos(math.pi * progress))
    return tr.min_learning_rate + coeff * (tr.learning_rate - tr.min_learning_rate)


def build_optimizer(model: SkillGPT, tr: TrainingConfig, use_fused: bool) -> torch.optim.AdamW:
    """Create AdamW with weight decay applied only to 2D+ parameters."""
    decay_params = [p for p in model.parameters() if p.requires_grad and p.dim() >= 2]
    no_decay_params = [p for p in model.parameters() if p.requires_grad and p.dim() < 2]
    groups = [
        {"params": decay_params, "weight_decay": tr.weight_decay},
        {"params": no_decay_params, "weight_decay": 0.0},
    ]
    kwargs: dict[str, Any] = {
        "lr": tr.learning_rate,
        "betas": (tr.adam_beta1, tr.adam_beta2),
        "eps": tr.adam_eps,
    }
    if use_fused:
        kwargs["fused"] = True
    return torch.optim.AdamW(groups, **kwargs)


def _resolve_device(requested: str) -> torch.device:
    if requested == "cuda" and torch.cuda.is_available():
        return torch.device("cuda")
    if requested.startswith("cuda:") and torch.cuda.is_available():
        return torch.device(requested)
    return torch.device("cpu")


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    os.replace(tmp_path, path)


def _save_checkpoint(
    ckpt_root: Path,
    model: SkillGPT,
    optimizer: torch.optim.AdamW,
    scaler: torch.amp.GradScaler,
    step: int,
    best_step: int,
    best_val_loss: float,
    tokens_seen: int,
    keep_checkpoints: int,
    is_best: bool,
) -> None:
    ckpt_root.mkdir(parents=True, exist_ok=True)
    step_dir = ckpt_root / f"step_{step:07d}"
    tmp_dir = ckpt_root / f".tmp_step_{step:07d}"
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir)
    tmp_dir.mkdir(parents=True, exist_ok=True)

    save_model(model, str(tmp_dir / "model.safetensors"))
    torch.save(
        {
            "optimizer": optimizer.state_dict(),
            "scaler": scaler.state_dict(),
            "torch_rng": torch.get_rng_state(),
        },
        tmp_dir / "trainer_state.pt",
    )
    _atomic_write_json(
        tmp_dir / "state.json",
        {
            "step": step,
            "best_step": best_step,
            "best_val_loss": best_val_loss,
            "tokens_seen": tokens_seen,
        },
    )
    _atomic_write_json(tmp_dir / "model_config.json", asdict(model.cfg))

    if step_dir.exists():
        shutil.rmtree(step_dir)
    os.replace(tmp_dir, step_dir)

    if is_best:
        best_dir = ckpt_root / "best"
        tmp_best = ckpt_root / ".tmp_best"
        if tmp_best.exists():
            shutil.rmtree(tmp_best)
        shutil.copytree(step_dir, tmp_best)
        if best_dir.exists():
            shutil.rmtree(best_dir)
        os.replace(tmp_best, best_dir)

    _atomic_write_json(
        ckpt_root / "latest.json",
        {
            "latest_step": step,
            "best_step": best_step,
            "best_val_loss": best_val_loss,
        },
    )

    step_dirs = sorted(
        p for p in ckpt_root.iterdir() if p.is_dir() and p.name.startswith("step_")
    )
    excess = len(step_dirs) - keep_checkpoints
    for old_dir in step_dirs[: max(0, excess)]:
        shutil.rmtree(old_dir)


def _try_resume(
    ckpt_root: Path,
    model: SkillGPT,
    optimizer: torch.optim.AdamW,
    scaler: torch.amp.GradScaler,
    device: torch.device,
) -> tuple[int, int, float, int, bool]:
    latest_path = ckpt_root / "latest.json"
    if not latest_path.exists():
        return 0, 0, float("inf"), 0, False

    latest = json.loads(latest_path.read_text(encoding="utf-8"))
    step = int(latest["latest_step"])
    step_dir = ckpt_root / f"step_{step:07d}"
    weights_path = step_dir / "model.safetensors"
    trainer_path = step_dir / "trainer_state.pt"
    state_path = step_dir / "state.json"

    if not (weights_path.exists() and trainer_path.exists() and state_path.exists()):
        raise FileNotFoundError(f"Incomplete checkpoint in {step_dir}")

    load_model(model, str(weights_path), device=str(device))
    trainer_state = torch.load(trainer_path, map_location=device, weights_only=True)
    optimizer.load_state_dict(trainer_state["optimizer"])
    scaler.load_state_dict(trainer_state["scaler"])
    if "torch_rng" in trainer_state:
        rng_tensor = trainer_state["torch_rng"]
        if isinstance(rng_tensor, torch.Tensor):
            torch.set_rng_state(rng_tensor.cpu())

    state = json.loads(state_path.read_text(encoding="utf-8"))
    return (
        int(state["step"]),
        int(state["best_step"]),
        float(state["best_val_loss"]),
        int(state["tokens_seen"]),
        True,
    )


@torch.no_grad()
def evaluate_split(
    model: SkillGPT,
    batcher: ShardBatcher,
    batch_size: int,
    eval_batches: int,
    device: torch.device,
    use_amp: bool,
    step_seed: int,
) -> float:
    """Compute average cross-entropy loss on validation shards."""
    was_training = model.training
    model.eval()
    losses: list[float] = []
    try:
        for i in range(eval_batches):
            x, y = batcher.sample_batch(batch_size, step_key=step_seed + i, device=device)
            with torch.amp.autocast(device_type=device.type, dtype=torch.float16, enabled=use_amp):
                _, loss = model(x, targets=y)
            if loss is not None:
                losses.append(float(loss.item()))
    finally:
        if was_training:
            model.train()
    return sum(losses) / max(1, len(losses))


def train_skillgpt(
    cfg: SkillGPTConfig,
    checkpoint_dir: Path | None = None,
    max_steps_override: int | None = None,
    resume: bool | None = None,
) -> TrainReport:
    """Run resumable fp16 + GradScaler training for SkillGPT."""
    seed_everything(cfg.project.seed)
    tr = cfg.training
    max_steps = max_steps_override if max_steps_override is not None else tr.max_steps
    if max_steps <= 0:
        raise ValueError("max_steps must be > 0.")

    ckpt_root = checkpoint_dir if checkpoint_dir is not None else tr.checkpoint_dir
    do_resume = tr.resume_from_latest if resume is None else resume

    device = _resolve_device(tr.device)
    use_amp = device.type == "cuda" and tr.precision == "fp16"
    use_scaler = use_amp and tr.use_grad_scaler

    shards_dir = resolve_confined_path(cfg.data.processed_dir, "shards")
    train_batcher = ShardBatcher(shards_dir, "train", cfg.model.context_length, cfg.project.seed)
    val_batcher = ShardBatcher(shards_dir, "val", cfg.model.context_length, cfg.project.seed + 1_000_000)

    model = SkillGPT(cfg.model).to(device)
    optimizer = build_optimizer(model, tr, use_fused=(device.type == "cuda"))
    scaler = torch.amp.GradScaler(device.type, enabled=use_scaler)

    last_step, best_step, best_val_loss, tokens_seen, resumed = (0, 0, float("inf"), 0, False)
    if do_resume:
        last_step, best_step, best_val_loss, tokens_seen, resumed = _try_resume(
            ckpt_root, model, optimizer, scaler, device
        )

    start_step = last_step + 1
    if start_step > max_steps:
        return TrainReport(
            start_step=last_step,
            end_step=last_step,
            last_train_loss=0.0,
            best_val_loss=best_val_loss,
            tokens_seen=tokens_seen,
            elapsed_sec=0.0,
            tokens_per_sec=0.0,
            checkpoint_dir=str(ckpt_root),
            resumed=resumed,
        )

    ckpt_root.mkdir(parents=True, exist_ok=True)
    metrics_path = ckpt_root / "metrics.jsonl"
    run_start = time.perf_counter()
    tokens_this_run = 0
    last_train_loss = 0.0
    tokens_per_step = tr.batch_size * cfg.model.context_length * tr.grad_accum_steps

    model.train()
    step_key_stream = (
        step * tr.grad_accum_steps + micro
        for step in range(start_step, max_steps + 1)
        for micro in range(tr.grad_accum_steps)
    )
    with _PrefetchBatchIterator(
        train_batcher,
        batch_size=tr.batch_size,
        step_keys=step_key_stream,
        device=device,
        prefetch_count=2,
    ) as batch_stream:
        for step in range(start_step, max_steps + 1):
            step_t0 = time.perf_counter()
            lr = get_lr(step, tr)
            for group in optimizer.param_groups:
                group["lr"] = lr

            optimizer.zero_grad(set_to_none=True)
            accum_loss = 0.0
            for _micro in range(tr.grad_accum_steps):
                x, y = next(batch_stream)
                with torch.amp.autocast(device_type=device.type, dtype=torch.float16, enabled=use_amp):
                    _, loss = model(x, targets=y)
                    assert loss is not None
                    scaled_loss = loss / tr.grad_accum_steps
                scaler.scale(scaled_loss).backward()
                accum_loss += float(loss.item()) / tr.grad_accum_steps

            scaler.unscale_(optimizer)
            grad_norm = float(torch.nn.utils.clip_grad_norm_(model.parameters(), tr.grad_clip).item())
            scaler.step(optimizer)
            scaler.update()

            last_train_loss = accum_loss
            tokens_seen += tokens_this_step(tokens_per_step)
            tokens_this_run += tokens_per_step
            step_dt = max(1e-6, time.perf_counter() - step_t0)
            step_tok_per_sec = tokens_per_step / step_dt

            val_loss: float | None = None
            is_best = False
            if step % tr.eval_interval == 0 or step == max_steps:
                val_loss = evaluate_split(
                    model,
                    val_batcher,
                    batch_size=tr.batch_size,
                    eval_batches=tr.eval_batches,
                    device=device,
                    use_amp=use_amp,
                    step_seed=step * 1000,
                )
                if val_loss < best_val_loss:
                    best_val_loss = val_loss
                    best_step = step
                    is_best = True

            if step % tr.log_interval == 0 or val_loss is not None or step == start_step or step == max_steps:
                logging.info(
                    "step=%d/%d | train_loss=%.4f | val_loss=%s | lr=%.2e | grad_norm=%.2f | tokens/sec=%.1f",
                    step,
                    max_steps,
                    last_train_loss,
                    f"{val_loss:.4f}" if val_loss is not None else "n/a",
                    lr,
                    grad_norm,
                    step_tok_per_sec,
                )
                with metrics_path.open("a", encoding="utf-8") as m_file:
                    m_file.write(
                        json.dumps(
                            {
                                "step": step,
                                "train_loss": round(last_train_loss, 6),
                                "val_loss": round(val_loss, 6) if val_loss is not None else None,
                                "lr": lr,
                                "grad_norm": round(grad_norm, 4),
                                "tokens_per_sec": round(step_tok_per_sec, 2),
                                "tokens_seen": tokens_seen,
                            }
                        )
                        + "\n"
                    )

            if step % tr.save_interval == 0 or step == max_steps or is_best:
                _save_checkpoint(
                    ckpt_root=ckpt_root,
                    model=model,
                    optimizer=optimizer,
                    scaler=scaler,
                    step=step,
                    best_step=best_step,
                    best_val_loss=best_val_loss,
                    tokens_seen=tokens_seen,
                    keep_checkpoints=tr.keep_checkpoints,
                    is_best=is_best,
                )

    total_elapsed = max(1e-6, time.perf_counter() - run_start)
    return TrainReport(
        start_step=start_step,
        end_step=max_steps,
        last_train_loss=round(last_train_loss, 6),
        best_val_loss=round(best_val_loss, 6),
        tokens_seen=tokens_seen,
        elapsed_sec=round(total_elapsed, 4),
        tokens_per_sec=round(tokens_this_run / total_elapsed, 2),
        checkpoint_dir=str(ckpt_root),
        resumed=resumed,
    )


def tokens_this_step(tokens_per_step: int) -> int:
    return tokens_per_step
