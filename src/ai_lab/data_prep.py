"""Dataset preparation, PII filtering, source verification, and split leakage checks."""

from __future__ import annotations

import hashlib
import json
import random
import re
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .config import resolve_confined_path
from .skillgpt_config import SkillGPTConfig, format_coaching_example

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(r"(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}(?!\w)")
_SSN_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_SECRET_TOKEN_RE = re.compile(r"\b(?:sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,})\b")
_ENV_SECRET_RE = re.compile(
    r"(?im)^[ \t]*(?:SECRET_KEY|AI_LAB_API_KEY|SKILLGPT_API_KEY|GEMINI_API_KEY|GROQ_API_KEY|BREVO_API_KEY|EMAIL_HOST_PASSWORD|DATABASE_URL)\s*=\s*\S+"
)
_LOCAL_PATH_RE = re.compile(
    r"(?:[A-Za-z]:\\(?:Users|Django_framework|Documents and Settings)\\[^\s\"'<>]+|/(?:Users|home)/[A-Za-z0-9._-]+/[^\s\"'<>]+)"
)

_PII_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("email", _EMAIL_RE, "[EMAIL]"),
    ("phone", _PHONE_RE, "[PHONE]"),
    ("ssn", _SSN_RE, "[SSN]"),
    ("ipv4", _IPV4_RE, "[IP]"),
    ("api_token", _SECRET_TOKEN_RE, "[SECRET_TOKEN]"),
    ("env_secret", _ENV_SECRET_RE, "[ENV_SECRET]"),
    ("local_path", _LOCAL_PATH_RE, "[LOCAL_PATH]"),
)

_WHITESPACE_RE = re.compile(r"\s+")


@dataclass(frozen=True)
class RawRecord:
    task: str
    skill: str
    user_input: str
    target_output: str
    source_id: str


@dataclass(frozen=True)
class PrepReport:
    total_read: int
    valid_kept: int
    rejected_invalid: int
    rejected_pii: int
    redacted_pii: int
    deduped_dropped: int
    train_count: int
    val_count: int
    test_count: int
    overlap_count: int
    elapsed_sec: float
    records_per_sec: float
    approx_tokens_per_sec: float
    processed_dir: str


def parse_registered_sources(sources_doc: Path) -> set[str]:
    """Extract registered Source IDs from ``data/SOURCES.md`` markdown table."""
    if not sources_doc.exists():
        raise FileNotFoundError(f"Sources ledger not found: {sources_doc}")

    registered: set[str] = set()
    for line in sources_doc.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped.startswith("|") or not stripped.endswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if not cells:
            continue
        first = cells[0]
        if (
            not first
            or first.lower() == "source id"
            or set(first) <= {"-", ":"}
            or first.startswith("*(")
        ):
            continue
        registered.add(first)
    return registered


def find_pii_kinds(text: str) -> list[str]:
    """Return sorted PII categories detected in ``text``."""
    found = [kind for kind, pattern, _ in _PII_PATTERNS if pattern.search(text)]
    return sorted(found)


def redact_pii(text: str) -> str:
    """Replace recognized PII tokens with safe placeholders."""
    cleaned = text
    for _, pattern, replacement in _PII_PATTERNS:
        cleaned = pattern.sub(replacement, cleaned)
    return cleaned


def normalize_text(text: str) -> str:
    """Normalize casing and whitespace for deduplication and overlap auditing."""
    return _WHITESPACE_RE.sub(" ", text.strip().lower())


def _text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _word_ngrams(text: str, n: int) -> set[tuple[str, ...]]:
    words = normalize_text(text).split()
    if len(words) < n:
        return set()
    return {tuple(words[i : i + n]) for i in range(len(words) - n + 1)}


def _build_train_ngram_index(
    train_records: list[RawRecord],
    ngram_size: int,
) -> tuple[list[set[tuple[str, ...]]], dict[tuple[str, ...], list[int]]]:
    train_grams: list[set[tuple[str, ...]]] = []
    index: dict[tuple[str, ...], list[int]] = {}
    for idx, rec in enumerate(train_records):
        grams = _word_ngrams(rec.target_output, ngram_size)
        train_grams.append(grams)
        for gram in grams:
            index.setdefault(gram, []).append(idx)
    return train_grams, index


def _max_ngram_containment(
    eval_grams: set[tuple[str, ...]],
    train_grams: list[set[tuple[str, ...]]],
    index: dict[tuple[str, ...], list[int]],
) -> float:
    if not eval_grams:
        return 0.0
    hits: dict[int, int] = {}
    for gram in eval_grams:
        for tr_idx in index.get(gram, ()):
            hits[tr_idx] = hits.get(tr_idx, 0) + 1
    best = 0.0
    for tr_idx, shared in hits.items():
        denom = min(len(eval_grams), len(train_grams[tr_idx]))
        if denom > 0:
            ratio = shared / denom
            if ratio > best:
                best = ratio
    return best


def _filter_near_dup_eval(
    train_records: list[RawRecord],
    eval_records: list[RawRecord],
    ngram_size: int,
    near_dup_threshold: float = 0.85,
) -> tuple[list[RawRecord], int]:
    train_grams, index = _build_train_ngram_index(train_records, ngram_size)
    kept: list[RawRecord] = []
    dropped = 0
    for rec in eval_records:
        eval_grams = _word_ngrams(rec.target_output, ngram_size)
        if _max_ngram_containment(eval_grams, train_grams, index) >= near_dup_threshold:
            dropped += 1
        else:
            kept.append(rec)
    return kept, dropped


def find_split_overlaps(
    train_records: list[RawRecord],
    eval_records: list[RawRecord],
    ngram_size: int,
    near_dup_threshold: float = 0.85,
) -> list[str]:
    """Detect exact or near-duplicate leakage between train and val/test splits."""
    train_full_hashes = {
        _text_hash(f"{r.task}|{normalize_text(r.skill)}|{normalize_text(r.user_input)}|{normalize_text(r.target_output)}")
        for r in train_records
    }
    train_prompt_hashes = {
        _text_hash(f"{r.task}|{normalize_text(r.skill)}|{normalize_text(r.user_input)}")
        for r in train_records
    }
    train_grams, index = _build_train_ngram_index(train_records, ngram_size)

    overlaps: list[str] = []
    for idx, rec in enumerate(eval_records):
        full_h = _text_hash(
            f"{rec.task}|{normalize_text(rec.skill)}|{normalize_text(rec.user_input)}|{normalize_text(rec.target_output)}"
        )
        if full_h in train_full_hashes:
            overlaps.append(f"eval[{idx}]: exact example match")
            continue

        prompt_h = _text_hash(f"{rec.task}|{normalize_text(rec.skill)}|{normalize_text(rec.user_input)}")
        if prompt_h in train_prompt_hashes:
            overlaps.append(f"eval[{idx}]: prompt match")
            continue

        eval_grams = _word_ngrams(rec.target_output, ngram_size)
        ratio = _max_ngram_containment(eval_grams, train_grams, index)
        if ratio >= near_dup_threshold:
            overlaps.append(f"eval[{idx}]: near-duplicate output ({ratio:.2f})")
    return overlaps


def _resolve_input_files(cfg: SkillGPTConfig, input_files: list[str] | None) -> list[Path]:
    raw_dir = cfg.data.raw_dir
    if input_files:
        resolved = [resolve_confined_path(raw_dir, rel) for rel in input_files]
        missing = [str(p) for p in resolved if not p.exists()]
        if missing:
            raise FileNotFoundError(f"Input files not found under {raw_dir}: {missing}")
        return resolved

    found = sorted(raw_dir.rglob("*.jsonl"))
    if not found:
        raise FileNotFoundError(f"No .jsonl files found in {raw_dir}")
    return found


def _split_groups(
    groups: list[list[RawRecord]],
    cfg: SkillGPTConfig,
) -> tuple[list[RawRecord], list[RawRecord], list[RawRecord]]:
    rng = random.Random(cfg.project.seed)
    shuffled = list(groups)
    rng.shuffle(shuffled)

    n_groups = len(shuffled)
    if n_groups < 3:
        raise ValueError(
            f"Need at least 3 distinct prompt groups to build train/val/test splits, got {n_groups}."
        )

    n_val = max(1, int(round(n_groups * cfg.data.val_ratio)))
    n_test = max(1, int(round(n_groups * cfg.data.test_ratio)))
    if n_val + n_test >= n_groups:
        n_val = 1
        n_test = 1
    n_train = n_groups - n_val - n_test

    train_groups = shuffled[:n_train]
    val_groups = shuffled[n_train : n_train + n_val]
    test_groups = shuffled[n_train + n_val :]

    return (
        [item for grp in train_groups for item in grp],
        [item for grp in val_groups for item in grp],
        [item for grp in test_groups for item in grp],
    )


def _write_split_jsonl(path: Path, records: list[RawRecord], cfg: SkillGPTConfig) -> int:
    total_chars = 0
    with path.open("w", encoding="utf-8") as handle:
        for rec in records:
            text = format_coaching_example(
                cfg,
                task=rec.task,
                skill=rec.skill,
                user_input=rec.user_input,
                target_output=rec.target_output,
            )
            total_chars += len(text)
            payload = {
                "task": rec.task,
                "skill": rec.skill,
                "source_id": rec.source_id,
                "text": text,
            }
            handle.write(json.dumps(payload, ensure_ascii=False) + "\n")
    return total_chars


def prepare_dataset(
    cfg: SkillGPTConfig,
    input_files: list[str] | None = None,
) -> PrepReport:
    """Validate, clean, deduplicate, split, and audit raw JSONL coaching records."""
    start = time.perf_counter()
    registered_sources = parse_registered_sources(cfg.data.sources_doc)
    if not registered_sources:
        raise ValueError(
            f"No registered dataset sources found in {cfg.data.sources_doc}. "
            "Record every source and license before preparing data."
        )

    files = _resolve_input_files(cfg, input_files)
    total_read = 0
    rejected_invalid = 0
    rejected_pii = 0
    redacted_pii = 0
    deduped_dropped = 0
    seen_full_hashes: set[str] = set()
    seen_output_hashes: set[str] = set()
    grouped_by_prompt: dict[str, list[RawRecord]] = {}

    for jsonl_path in files:
        with jsonl_path.open("r", encoding="utf-8") as handle:
            for line_no, raw_line in enumerate(handle, start=1):
                stripped = raw_line.strip()
                if not stripped:
                    continue
                total_read += 1
                try:
                    obj: Any = json.loads(stripped)
                except json.JSONDecodeError:
                    rejected_invalid += 1
                    continue

                if not isinstance(obj, dict):
                    rejected_invalid += 1
                    continue

                task = str(obj.get("task", "")).strip()
                skill = str(obj.get("skill", "")).strip()
                user_input = str(obj.get("input", "")).strip()
                target_output = str(obj.get("output", "")).strip()
                source_id = str(obj.get("source_id", "")).strip()

                if (
                    task not in cfg.tasks.allowed
                    or not skill
                    or not user_input
                    or not target_output
                ):
                    rejected_invalid += 1
                    continue

                if source_id not in registered_sources:
                    raise ValueError(
                        f"{jsonl_path.name}:{line_no} references unregistered source_id '{source_id}'. "
                        f"Add it to {cfg.data.sources_doc} first."
                    )

                combined_len = len(skill) + len(user_input) + len(target_output)
                if combined_len < cfg.data.min_chars or combined_len > cfg.data.max_chars:
                    rejected_invalid += 1
                    continue

                pii_hits = find_pii_kinds(f"{skill}\n{user_input}\n{target_output}")
                if pii_hits:
                    if cfg.data.pii_action == "reject":
                        rejected_pii += 1
                        continue
                    skill = redact_pii(skill)
                    user_input = redact_pii(user_input)
                    target_output = redact_pii(target_output)
                    redacted_pii += 1

                full_key = _text_hash(
                    f"{task}|{normalize_text(skill)}|{normalize_text(user_input)}|{normalize_text(target_output)}"
                )
                output_key = _text_hash(normalize_text(target_output))
                if full_key in seen_full_hashes or output_key in seen_output_hashes:
                    deduped_dropped += 1
                    continue
                seen_full_hashes.add(full_key)
                seen_output_hashes.add(output_key)

                prompt_key = _text_hash(f"{task}|{normalize_text(skill)}|{normalize_text(user_input)}")
                grouped_by_prompt.setdefault(prompt_key, []).append(
                    RawRecord(
                        task=task,
                        skill=skill,
                        user_input=user_input,
                        target_output=target_output,
                        source_id=source_id,
                    )
                )

    groups = [grouped_by_prompt[k] for k in sorted(grouped_by_prompt)]
    train_records, val_records, test_records = _split_groups(groups, cfg)

    val_records, val_dropped = _filter_near_dup_eval(
        train_records, val_records, ngram_size=cfg.data.overlap_ngram_size
    )
    test_records, test_dropped = _filter_near_dup_eval(
        train_records, test_records, ngram_size=cfg.data.overlap_ngram_size
    )
    deduped_dropped += val_dropped + test_dropped
    if not val_records or not test_records:
        raise ValueError(
            "Validation or test split became empty after near-duplicate filtering; provide more diverse examples."
        )

    overlaps = find_split_overlaps(
        train_records,
        val_records + test_records,
        ngram_size=cfg.data.overlap_ngram_size,
    )
    if overlaps:
        raise ValueError(f"Train/eval overlap detected: {overlaps[:5]}")

    out_dir = cfg.data.processed_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    chars_written = 0
    chars_written += _write_split_jsonl(out_dir / "train.jsonl", train_records, cfg)
    chars_written += _write_split_jsonl(out_dir / "val.jsonl", val_records, cfg)
    chars_written += _write_split_jsonl(out_dir / "test.jsonl", test_records, cfg)

    elapsed = max(1e-6, time.perf_counter() - start)
    valid_kept = len(train_records) + len(val_records) + len(test_records)
    approx_tokens = chars_written / 4.0

    report = PrepReport(
        total_read=total_read,
        valid_kept=valid_kept,
        rejected_invalid=rejected_invalid,
        rejected_pii=rejected_pii,
        redacted_pii=redacted_pii,
        deduped_dropped=deduped_dropped,
        train_count=len(train_records),
        val_count=len(val_records),
        test_count=len(test_records),
        overlap_count=len(overlaps),
        elapsed_sec=round(elapsed, 4),
        records_per_sec=round(total_read / elapsed, 2),
        approx_tokens_per_sec=round(approx_tokens / elapsed, 2),
        processed_dir=str(out_dir),
    )

    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "seed": cfg.project.seed,
                "sources": sorted(registered_sources),
                "report": asdict(report),
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    return report
