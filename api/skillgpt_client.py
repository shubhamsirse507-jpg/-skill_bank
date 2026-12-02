"""HTTP client for the detached SkillGPT FastAPI service (ai_model_lab)."""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request
from typing import Any

from django.conf import settings

logger = logging.getLogger(__name__)

ALLOWED_COACH_TASKS = (
    'assess_level',
    'create_roadmap',
    'teach_concept',
    'give_feedback',
)


def _request_json(
    path: str,
    method: str = 'GET',
    payload: dict[str, Any] | None = None,
) -> tuple[bool, dict[str, Any], str]:
    """Send a JSON HTTP request to the SkillGPT service using Python stdlib."""
    base_url = getattr(settings, 'SKILLGPT_BASE_URL', 'http://127.0.0.1:8100').rstrip('/')
    api_key = getattr(settings, 'SKILLGPT_API_KEY', '').strip()
    timeout_sec = float(getattr(settings, 'SKILLGPT_TIMEOUT_SEC', 10.0))

    url = f'{base_url}{path}'
    headers = {'Accept': 'application/json'}
    if api_key:
        headers['X-API-Key'] = api_key

    data_bytes = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        data_bytes = json.dumps(payload).encode('utf-8')

    req = urllib.request.Request(url=url, data=data_bytes, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode('utf-8')
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                return False, {}, 'Unexpected non-object response from SkillGPT.'
            return True, parsed, ''
    except urllib.error.HTTPError as exc:
        detail = f'SkillGPT HTTP {exc.code}'
        logger.warning('SkillGPT HTTP error on %s: %s', path, exc.code)
        return False, {}, detail
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
        logger.warning('SkillGPT unreachable on %s: %s', path, exc)
        return False, {}, str(exc)


def check_skillgpt_health() -> dict[str, Any]:
    """Check whether the detached SkillGPT service is reachable and has weights loaded."""
    ok, data, error = _request_json('/health', method='GET')
    if not ok:
        return {
            'available': False,
            'model_ready': False,
            'error': error,
        }
    return {
        'available': True,
        'model_ready': bool(data.get('model_ready', False)),
        'env': data.get('env', ''),
        'version': data.get('version', ''),
    }


def ask_skillgpt(
    task: str,
    skill: str,
    user_input: str,
    max_tokens: int | None = None,
) -> dict[str, Any]:
    """Call /v1/coach on the detached SkillGPT service with graceful offline fallback."""
    if task not in ALLOWED_COACH_TASKS:
        raise ValueError(f'Unsupported coaching task: {task}')

    default_tokens = int(getattr(settings, 'SKILLGPT_DEFAULT_MAX_TOKENS', 128))
    payload = {
        'task': task,
        'skill': skill.strip(),
        'input': user_input.strip(),
        'max_tokens': max_tokens if max_tokens is not None else default_tokens,
    }
    ok, data, error = _request_json('/v1/coach', method='POST', payload=payload)
    if not ok:
        return {
            'available': False,
            'model_ready': False,
            'task': task,
            'skill': payload['skill'],
            'output': 'Skill coach is temporarily unavailable. Please try again shortly.',
            'error': error,
        }

    return {
        'available': True,
        'model_ready': bool(data.get('model_ready', False)),
        'status': data.get('status', 'ok'),
        'task': data.get('task', task),
        'skill': data.get('skill', payload['skill']),
        'output': data.get('output', ''),
    }
