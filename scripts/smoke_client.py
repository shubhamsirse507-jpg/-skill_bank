"""CLI smoke client to verify /health and all 4 /v1/coach tasks on a running SkillGPT server."""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import httpx

SRC_DIR = Path(__file__).resolve().parents[1] / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from ai_lab.config import load_config  # noqa: E402
from ai_lab.skillgpt_config import DEFAULT_CONFIG_REL, SkillGPTConfig, load_skillgpt_config  # noqa: E402


@dataclass(frozen=True)
class SmokeReport:
    base_url: str
    model_ready: bool
    tasks_checked: list[str]
    elapsed_sec: float
    requests_per_sec: float
    responses: dict[str, dict[str, Any]]


def run_smoke_check(
    base_url: str,
    sg_cfg: SkillGPTConfig,
    api_key: str = "",
    max_tokens: int | None = None,
    timeout_sec: float = 10.0,
    transport: httpx.BaseTransport | None = None,
) -> SmokeReport:
    """Call /health and all 4 /v1/coach tasks and return structured results."""
    start = time.perf_counter()
    headers = {"X-API-Key": api_key} if api_key else {}
    tok_budget = max_tokens if max_tokens is not None else sg_cfg.evaluation.gen_max_new_tokens

    responses: dict[str, dict[str, Any]] = {}
    with httpx.Client(base_url=base_url.rstrip("/"), timeout=timeout_sec, transport=transport) as client:
        health_resp = client.get("/health")
        health_resp.raise_for_status()
        health_json = health_resp.json()

        for task in sg_cfg.tasks.allowed:
            payload = {
                "task": task,
                "skill": sg_cfg.evaluation.sample_skill,
                "input": sg_cfg.evaluation.sample_prompts[task],
                "max_tokens": tok_budget,
            }
            resp = client.post("/v1/coach", json=payload, headers=headers)
            resp.raise_for_status()
            responses[task] = resp.json()

    elapsed = max(1e-6, time.perf_counter() - start)
    total_requests = 1 + len(sg_cfg.tasks.allowed)
    return SmokeReport(
        base_url=base_url.rstrip("/"),
        model_ready=bool(health_json.get("model_ready")),
        tasks_checked=list(sg_cfg.tasks.allowed),
        elapsed_sec=round(elapsed, 4),
        requests_per_sec=round(total_requests / elapsed, 2),
        responses=responses,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Smoke-test /health and all 4 /v1/coach tasks on a running SkillGPT server."
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_CONFIG_REL,
        help=f"Path to SkillGPT YAML config relative to repo root (default: {DEFAULT_CONFIG_REL}).",
    )
    parser.add_argument(
        "--url",
        default=None,
        help="Server base URL (defaults to http://<AI_LAB_HOST>:<AI_LAB_PORT>).",
    )
    parser.add_argument(
        "--api-key",
        default=None,
        help="Optional X-API-Key header (defaults to AI_LAB_API_KEY from .env).",
    )
    parser.add_argument(
        "--max-tokens",
        type=int,
        default=None,
        help="Optional max_tokens override (defaults to evaluation.gen_max_new_tokens).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=10.0,
        help="HTTP request timeout in seconds (default: 10.0).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
    args = build_parser().parse_args(argv)
    lab_cfg = load_config()
    sg_cfg = load_skillgpt_config(args.config)

    base_url = args.url or f"http://{lab_cfg.host}:{lab_cfg.port}"
    api_key = lab_cfg.api_key if args.api_key is None else args.api_key
    report = run_smoke_check(
        base_url=base_url,
        sg_cfg=sg_cfg,
        api_key=api_key,
        max_tokens=args.max_tokens,
        timeout_sec=args.timeout,
    )

    logging.info(
        "loss=n/a (smoke_client) | model_ready=%s | tasks=%d | requests/sec=%.2f",
        report.model_ready,
        len(report.tasks_checked),
        report.requests_per_sec,
    )
    print(json.dumps(asdict(report), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
