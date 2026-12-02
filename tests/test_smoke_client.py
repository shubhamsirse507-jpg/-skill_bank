"""Tests for the SkillGPT HTTP smoke client using httpx.MockTransport."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import httpx
import pytest

SRC_SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
if str(SRC_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SRC_SCRIPTS))

from ai_lab.skillgpt_config import REQUIRED_TASK_NAMES, load_skillgpt_config  # noqa: E402
from smoke_client import run_smoke_check  # noqa: E402


def test_smoke_client_cli_help() -> None:
    res = subprocess.run(
        [sys.executable, "scripts/smoke_client.py", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0
    assert "--url" in res.stdout
    assert "--api-key" in res.stdout


def test_smoke_client_checks_health_and_all_four_tasks() -> None:
    seen_tasks: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health":
            return httpx.Response(200, json={"ok": True, "model_ready": True})
        if request.url.path == "/v1/coach":
            assert request.headers.get("x-api-key") == "secret-key"
            body = json.loads(request.content.decode("utf-8"))
            seen_tasks.append(body["task"])
            return httpx.Response(
                200,
                json={
                    "status": "ok",
                    "model_ready": True,
                    "task": body["task"],
                    "skill": body["skill"],
                    "output": f"mock response for {body['task']}",
                },
            )
        return httpx.Response(404)

    cfg = load_skillgpt_config()
    report = run_smoke_check(
        base_url="http://127.0.0.1:8100",
        sg_cfg=cfg,
        api_key="secret-key",
        transport=httpx.MockTransport(handler),
    )
    assert report.model_ready is True
    assert tuple(seen_tasks) == REQUIRED_TASK_NAMES
    assert report.requests_per_sec > 0.0


def test_smoke_client_raises_on_unauthorized() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health":
            return httpx.Response(200, json={"ok": True, "model_ready": False})
        return httpx.Response(401, json={"detail": "Unauthorized"})

    cfg = load_skillgpt_config()
    with pytest.raises(httpx.HTTPStatusError):
        run_smoke_check(
            base_url="http://127.0.0.1:8100",
            sg_cfg=cfg,
            transport=httpx.MockTransport(handler),
        )
