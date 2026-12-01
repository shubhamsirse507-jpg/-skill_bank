"""Standalone FastAPI shell for the detached AI Model Lab.

Completely independent of Django / skill_bank. Includes security headers,
input sanitization, optional API key enforcement, and a clean /v1/predict hook
ready for your custom from-scratch model.
"""

from __future__ import annotations

from typing import Callable

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from . import __version__
from .config import LabConfig, load_config
from .security import sanitize_prompt, verify_api_key, verify_detached_environment


class PredictRequest(BaseModel):
    """Validated inference payload."""

    prompt: str = Field(..., min_length=1, max_length=8000)
    max_tokens: int = Field(default=128, ge=1, le=2048)


class PredictResponse(BaseModel):
    """Structured inference response."""

    status: str
    model_ready: bool
    prompt: str
    output: str


def create_app(config: LabConfig | None = None) -> FastAPI:
    """Build a configured, isolated FastAPI application."""
    cfg = config or load_config()

    app = FastAPI(
        title="Skill-Verse Detached AI Model Lab",
        version=__version__,
        docs_url="/docs" if cfg.env == "development" else None,
        redoc_url=None,
    )

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next: Callable) -> Response:
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Cache-Control"] = "no-store"
        return response

    def require_api_key(x_api_key: str | None = Header(default=None)) -> None:
        if not verify_api_key(x_api_key, cfg.api_key):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or missing X-API-Key header.",
            )

    @app.get("/health")
    def health() -> dict[str, object]:
        env_check = verify_detached_environment()
        return {
            "ok": bool(env_check["detached_ok"]),
            "env": cfg.env,
            "version": __version__,
            "model_ready": False,
            "detached_ok": env_check["detached_ok"],
        }

    @app.post("/v1/predict", response_model=PredictResponse, dependencies=[Depends(require_api_key)])
    def predict(body: PredictRequest) -> PredictResponse:
        try:
            cleaned = sanitize_prompt(body.prompt, cfg.max_prompt_chars)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        if body.max_tokens > cfg.max_tokens:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"max_tokens cannot exceed {cfg.max_tokens}.",
            )

        # Model scaffold placeholder — wire your from-scratch model here next.
        return PredictResponse(
            status="sandbox_ready",
            model_ready=False,
            prompt=cleaned,
            output="Detached AI sandbox is ready. No model weights loaded yet.",
        )

    return app


app = create_app()
