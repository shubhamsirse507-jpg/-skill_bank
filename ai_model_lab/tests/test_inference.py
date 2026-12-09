"""Tests for SkillGPT inference service and /v1/coach FastAPI endpoints."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml
from fastapi import HTTPException
from pydantic import ValidationError

from ai_lab.api import CoachRequest, PredictRequest, create_app
from ai_lab.config import LabConfig
from ai_lab.inference import SkillGPTService
from ai_lab.skillgpt_config import load_skillgpt_config


def _make_lab_cfg(tmp_path: Path, api_key: str = "") -> LabConfig:
    data_dir = tmp_path / "data"
    ckpt_dir = tmp_path / "checkpoints"
    data_dir.mkdir(parents=True, exist_ok=True)
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    return LabConfig(
        env="test",
        host="127.0.0.1",
        port=8100,
        api_key=api_key,
        max_prompt_chars=200,
        max_tokens=128,
        data_dir=data_dir,
        checkpoint_dir=ckpt_dir,
    )


class _StubReadyService(SkillGPTService):
    def generate_text(
        self,
        prompt: str,
        max_tokens: int,
        temperature: float | None = None,
        top_k: int | None = None,
    ) -> str:
        return f"stub_out(max={max_tokens}): {prompt.splitlines()[0]}"

    def coach(self, task: str, skill: str, user_input: str, max_tokens: int) -> str:
        return f"[{task}|{skill}] {user_input} (max={max_tokens})"


def _route_endpoint(app: object, path: str):
    for route in app.routes:
        if getattr(route, "path", None) == path:
            return route.endpoint
    raise AssertionError(f"Route not found: {path}")


def test_inference_service_unready_and_rejects_unsafe_weights(tmp_path: Path) -> None:
    cfg = _make_lab_cfg(tmp_path)
    svc = SkillGPTService.from_config(cfg)
    assert svc.ready is False

    with pytest.raises(ValueError, match="Unsafe serialization"):
        SkillGPTService.from_config(cfg, weights_rel="skillgpt/best/model.pkl")


def test_coach_and_predict_endpoints_contract(tmp_path: Path) -> None:
    cfg = _make_lab_cfg(tmp_path, api_key="secret")
    sg_cfg = load_skillgpt_config()
    stub = _StubReadyService(ready=True, reason="ok", sg_cfg=sg_cfg)
    app = create_app(cfg, service=stub)

    health_fn = _route_endpoint(app, "/health")
    health_res = health_fn()
    assert health_res["model_ready"] is True
    assert health_res["detached_ok"] is True

    with pytest.raises(ValidationError):
        CoachRequest(task="invalid_task", skill="Python", input="I know loops")

    coach_fn = _route_endpoint(app, "/v1/coach")
    coach_res = coach_fn(
        CoachRequest(
            task="create_roadmap",
            skill="Python",
            input="Learn Django",
            max_tokens=32,
        )
    )
    assert coach_res.status == "ok"
    assert coach_res.model_ready is True
    assert coach_res.task == "create_roadmap"
    assert coach_res.output == "[create_roadmap|Python] Learn Django (max=32)"

    predict_fn = _route_endpoint(app, "/v1/predict")
    predict_res = predict_fn(PredictRequest(prompt="Explain loops", max_tokens=16))
    assert predict_res.status == "ok"
    assert predict_res.model_ready is True
    assert predict_res.output == "stub_out(max=16): Explain loops"

    with pytest.raises(HTTPException) as exc_info:
        coach_fn(CoachRequest(task="assess_level", skill="Python", input="x" * 250, max_tokens=16))
    assert exc_info.value.status_code == 400


def test_real_safetensors_inference_end_to_end(tmp_path: Path) -> None:
    pytest.importorskip("torch")
    pytest.importorskip("numpy")
    pytest.importorskip("tokenizers")
    pytest.importorskip("safetensors")

    from ai_lab.data_prep import prepare_dataset
    from ai_lab.tokenizer_shards import shard_splits, train_tokenizer
    from ai_lab.trainer import train_skillgpt

    raw_dir = tmp_path / "data" / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "SOURCES.md").write_text(
        "| Source ID | Name | License |\n| --- | --- | --- |\n| cc0_seed | Seed | CC0-1.0 |\n",
        encoding="utf-8",
    )
    rows = [
        {
            "task": "assess_level",
            "skill": "Python",
            "input": "I know variables and loops.",
            "output": "Beginner level.",
            "source_id": "cc0_seed",
        },
        {
            "task": "create_roadmap",
            "skill": "Python",
            "input": "Need a 2 week plan.",
            "output": "Week 1 functions, Week 2 tests.",
            "source_id": "cc0_seed",
        },
        {
            "task": "teach_concept",
            "skill": "Python",
            "input": "Explain functions.",
            "output": "Functions group reusable logic.",
            "source_id": "cc0_seed",
        },
        {
            "task": "give_feedback",
            "skill": "Python",
            "input": "print(x)",
            "output": "Use descriptive variable names.",
            "source_id": "cc0_seed",
        },
    ]
    (raw_dir / "seed.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    base_cfg = yaml.safe_load(Path("configs/skillgpt.yaml").read_text(encoding="utf-8"))
    base_cfg["data"]["train_ratio"] = 0.5
    base_cfg["data"]["val_ratio"] = 0.25
    base_cfg["data"]["test_ratio"] = 0.25
    base_cfg["tokenizer"]["vocab_size"] = 512
    base_cfg["tokenizer"]["min_frequency"] = 1
    base_cfg["model"].update(
        {
            "vocab_size": 512,
            "context_length": 32,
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
        }
    )
    cfg_path = tmp_path / "skillgpt.yaml"
    cfg_path.write_text(yaml.safe_dump(base_cfg), encoding="utf-8")

    sg_cfg = load_skillgpt_config(cfg_path.name, root_dir=tmp_path)
    prepare_dataset(sg_cfg)
    train_tokenizer(sg_cfg)
    shard_splits(sg_cfg)
    train_skillgpt(sg_cfg)

    lab_cfg = _make_lab_cfg(tmp_path)
    svc = SkillGPTService.from_config(lab_cfg, sg_cfg=sg_cfg)
    assert svc.ready is True

    app = create_app(lab_cfg, service=svc)
    coach_fn = _route_endpoint(app, "/v1/coach")
    res = coach_fn(CoachRequest(task="teach_concept", skill="Python", input="Explain loops", max_tokens=8))
    assert res.model_ready is True
