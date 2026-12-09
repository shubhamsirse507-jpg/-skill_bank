"""Tests for the ~30M SkillGPT PyTorch decoder-only transformer."""

from __future__ import annotations

import pytest

from ai_lab.skillgpt_config import ModelConfig, estimate_param_count, load_skillgpt_config


def test_default_config_parameter_budget_is_about_30m() -> None:
    cfg = load_skillgpt_config()
    approx_params = estimate_param_count(cfg.model)
    assert 29_000_000 <= approx_params <= 32_000_000


def test_skillgpt_parameter_count_matches_estimator() -> None:
    pytest.importorskip("torch")
    from ai_lab.model import SkillGPT

    cfg = load_skillgpt_config()
    model = SkillGPT(cfg.model)
    assert model.count_parameters() == estimate_param_count(cfg.model)


def test_skillgpt_causal_mask_loss_and_generation() -> None:
    torch = pytest.importorskip("torch")
    from ai_lab.model import SkillGPT, seed_everything

    seed_everything(42)
    tiny_cfg = ModelConfig(
        vocab_size=128,
        context_length=32,
        d_model=64,
        n_layers=2,
        n_heads=4,
        d_ff=256,
        dropout=0.0,
        bias=False,
        tie_weights=True,
    )
    model = SkillGPT(tiny_cfg)
    model.eval()

    x1 = torch.tensor([[1, 5, 9, 12, 20, 3]], dtype=torch.long)
    x2 = torch.tensor([[1, 5, 9, 99, 77, 88]], dtype=torch.long)
    with torch.no_grad():
        logits1, _ = model(x1)
        logits2, _ = model(x2)
    # Changing tokens at index >= 3 must not alter logits at indices 0..2
    assert torch.allclose(logits1[:, :3, :], logits2[:, :3, :], atol=1e-6)

    model.train()
    targets = torch.tensor([[5, 9, 12, 20, 3, 2]], dtype=torch.long)
    logits, loss = model(x1, targets=targets)
    assert logits.shape == (1, 6, 128)
    assert loss is not None and loss.item() > 0.0
    loss.backward()

    out = model.generate(x1[:, :2], max_new_tokens=4, temperature=0.0)
    assert out.shape == (1, 6)
