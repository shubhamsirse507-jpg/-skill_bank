"""Standalone FastAPI shell for the detached AI Model Lab.

Completely independent of Django / skill_bank. Includes security headers,
input sanitization, optional API key enforcement, and SkillGPT inference
endpoints (/v1/predict and /v1/coach).
"""

from __future__ import annotations

from typing import Callable, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from . import __version__
from .config import LabConfig, load_config
from .inference import SkillGPTService
from .security import sanitize_prompt, verify_api_key, verify_detached_environment

CoachTaskLiteral = Literal["assess_level", "create_roadmap", "teach_concept", "give_feedback"]


class PredictRequest(BaseModel):
    """Validated raw prompt inference payload."""

    prompt: str = Field(..., min_length=1, max_length=8000)
    max_tokens: int = Field(default=128, ge=1, le=2048)


class PredictResponse(BaseModel):
    """Structured inference response."""

    status: str
    model_ready: bool
    prompt: str
    output: str


class CoachRequest(BaseModel):
    """Validated structured SkillGPT coaching payload."""

    task: CoachTaskLiteral
    skill: str = Field(..., min_length=1, max_length=120)
    input: str = Field(..., min_length=1, max_length=8000)
    max_tokens: int = Field(default=128, ge=1, le=2048)


class CoachResponse(BaseModel):
    """Structured SkillGPT coaching response."""

    status: str
    model_ready: bool
    task: CoachTaskLiteral
    skill: str
    output: str


def create_app(
    config: LabConfig | None = None,
    service: SkillGPTService | None = None,
) -> FastAPI:
    """Build a configured, isolated FastAPI application."""
    cfg = config or load_config()
    model_service = service or SkillGPTService.from_config(cfg)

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

    def _validate_max_tokens(requested: int) -> None:
        if requested > cfg.max_tokens:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"max_tokens cannot exceed {cfg.max_tokens}.",
            )

    @app.get("/health")
    def health() -> dict[str, object]:
        env_check = verify_detached_environment()
        return {
            "ok": bool(env_check["detached_ok"]),
            "env": cfg.env,
            "version": __version__,
            "model_ready": model_service.ready,
            "detached_ok": env_check["detached_ok"],
        }

    @app.post("/v1/predict", response_model=PredictResponse, dependencies=[Depends(require_api_key)])
    def predict(body: PredictRequest) -> PredictResponse:
        try:
            cleaned = sanitize_prompt(body.prompt, cfg.max_prompt_chars)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        _validate_max_tokens(body.max_tokens)

        if not model_service.ready:
            return PredictResponse(
                status="sandbox_ready",
                model_ready=False,
                prompt=cleaned,
                output="Detached AI sandbox is ready. No model weights loaded yet.",
            )

        output = model_service.generate_text(cleaned, max_tokens=body.max_tokens)
        return PredictResponse(
            status="ok",
            model_ready=True,
            prompt=cleaned,
            output=output,
        )

    @app.post("/v1/coach", response_model=CoachResponse, dependencies=[Depends(require_api_key)])
    def coach(body: CoachRequest) -> CoachResponse:
        try:
            clean_skill = sanitize_prompt(body.skill, cfg.max_prompt_chars)
            clean_input = sanitize_prompt(body.input, cfg.max_prompt_chars)
            if len(clean_skill) + len(clean_input) > cfg.max_prompt_chars:
                raise ValueError(
                    f"Combined skill + input exceeds maximum length of {cfg.max_prompt_chars} characters."
                )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        _validate_max_tokens(body.max_tokens)

        if not model_service.ready:
            return CoachResponse(
                status="sandbox_ready",
                model_ready=False,
                task=body.task,
                skill=clean_skill,
                output="Detached AI sandbox is ready. No model weights loaded yet.",
            )

        output = model_service.coach(
            task=body.task,
            skill=clean_skill,
            user_input=clean_input,
            max_tokens=body.max_tokens,
        )
        return CoachResponse(
            status="ok",
            model_ready=True,
            task=body.task,
            skill=clean_skill,
            output=output,
        )

    return app


app = create_app()
