"""Convert openly licensed local docs (.md, .rst, .txt) into SkillGPT raw JSONL rows."""

from __future__ import annotations

import hashlib
import json
import re
import time
from dataclasses import dataclass
from pathlib import Path

from .config import resolve_confined_path
from .data_prep import find_pii_kinds, normalize_text, parse_registered_sources, redact_pii
from .skillgpt_config import SkillGPTConfig

_SUPPORTED_SUFFIXES = {".md", ".rst", ".txt", ".py", ".c", ".h", ".cs"}
_CODE_SUFFIX_LANG = {".py": "Python", ".c": "C", ".h": "C", ".cs": "C#"}
_MD_HEADING_RE = re.compile(r"^#{1,4}\s+(.+?)\s*#*\s*$")
_RST_UNDERLINE_RE = re.compile(r"^([=\-~^\"`#*+])\1{2,}\s*$")
_ROADMAP_HINT_RE = re.compile(r"\b(roadmap|learning path|step[- ]by[- ]step|curriculum|week\s*1)\b", re.IGNORECASE)


@dataclass(frozen=True)
class CorpusBuildReport:
    source_id: str
    skill: str
    files_scanned: int
    records_written: int
    skipped_short: int
    rejected_pii: int
    redacted_pii: int
    deduped_dropped: int
    output_path: str
    elapsed_sec: float
    records_per_sec: float
    approx_tokens_per_sec: float


def _split_sections(text: str, fallback_title: str) -> list[tuple[str, str]]:
    lines = text.splitlines()
    sections: list[tuple[str, str]] = []
    current_title = fallback_title
    buf: list[str] = []

    i = 0
    while i < len(lines):
        line = lines[i]
        md_match = _MD_HEADING_RE.match(line.strip())
        if md_match:
            body = "\n".join(buf).strip()
            if body:
                sections.append((current_title, body))
            current_title = md_match.group(1).strip()
            buf = []
            i += 1
            continue

        if i + 1 < len(lines) and line.strip() and _RST_UNDERLINE_RE.match(lines[i + 1].strip()):
            body = "\n".join(buf).strip()
            if body:
                sections.append((current_title, body))
            current_title = line.strip()
            buf = []
            i += 2
            continue

        buf.append(line)
        i += 1

    tail = "\n".join(buf).strip()
    if tail:
        sections.append((current_title, tail))
    return sections


def _chunk_text(body: str, max_chunk_chars: int) -> list[str]:
    if len(body) <= max_chunk_chars:
        return [body]

    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]
    chunks: list[str] = []
    current: list[str] = []
    current_len = 0

    for para in paragraphs:
        if len(para) > max_chunk_chars:
            if current:
                chunks.append("\n\n".join(current))
                current = []
                current_len = 0
            for start in range(0, len(para), max_chunk_chars):
                piece = para[start : start + max_chunk_chars].strip()
                if piece:
                    chunks.append(piece)
            continue

        added = len(para) + (2 if current else 0)
        if current_len + added > max_chunk_chars and current:
            chunks.append("\n\n".join(current))
            current = [para]
            current_len = len(para)
        else:
            current.append(para)
            current_len += added

    if current:
        chunks.append("\n\n".join(current))
    return chunks


def _infer_task(title: str, body: str) -> str:
    if _ROADMAP_HINT_RE.search(title) or _ROADMAP_HINT_RE.search(body[:200]):
        return "create_roadmap"
    return "teach_concept"


def build_open_corpus(
    cfg: SkillGPTConfig,
    source_id: str,
    skill: str,
    input_subdir: str | None = None,
    output_filename: str | None = None,
) -> CorpusBuildReport:
    """Parse openly licensed local docs into verified raw JSONL rows."""
    start = time.perf_counter()
    registered = parse_registered_sources(cfg.data.sources_doc)
    if source_id not in registered:
        raise ValueError(
            f"source_id '{source_id}' is not registered in {cfg.data.sources_doc}."
        )

    skill_clean = skill.strip()
    if not skill_clean:
        raise ValueError("'skill' must be non-empty.")

    rel_dir = input_subdir if input_subdir is not None else source_id
    src_dir = resolve_confined_path(cfg.data.sources_dir, rel_dir)
    if not src_dir.exists() or not src_dir.is_dir():
        raise FileNotFoundError(f"Source directory not found: {src_dir}")

    doc_files = sorted(
        p for p in src_dir.rglob("*") if p.is_file() and p.suffix.lower() in _SUPPORTED_SUFFIXES
    )
    if not doc_files:
        raise FileNotFoundError(f"No .md/.rst/.txt files found in {src_dir}")

    out_name = output_filename or f"{source_id}_corpus.jsonl"
    out_path = resolve_confined_path(cfg.data.raw_dir, out_name)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    seen_hashes: set[str] = set()
    rows: list[dict[str, str]] = []
    skipped_short = 0
    rejected_pii = 0
    redacted_pii = 0
    deduped_dropped = 0
    total_chars = 0

    for doc_path in doc_files:
        raw_text = doc_path.read_text(encoding="utf-8", errors="ignore")
        fallback_title = doc_path.stem.replace("_", " ").replace("-", " ").strip() or skill_clean
        code_lang = _CODE_SUFFIX_LANG.get(doc_path.suffix.lower())
        sections = (
            [(fallback_title, raw_text.strip())]
            if code_lang and raw_text.strip()
            else _split_sections(raw_text, fallback_title)
        )
        for title, body in sections:
            chunks = _chunk_text(body, cfg.data.corpus_chunk_chars)
            for idx, chunk in enumerate(chunks):
                clean_title = title if idx == 0 else f"{title} (Part {idx + 1})"
                if code_lang:
                    task = "teach_concept"
                    lang_fence = "csharp" if code_lang == "C#" else code_lang.lower()
                    prompt_text = f"Write {code_lang} code demonstrating {clean_title}."
                    formatted_output = f"```{lang_fence}\n{chunk}\n```"
                else:
                    task = _infer_task(clean_title, chunk)
                    prompt_text = (
                        f"Create a learning roadmap for {clean_title} in {skill_clean}."
                        if task == "create_roadmap"
                        else f"Explain {clean_title} in {skill_clean}."
                    )
                    formatted_output = chunk

                if len(skill_clean) + len(prompt_text) + len(formatted_output) < cfg.data.min_chars:
                    skipped_short += 1
                    continue

                if find_pii_kinds(f"{clean_title}\n{formatted_output}"):
                    if cfg.data.pii_action == "reject":
                        rejected_pii += 1
                        continue
                    prompt_text = redact_pii(prompt_text)
                    formatted_output = redact_pii(formatted_output)
                    redacted_pii += 1

                dedup_key = hashlib.sha256(
                    f"{task}|{normalize_text(prompt_text)}|{normalize_text(formatted_output)}".encode("utf-8")
                ).hexdigest()
                if dedup_key in seen_hashes:
                    deduped_dropped += 1
                    continue
                seen_hashes.add(dedup_key)

                rows.append(
                    {
                        "task": task,
                        "skill": code_lang or skill_clean,
                        "input": prompt_text,
                        "output": formatted_output,
                        "source_id": source_id,
                    }
                )
                total_chars += len(prompt_text) + len(formatted_output)

    with out_path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    elapsed = max(1e-6, time.perf_counter() - start)
    return CorpusBuildReport(
        source_id=source_id,
        skill=skill_clean,
        files_scanned=len(doc_files),
        records_written=len(rows),
        skipped_short=skipped_short,
        rejected_pii=rejected_pii,
        redacted_pii=redacted_pii,
        deduped_dropped=deduped_dropped,
        output_path=str(out_path),
        elapsed_sec=round(elapsed, 4),
        records_per_sec=round(len(rows) / elapsed, 2),
        approx_tokens_per_sec=round((total_chars / 4.0) / elapsed, 2),
    )
