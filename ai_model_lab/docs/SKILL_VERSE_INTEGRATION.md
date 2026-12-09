# Connecting Skill-Verse (Django 4.2 / DRF) to SkillGPT

`ai_model_lab` runs as an isolated FastAPI service (`127.0.0.1:8100`) with zero Django dependencies. Your **Skill-Verse** Django 4.2 / DRF (Python 3.11) project communicates with SkillGPT strictly over HTTP JSON.

## 1. End-to-End Flow (Colab/Kaggle -> Local Serving -> Django)

1. **Prepare & shard data** (`scripts/prepare_data.py`, `scripts/train_tokenizer.py`, `scripts/shard_data.py`).
2. **Train on Colab/Kaggle T4** (`scripts/train.py --checkpoint-dir /content/drive/MyDrive/skillgpt_ckpt`) and evaluate (`scripts/evaluate.py`).
3. **Copy exported artifacts back to `ai_model_lab/checkpoints/`:**
   - `checkpoints/skillgpt/best/model.safetensors`
   - `checkpoints/tokenizer/tokenizer.json`
4. **Start the inference server** in `ai_model_lab`:
   ```powershell
   .\.venv\Scripts\python.exe -m uvicorn ai_lab.api:app --app-dir src --host 127.0.0.1 --port 8100
   ```
5. **Verify locally** with `scripts/smoke_client.py`:
   ```powershell
   .\.venv\Scripts\python.exe scripts\smoke_client.py
   ```

## 2. Django `settings.py` Configuration

Add these settings to your **Skill-Verse** Django repo (matching `ai_model_lab/.env`):

```python
import os

SKILLGPT_BASE_URL = os.environ.get("SKILLGPT_BASE_URL", "http://127.0.0.1:8100")
SKILLGPT_API_KEY = os.environ.get("SKILLGPT_API_KEY", "")
SKILLGPT_TIMEOUT_SEC = float(os.environ.get("SKILLGPT_TIMEOUT_SEC", "10.0"))
```

## 3. Skill-Verse Client Helper (`skill_coach/services.py` in Django repo)

```python
import httpx
from django.conf import settings

ALLOWED_TASKS = {"assess_level", "create_roadmap", "teach_concept", "give_feedback"}


def ask_skillgpt(task: str, skill: str, user_input: str, max_tokens: int = 128) -> dict:
    if task not in ALLOWED_TASKS:
        raise ValueError(f"Unsupported task: {task}")

    headers = {}
    if settings.SKILLGPT_API_KEY:
        headers["X-API-Key"] = settings.SKILLGPT_API_KEY

    payload = {
        "task": task,
        "skill": skill.strip(),
        "input": user_input.strip(),
        "max_tokens": max_tokens,
    }

    try:
        with httpx.Client(timeout=settings.SKILLGPT_TIMEOUT_SEC) as client:
            resp = client.post(
                f"{settings.SKILLGPT_BASE_URL}/v1/coach",
                json=payload,
                headers=headers,
            )
            resp.raise_for_status()
            data = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        return {
            "available": False,
            "model_ready": False,
            "output": "Skill coach is temporarily unavailable. Please try again shortly.",
            "error": str(exc),
        }

    return {
        "available": True,
        "model_ready": bool(data.get("model_ready")),
        "task": data.get("task", task),
        "skill": data.get("skill", skill),
        "output": data.get("output", ""),
    }
```

## 4. DRF View Example (`skill_coach/views.py` in Django repo)

```python
from rest_framework import serializers, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .services import ask_skillgpt


class CoachInputSerializer(serializers.Serializer):
    task = serializers.ChoiceField(
        choices=["assess_level", "create_roadmap", "teach_concept", "give_feedback"]
    )
    skill = serializers.CharField(max_length=120)
    input = serializers.CharField(max_length=2000)
    max_tokens = serializers.IntegerField(min_value=1, max_value=256, default=128)


class SkillCoachAPIView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = CoachInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = ask_skillgpt(
            task=serializer.validated_data["task"],
            skill=serializer.validated_data["skill"],
            user_input=serializer.validated_data["input"],
            max_tokens=serializer.validated_data["max_tokens"],
        )
        http_status = status.HTTP_200_OK if result["available"] else status.HTTP_503_SERVICE_UNAVAILABLE
        return Response(result, status=http_status)
```

## 5. Security & Privacy Notes
- Never log raw user emails, resumes, or un-anonymized chat history for training (`AI_RULES.md` Rule 4).
- Always set `AI_LAB_API_KEY` in production/staging so `/v1/predict` and `/v1/coach` reject unauthenticated requests (`401`).
- Keep `ai_model_lab` bound to `127.0.0.1:8100` unless placed behind an authenticated internal network or reverse proxy.
