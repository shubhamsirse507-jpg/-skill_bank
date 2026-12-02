"""Tests for SkillGPT YAML configuration, validation, and 4-task formatting."""

from __future__ import annotations

from pathlib import Path
import pytest
import yaml

from ai_lab.skillgpt_config import (
    REQUIRED_TASK_NAMES,
    estimate_param_count,
    format_coaching_example,
    format_coaching_prompt,
    load_skillgpt_config,
)


def test_load_default_skillgpt_config() -> None:
    cfg = load_skillgpt_config()
    assert cfg.project.name == "skillgpt"
    assert cfg.project.seed == 42
    assert cfg.training.precision == "fp16"
    assert cfg.training.use_grad_scaler is True
    assert tuple(cfg.tasks.allowed) == REQUIRED_TASK_NAMES

    params = estimate_param_count(cfg.model)
    assert 25_000_000 <= params <= 35_000_000


def test_config_rejects_bf16_and_path_traversal(tmp_path: Path) -> None:
    base_raw = yaml.safe_load(Path("configs/skillgpt.yaml").read_text(encoding="utf-8"))

    bad_bf16 = yaml.safe_load(yaml.safe_dump(base_raw))
    bad_bf16["training"]["precision"] = "bf16"
    bf16_path = tmp_path / "bf16.yaml"
    bf16_path.write_text(yaml.safe_dump(bad_bf16), encoding="utf-8")
    with pytest.raises(ValueError, match="bf16 is unsupported"):
        load_skillgpt_config("bf16.yaml", root_dir=tmp_path)

    bad_path = yaml.safe_load(yaml.safe_dump(base_raw))
    bad_path["data"]["raw_dir"] = "../../outside"
    escape_path = tmp_path / "escape.yaml"
    escape_path.write_text(yaml.safe_dump(bad_path), encoding="utf-8")
    with pytest.raises(ValueError, match="escapes confined root"):
        load_skillgpt_config("escape.yaml", root_dir=tmp_path)


def test_format_all_four_coaching_tasks() -> None:
    cfg = load_skillgpt_config()
    for task in REQUIRED_TASK_NAMES:
        prompt = format_coaching_prompt(
            cfg,
            task=task,
            skill="Python",
            user_input="I know variables and loops, what next?",
        )
        assert f"<|task|> {task}" in prompt
        assert prompt.startswith("<|bos|>")
        assert prompt.endswith("<|output|> ")

        example = format_coaching_example(
            cfg,
            task=task,
            skill="Python",
            user_input="I know variables and loops, what next?",
            target_output="Practice functions and dictionaries next.",
        )
        assert example.endswith("<|end|><|eos|>")

    with pytest.raises(ValueError, match="Unsupported task"):
        format_coaching_prompt(cfg, task="unknown_task", skill="Python", user_input="Hi")
