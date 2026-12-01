# AI Model Lab (Detached Sandbox)

Fully isolated Python environment for developing, training, and serving a custom AI model from scratch — completely detached from `skill_bank` (separate Git repo, separate `.venv`, separate `.env`, zero Django imports).

## Quick Start (PowerShell)

```powershell
cd D:\Django_framework\ai_model_lab

# 1. Verify environment isolation & security guards
.\.venv\Scripts\python.exe scripts\check_env.py

# 2. Run test suite
.\.venv\Scripts\python.exe -m pytest -v

# 3. Start standalone local FastAPI inference server (127.0.0.1:8100)
.\.venv\Scripts\python.exe -m uvicorn ai_lab.api:app --app-dir src --host 127.0.0.1 --port 8100 --reload
```

## Security Guarantees
- **Process & Package Isolation**: Uses its own `.venv` created with `--clear`; no shared dependencies or `PYTHONPATH` with `skill_bank`.
- **Secret Isolation**: Reads only `ai_model_lab/.env`; enforces `hmac.compare_digest` API key verification when `AI_LAB_API_KEY` is configured.
- **Path Traversal Guard**: All data/checkpoint paths are constrained under `AI_LAB_ROOT`.
- **Safe Serialization**: Helper guards reject `.pkl`/unsafe pickle artifacts in favor of `.safetensors` / `.json`.
- **Localhost Default**: Binds strictly to `127.0.0.1:8100` with security headers (`nosniff`, `DENY`, `no-store`).
