"""Tests for developer-info/secret blocking and Python/C/C# open coding corpus ingestion."""

from __future__ import annotations

import shutil
from pathlib import Path

import yaml

from ai_lab.corpus_builder import build_open_corpus
from ai_lab.data_prep import find_pii_kinds, prepare_dataset, redact_pii
from ai_lab.skillgpt_config import load_skillgpt_config


def test_blocks_secrets_tokens_and_local_dev_paths() -> None:
    leaked = (
        "SECRET_KEY=supersecret123\n"
        "token=sk-1234567890abcdef123456\n"
        "path=D:\\Django_framework\\skill_bank\\db.sqlite3\n"
        "unix=/home/devuser/private/keys.txt"
    )
    kinds = find_pii_kinds(leaked)
    assert "env_secret" in kinds
    assert "api_token" in kinds
    assert "local_path" in kinds

    cleaned = redact_pii(leaked)
    assert "supersecret123" not in cleaned
    assert "sk-1234567890abcdef123456" not in cleaned
    assert "Django_framework" not in cleaned
    assert "/home/devuser" not in cleaned


def test_python_c_csharp_seed_and_source_files_prepare_cleanly(tmp_path: Path) -> None:
    (tmp_path / "data" / "raw").mkdir(parents=True, exist_ok=True)
    src_dir = tmp_path / "data" / "sources" / "open_code_mit"
    src_dir.mkdir(parents=True, exist_ok=True)

    shutil.copy2("configs/skillgpt_smoke.yaml", tmp_path / "skillgpt_smoke.yaml")
    shutil.copy2("data/SOURCES.md", tmp_path / "data" / "SOURCES.md")
    sources_txt = (tmp_path / "data" / "SOURCES.md").read_text(encoding="utf-8")
    (tmp_path / "data" / "SOURCES.md").write_text(
        sources_txt + "\n| open_code_mit | Open Snippets | local | MIT | Zero PII | teach_concept | test |\n",
        encoding="utf-8",
    )

    shutil.copy2(
        "data/examples/coding_py_c_cs_seed.jsonl",
        tmp_path / "data" / "raw" / "coding_py_c_cs_seed.jsonl",
    )

    (src_dir / "hello.py").write_text("def add(a: int, b: int) -> int:\n    return a + b\n", encoding="utf-8")
    (src_dir / "hello.c").write_text("#include <stdio.h>\nint add(int a, int b) { return a + b; }\n", encoding="utf-8")
    (src_dir / "hello.cs").write_text("public static class MathUtil { public static int Add(int a, int b) => a + b; }\n", encoding="utf-8")

    cfg = load_skillgpt_config("skillgpt_smoke.yaml", root_dir=tmp_path)
    corpus_report = build_open_corpus(cfg, source_id="open_code_mit", skill="Python / C / C#")
    assert corpus_report.files_scanned == 3
    assert corpus_report.records_written == 3
    assert corpus_report.rejected_pii == 0

    prep_report = prepare_dataset(cfg)
    assert prep_report.valid_kept == 19
    assert prep_report.rejected_pii == 0
    assert prep_report.overlap_count == 0
