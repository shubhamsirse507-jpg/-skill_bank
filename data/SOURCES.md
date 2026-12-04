# SkillGPT Dataset Sources & License Ledger

Every dataset used to train, validate, or evaluate SkillGPT **must** be recorded here before processing.

## Rules (from `AI_RULES.md`)
1. **No Personal Data:** Never train on user personal data (emails, resumes, private chats) unless strictly anonymized and explicitly consented.
2. **License Compliance:** Record exact source URL and license. Do **not** train on outputs of services whose terms forbid derivative model training.
3. **Zero Train/Test Leakage:** Test sets must never appear in training shards or tokenizer training.

## Registered Sources

| Source ID | Name | URL / Origin | License | PII / Consent Status | Allowed Tasks | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| student_cc0_seed | SkillGPT Starter Coaching Examples | `data/examples/seed_coaching.jsonl` (authored in-repo) | CC0-1.0 | Zero PII; synthetic educational examples | assess_level, create_roadmap, teach_concept, give_feedback | 40-example starter set for pipeline smoke testing |
| student_cc0_py_c_cs | Python, C, and C# Side-by-Side Seed | `data/examples/coding_py_c_cs_seed.jsonl` (authored in-repo) | CC0-1.0 | Zero PII / zero dev secrets | assess_level, create_roadmap, teach_concept, give_feedback | Direct code-writing & comparison examples in Python, C, and C# |
| student_cc0_defensive_sec | Defensive Cybersecurity & Secure Coding Seed | `data/examples/defensive_security_seed.jsonl` (authored in-repo) | CC0-1.0 | Zero PII / zero dev secrets | assess_level, create_roadmap, teach_concept, give_feedback | Defensive security hardening, OWASP, memory safety, and auth best practices |
