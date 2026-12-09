# Running SkillGPT on Free Colab / Kaggle T4 GPU

This guide runs the full pipeline (`data -> tokenizer -> shards -> fp16 training -> evaluation`) on a free T4 GPU with automatic Google Drive checkpoint resume.

## 1. Colab Setup & Google Drive Mount

```python
from google.colab import drive
drive.mount("/content/drive")
```

Clone or upload `ai_model_lab` into `/content/ai_model_lab`, then install runtime + training dependencies ([requirements-train.txt](../requirements-train.txt)):

```bash
cd /content/ai_model_lab
pip install -r requirements.txt -r requirements-train.txt
python -m pytest -v
```

*(Expected on Colab Python 3.11: all tests run without ML skips.)*

## 2. Smoke-Test the Full Pipeline (Starter 40-Example Seed)

Use [configs/skillgpt_smoke.yaml](../configs/skillgpt_smoke.yaml) first to verify every stage and checkpoint resume in under 1 minute before preparing a large corpus:

```bash
export WANDB_DISABLED=true
export WANDB_MODE=disabled
mkdir -p data/raw
cp data/examples/seed_coaching.jsonl data/raw/seed_coaching.jsonl
cp data/examples/coding_py_c_cs_seed.jsonl data/raw/coding_py_c_cs_seed.jsonl
cp data/examples/defensive_security_seed.jsonl data/raw/defensive_security_seed.jsonl

python scripts/prepare_data.py --config configs/skillgpt_smoke.yaml
python scripts/train_tokenizer.py --config configs/skillgpt_smoke.yaml
python scripts/shard_data.py --config configs/skillgpt_smoke.yaml
python scripts/train.py --config configs/skillgpt_smoke.yaml --checkpoint-dir /content/drive/MyDrive/skillgpt_smoke_ckpt
python scripts/evaluate.py --config configs/skillgpt_smoke.yaml --checkpoint-dir /content/drive/MyDrive/skillgpt_smoke_ckpt
```

If Colab disconnects mid-training, re-run the same `python scripts/train.py ...` command—it automatically resumes from `latest.json`.

## 3. Full ~30M Training Run

1. Put your large open-licensed, PII-free JSONL datasets under `data/raw/` and log every source and license in [data/SOURCES.md](../data/SOURCES.md).
2. Ensure `val` and `test` splits each have at least `513` tokens (`context_length + 1` in [configs/skillgpt.yaml](../configs/skillgpt.yaml)).
3. Run the production config:

```bash
python scripts/prepare_data.py --config configs/skillgpt.yaml
python scripts/train_tokenizer.py --config configs/skillgpt.yaml
python scripts/shard_data.py --config configs/skillgpt.yaml
python scripts/train.py --config configs/skillgpt.yaml --checkpoint-dir /content/drive/MyDrive/skillgpt_30m_ckpt
python scripts/evaluate.py --config configs/skillgpt.yaml --checkpoint-dir /content/drive/MyDrive/skillgpt_30m_ckpt
```

## 4. Export Weights Back to Local Serving

Copy these three files from Colab/Drive into your local `ai_model_lab/checkpoints/` folder:
- `/content/drive/MyDrive/skillgpt_30m_ckpt/best/model.safetensors` -> `checkpoints/skillgpt/best/model.safetensors`
- `/content/drive/MyDrive/skillgpt_30m_ckpt/best/model_config.json` -> `checkpoints/skillgpt/best/model_config.json`
- `checkpoints/tokenizer/tokenizer.json` -> `checkpoints/tokenizer/tokenizer.json`

Then start `uvicorn` locally and verify `/health` shows `"model_ready": true`:

```powershell
.\.venv\Scripts\python.exe -m uvicorn ai_lab.api:app --app-dir src --host 127.0.0.1 --port 8100
.\.venv\Scripts\python.exe scripts\smoke_client.py
```

*(Note: when serving weights trained with `skillgpt_smoke.yaml`, pass/use matching model dimensions in [configs/skillgpt.yaml](../configs/skillgpt.yaml); for the ~30M model, both training and serving use `configs/skillgpt.yaml`.)*
