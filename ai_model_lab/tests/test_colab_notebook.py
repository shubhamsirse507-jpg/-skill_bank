"""Validation tests for the Colab/Kaggle T4 training notebook."""

from __future__ import annotations

import ast
import json
from pathlib import Path


def test_colab_notebook_structure_and_python_syntax() -> None:
    nb_path = Path("notebooks/skillgpt_colab_t4.ipynb")
    assert nb_path.exists()

    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    assert isinstance(nb["cells"], list) and len(nb["cells"]) >= 6

    all_source = []
    for cell in nb["cells"]:
        if cell.get("cell_type") != "code":
            continue
        lines = cell.get("source", [])
        py_lines = [
            line for line in lines if not line.lstrip().startswith(("!", "%"))
        ]
        if py_lines:
            ast.parse("".join(py_lines))
        all_source.extend(lines)

    joined = "".join(all_source)
    for expected in (
        "requirements-train.txt",
        "configs/skillgpt_smoke.yaml",
        "scripts/prepare_data.py",
        "scripts/train_tokenizer.py",
        "scripts/shard_data.py",
        "scripts/train.py",
        "scripts/evaluate.py",
        "model.safetensors",
        "model_config.json",
        "tokenizer.json",
    ):
        assert expected in joined
