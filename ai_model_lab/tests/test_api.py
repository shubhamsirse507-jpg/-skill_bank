"""Tests for the standalone FastAPI shell."""

from __future__ import annotations

from pathlib import Path
from fastapi.testclient import TestClient

from ai_lab.api import create_app
from ai_lab.config import LabConfig


def _make_test_config(tmp_path: Path, api_key: str = "") -> LabConfig:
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


def test_health_and_security_headers(tmp_path: Path) -> None:
    client = TestClient(create_app(_make_test_config(tmp_path)))
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["detached_ok"] is True
    assert body["model_ready"] is False
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["x-frame-options"] == "DENY"
    assert res.headers["cache-control"] == "no-store"


def test_predict_enforces_api_key_and_bounds(tmp_path: Path) -> None:
    client = TestClient(create_app(_make_test_config(tmp_path, api_key="test-secret-key")))

    unauth = client.post("/v1/predict", json={"prompt": "Learn Python"})
    assert unauth.status_code == 401

    wrong = client.post(
        "/v1/predict",
        headers={"X-API-Key": "bad-key"},
        json={"prompt": "Learn Python"},
    )
    assert wrong.status_code == 401

    too_long = client.post(
        "/v1/predict",
        headers={"X-API-Key": "test-secret-key"},
        json={"prompt": "x" * 250},
    )
    assert too_long.status_code == 400

    ok = client.post(
        "/v1/predict",
        headers={"X-API-Key": "test-secret-key"},
        json={"prompt": "Learn Python", "max_tokens": 64},
    )
    assert ok.status_code == 200
    assert ok.json()["status"] == "sandbox_ready"

    coach_ok = client.post(
        "/v1/coach",
        headers={"X-API-Key": "test-secret-key"},
        json={"task": "assess_level", "skill": "Python", "input": "I know loops", "max_tokens": 64},
    )
    assert coach_ok.status_code == 200
    assert coach_ok.json()["status"] == "sandbox_ready"
    assert coach_ok.json()["task"] == "assess_level"
