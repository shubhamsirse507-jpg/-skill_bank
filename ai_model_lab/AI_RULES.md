Project: SkillGPT, a small decoder-only transformer trained from scratch (PyTorch),
for skill coaching inside the Skill-Verse Django site (Django 4.2, DRF, Python 3.11).

Rules:
1. Plan first and wait for my OK. One step per change, small diffs, list every file touched.
2. Everything reproducible: fixed seeds, configs in YAML, no magic numbers in code.
3. Hardware: Colab/Kaggle free GPU (T4 16GB). Use fp16 + GradScaler (no bf16 on T4).
   Training must resume from checkpoints (sessions get cut off). Save checkpoints to Google Drive.
4. Never train on user personal data (emails, resumes, chats) unless anonymized and consented.
5. Never use test data in training. Check for train/test overlap.
6. Respect licenses: record source and license of every dataset in data/SOURCES.md.
   Do not train on outputs of services whose terms forbid it.
7. No new dependency without asking. Allowed: torch, tokenizers, numpy, pyyaml,
   safetensors, fastapi, uvicorn, pytest, wandb (optional).
8. Every script has --help, logs loss and tokens/sec, and has a test in tests/.
9. Never claim a library version or API exists without checking the official docs.
10. After each step tell me: what to run, what output to expect, what could go wrong.