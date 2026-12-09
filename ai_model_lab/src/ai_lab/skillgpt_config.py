"""YAML configuration loader, validation, and 4-task prompt formatting for SkillGPT."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from .config import AI_LAB_ROOT, resolve_confined_path

DEFAULT_CONFIG_REL = "configs/skillgpt.yaml"
REQUIRED_TASK_NAMES = ("assess_level", "create_roadmap", "teach_concept", "give_feedback")
REQUIRED_TOKEN_KEYS = ("pad", "bos", "eos", "task", "skill", "input", "output", "end")


@dataclass(frozen=True)
class ProjectConfig:
    name: str
    version: str
    seed: int


@dataclass(frozen=True)
class TaskConfig:
    allowed: tuple[str, ...]
    tokens: dict[str, str]

    @property
    def special_tokens(self) -> list[str]:
        return [self.tokens[k] for k in REQUIRED_TOKEN_KEYS]


@dataclass(frozen=True)
class DataConfig:
    raw_dir: Path
    processed_dir: Path
    sources_dir: Path
    sources_doc: Path
    train_ratio: float
    val_ratio: float
    test_ratio: float
    min_chars: int
    max_chars: int
    corpus_chunk_chars: int
    pii_action: str
    overlap_ngram_size: int


@dataclass(frozen=True)
class TokenizerConfig:
    vocab_size: int
    min_frequency: int
    shard_size_tokens: int
    artifact_dir: Path


@dataclass(frozen=True)
class ModelConfig:
    vocab_size: int
    context_length: int
    d_model: int
    n_layers: int
    n_heads: int
    d_ff: int
    dropout: float
    bias: bool
    tie_weights: bool


@dataclass(frozen=True)
class TrainingConfig:
    device: str
    precision: str
    use_grad_scaler: bool
    batch_size: int
    grad_accum_steps: int
    learning_rate: float
    min_learning_rate: float
    weight_decay: float
    warmup_steps: int
    max_steps: int
    eval_interval: int
    eval_batches: int
    save_interval: int
    log_interval: int
    grad_clip: float
    adam_beta1: float
    adam_beta2: float
    adam_eps: float
    keep_checkpoints: int
    checkpoint_dir: Path
    resume_from_latest: bool


@dataclass(frozen=True)
class EvaluationConfig:
    eval_batches: int
    gen_max_new_tokens: int
    gen_temperature: float
    gen_top_k: int
    sample_skill: str
    sample_prompts: dict[str, str]


@dataclass(frozen=True)
class SkillGPTConfig:
    project: ProjectConfig
    tasks: TaskConfig
    data: DataConfig
    tokenizer: TokenizerConfig
    model: ModelConfig
    training: TrainingConfig
    evaluation: EvaluationConfig


def _require_section(raw: dict[str, Any], key: str) -> dict[str, Any]:
    section = raw.get(key)
    if not isinstance(section, dict):
        raise ValueError(f"Config section '{key}' must be a mapping.")
    return section


def estimate_param_count(cfg: ModelConfig) -> int:
    """Estimate exact trainable parameter count for a decoder-only GPT block layout."""
    tok_emb = cfg.vocab_size * cfg.d_model
    pos_emb = cfg.context_length * cfg.d_model
    attn = 4 * cfg.d_model * cfg.d_model + (4 * cfg.d_model if cfg.bias else 0)
    mlp = 2 * cfg.d_model * cfg.d_ff + ((cfg.d_ff + cfg.d_model) if cfg.bias else 0)
    norms_per_block = 4 * cfg.d_model  # 2 LayerNorms (weight + bias)
    blocks = cfg.n_layers * (attn + mlp + norms_per_block)
    final_norm = 2 * cfg.d_model
    lm_head = 0 if cfg.tie_weights else cfg.vocab_size * cfg.d_model
    return tok_emb + pos_emb + blocks + final_norm + lm_head


def _validate_config(cfg: SkillGPTConfig) -> None:
    if cfg.project.seed < 0:
        raise ValueError("project.seed must be non-negative.")

    missing_tasks = [t for t in REQUIRED_TASK_NAMES if t not in cfg.tasks.allowed]
    if missing_tasks:
        raise ValueError(f"tasks.allowed missing required tasks: {missing_tasks}")

    missing_tokens = [k for k in REQUIRED_TOKEN_KEYS if not cfg.tasks.tokens.get(k)]
    if missing_tokens:
        raise ValueError(f"tasks.tokens missing required keys: {missing_tokens}")
    if len(set(cfg.tasks.special_tokens)) != len(REQUIRED_TOKEN_KEYS):
        raise ValueError("tasks.tokens values must all be unique.")

    ratio_sum = cfg.data.train_ratio + cfg.data.val_ratio + cfg.data.test_ratio
    if abs(ratio_sum - 1.0) > 1e-6:
        raise ValueError(f"Data split ratios must sum to 1.0, got {ratio_sum:.6f}.")
    if min(cfg.data.train_ratio, cfg.data.val_ratio, cfg.data.test_ratio) <= 0.0:
        raise ValueError("All data split ratios must be > 0.")
    if cfg.data.min_chars <= 0 or cfg.data.max_chars <= cfg.data.min_chars:
        raise ValueError("data.max_chars must be greater than data.min_chars > 0.")
    if cfg.data.corpus_chunk_chars < cfg.data.min_chars or cfg.data.corpus_chunk_chars > cfg.data.max_chars:
        raise ValueError("data.corpus_chunk_chars must lie within [min_chars, max_chars].")
    if cfg.data.pii_action not in {"reject", "redact"}:
        raise ValueError("data.pii_action must be 'reject' or 'redact'.")
    if cfg.data.overlap_ngram_size < 1:
        raise ValueError("data.overlap_ngram_size must be >= 1.")

    if cfg.tokenizer.vocab_size != cfg.model.vocab_size:
        raise ValueError("tokenizer.vocab_size must match model.vocab_size.")
    if cfg.tokenizer.vocab_size < len(REQUIRED_TOKEN_KEYS) + 256:
        raise ValueError("tokenizer.vocab_size is too small for byte-level + special tokens.")
    if cfg.tokenizer.shard_size_tokens < 1:
        raise ValueError("tokenizer.shard_size_tokens must be >= 1.")

    if cfg.model.d_model <= 0 or cfg.model.n_layers <= 0 or cfg.model.n_heads <= 0:
        raise ValueError("Model dimensions (d_model, n_layers, n_heads) must be positive.")
    if cfg.model.d_model % cfg.model.n_heads != 0:
        raise ValueError("model.d_model must be divisible by model.n_heads.")
    if cfg.model.context_length <= 0 or cfg.model.d_ff <= 0:
        raise ValueError("model.context_length and model.d_ff must be positive.")
    if not (0.0 <= cfg.model.dropout < 1.0):
        raise ValueError("model.dropout must be in [0.0, 1.0).")

    if cfg.training.precision == "bf16":
        raise ValueError("bf16 is unsupported on Colab/Kaggle T4 GPUs; use 'fp16'.")
    if cfg.training.precision not in {"fp16", "fp32"}:
        raise ValueError("training.precision must be 'fp16' or 'fp32'.")
    if cfg.training.precision == "fp16" and not cfg.training.use_grad_scaler:
        raise ValueError("training.use_grad_scaler must be true when precision is 'fp16'.")
    if cfg.training.batch_size <= 0 or cfg.training.grad_accum_steps <= 0:
        raise ValueError("batch_size and grad_accum_steps must be positive.")
    if cfg.training.max_steps <= 0 or cfg.training.learning_rate <= 0.0:
        raise ValueError("max_steps and learning_rate must be positive.")
    if cfg.training.eval_batches <= 0 or cfg.training.keep_checkpoints < 1:
        raise ValueError("eval_batches must be > 0 and keep_checkpoints >= 1.")

    if cfg.evaluation.eval_batches <= 0 or cfg.evaluation.gen_max_new_tokens <= 0:
        raise ValueError("evaluation.eval_batches and gen_max_new_tokens must be > 0.")
    if cfg.evaluation.gen_temperature < 0.0 or cfg.evaluation.gen_top_k < 0:
        raise ValueError("evaluation.gen_temperature and gen_top_k must be >= 0.")
    missing_eval_prompts = [t for t in cfg.tasks.allowed if not cfg.evaluation.sample_prompts.get(t)]
    if missing_eval_prompts:
        raise ValueError(f"evaluation.sample_prompts missing tasks: {missing_eval_prompts}")


def load_skillgpt_config(
    config_path: str | Path = DEFAULT_CONFIG_REL,
    root_dir: Path = AI_LAB_ROOT,
) -> SkillGPTConfig:
    """Load and validate a SkillGPT YAML config confined under ``root_dir``."""
    resolved_cfg = resolve_confined_path(root_dir, str(config_path))
    if not resolved_cfg.exists():
        raise FileNotFoundError(f"SkillGPT config not found: {resolved_cfg}")

    with resolved_cfg.open("r", encoding="utf-8") as handle:
        raw = yaml.safe_load(handle)
    if not isinstance(raw, dict):
        raise ValueError("YAML root must be a mapping.")

    p_raw = _require_section(raw, "project")
    t_raw = _require_section(raw, "tasks")
    d_raw = _require_section(raw, "data")
    tok_raw = _require_section(raw, "tokenizer")
    m_raw = _require_section(raw, "model")
    tr_raw = _require_section(raw, "training")
    ev_raw = _require_section(raw, "evaluation")

    tokens_raw = t_raw.get("tokens")
    if not isinstance(tokens_raw, dict):
        raise ValueError("tasks.tokens must be a mapping.")
    sample_prompts_raw = ev_raw.get("sample_prompts")
    if not isinstance(sample_prompts_raw, dict):
        raise ValueError("evaluation.sample_prompts must be a mapping.")

    cfg = SkillGPTConfig(
        project=ProjectConfig(
            name=str(p_raw["name"]),
            version=str(p_raw["version"]),
            seed=int(p_raw["seed"]),
        ),
        tasks=TaskConfig(
            allowed=tuple(str(item) for item in t_raw["allowed"]),
            tokens={str(k): str(v) for k, v in tokens_raw.items()},
        ),
        data=DataConfig(
            raw_dir=resolve_confined_path(root_dir, str(d_raw["raw_dir"])),
            processed_dir=resolve_confined_path(root_dir, str(d_raw["processed_dir"])),
            sources_dir=resolve_confined_path(root_dir, str(d_raw["sources_dir"])),
            sources_doc=resolve_confined_path(root_dir, str(d_raw["sources_doc"])),
            train_ratio=float(d_raw["train_ratio"]),
            val_ratio=float(d_raw["val_ratio"]),
            test_ratio=float(d_raw["test_ratio"]),
            min_chars=int(d_raw["min_chars"]),
            max_chars=int(d_raw["max_chars"]),
            corpus_chunk_chars=int(d_raw["corpus_chunk_chars"]),
            pii_action=str(d_raw["pii_action"]),
            overlap_ngram_size=int(d_raw["overlap_ngram_size"]),
        ),
        tokenizer=TokenizerConfig(
            vocab_size=int(tok_raw["vocab_size"]),
            min_frequency=int(tok_raw["min_frequency"]),
            shard_size_tokens=int(tok_raw["shard_size_tokens"]),
            artifact_dir=resolve_confined_path(root_dir, str(tok_raw["artifact_dir"])),
        ),
        model=ModelConfig(
            vocab_size=int(m_raw["vocab_size"]),
            context_length=int(m_raw["context_length"]),
            d_model=int(m_raw["d_model"]),
            n_layers=int(m_raw["n_layers"]),
            n_heads=int(m_raw["n_heads"]),
            d_ff=int(m_raw["d_ff"]),
            dropout=float(m_raw["dropout"]),
            bias=bool(m_raw["bias"]),
            tie_weights=bool(m_raw["tie_weights"]),
        ),
        training=TrainingConfig(
            device=str(tr_raw["device"]),
            precision=str(tr_raw["precision"]),
            use_grad_scaler=bool(tr_raw["use_grad_scaler"]),
            batch_size=int(tr_raw["batch_size"]),
            grad_accum_steps=int(tr_raw["grad_accum_steps"]),
            learning_rate=float(tr_raw["learning_rate"]),
            min_learning_rate=float(tr_raw["min_learning_rate"]),
            weight_decay=float(tr_raw["weight_decay"]),
            warmup_steps=int(tr_raw["warmup_steps"]),
            max_steps=int(tr_raw["max_steps"]),
            eval_interval=int(tr_raw["eval_interval"]),
            eval_batches=int(tr_raw["eval_batches"]),
            save_interval=int(tr_raw["save_interval"]),
            log_interval=int(tr_raw["log_interval"]),
            grad_clip=float(tr_raw["grad_clip"]),
            adam_beta1=float(tr_raw["adam_beta1"]),
            adam_beta2=float(tr_raw["adam_beta2"]),
            adam_eps=float(tr_raw["adam_eps"]),
            keep_checkpoints=int(tr_raw["keep_checkpoints"]),
            checkpoint_dir=resolve_confined_path(root_dir, str(tr_raw["checkpoint_dir"])),
            resume_from_latest=bool(tr_raw["resume_from_latest"]),
        ),
        evaluation=EvaluationConfig(
            eval_batches=int(ev_raw["eval_batches"]),
            gen_max_new_tokens=int(ev_raw["gen_max_new_tokens"]),
            gen_temperature=float(ev_raw["gen_temperature"]),
            gen_top_k=int(ev_raw["gen_top_k"]),
            sample_skill=str(ev_raw["sample_skill"]),
            sample_prompts={str(k): str(v) for k, v in sample_prompts_raw.items()},
        ),
    )
    _validate_config(cfg)
    return cfg


def format_coaching_prompt(
    cfg: SkillGPTConfig,
    task: str,
    skill: str,
    user_input: str,
) -> str:
    """Format an inference prompt for one of the 4 SkillGPT coaching tasks."""
    if task not in cfg.tasks.allowed:
        raise ValueError(f"Unsupported task '{task}'. Allowed: {cfg.tasks.allowed}")
    skill_clean = skill.strip()
    input_clean = user_input.strip()
    if not skill_clean or not input_clean:
        raise ValueError("Both 'skill' and 'user_input' must be non-empty.")

    tok = cfg.tasks.tokens
    return (
        f"{tok['bos']}"
        f"{tok['task']} {task}\n"
        f"{tok['skill']} {skill_clean}\n"
        f"{tok['input']} {input_clean}\n"
        f"{tok['output']} "
    )


def format_coaching_example(
    cfg: SkillGPTConfig,
    task: str,
    skill: str,
    user_input: str,
    target_output: str,
) -> str:
    """Format a full supervised training example ending with end + eos tokens."""
    output_clean = target_output.strip()
    if not output_clean:
        raise ValueError("'target_output' must be non-empty.")
    tok = cfg.tasks.tokens
    prompt = format_coaching_prompt(cfg, task=task, skill=skill, user_input=user_input)
    return f"{prompt}{output_clean}{tok['end']}{tok['eos']}"
