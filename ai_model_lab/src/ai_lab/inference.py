"""Safe SkillGPT inference service loading .safetensors weights and tokenizer.json."""

from __future__ import annotations

from dataclasses import dataclass, replace
import json
import os
from pathlib import Path
from typing import Any

from .config import LabConfig
from .security import validate_checkpoint_path
from .skillgpt_config import (
    DEFAULT_CONFIG_REL,
    ModelConfig,
    SkillGPTConfig,
    format_coaching_prompt,
    load_skillgpt_config,
)

DEFAULT_WEIGHTS_REL = "skillgpt/best/model.safetensors"
DEFAULT_TOKENIZER_REL = "tokenizer/tokenizer.json"


@dataclass
class SkillGPTService:
    """Lazy inference wrapper around SkillGPT weights and Byte-Level BPE tokenizer."""

    ready: bool
    reason: str
    sg_cfg: SkillGPTConfig | None = None
    model: Any = None
    tokenizer: Any = None
    device: Any = None
    stop_token_id: int | None = None

    @classmethod
    def from_config(
        cls,
        lab_cfg: LabConfig,
        sg_cfg: SkillGPTConfig | None = None,
        weights_rel: str = DEFAULT_WEIGHTS_REL,
        tokenizer_rel: str = DEFAULT_TOKENIZER_REL,
    ) -> "SkillGPTService":
        """Attempt to load SkillGPT weights and tokenizer; return unready service if absent."""
        config_rel = os.environ.get("AI_LAB_SKILLGPT_CONFIG", "").strip() or DEFAULT_CONFIG_REL
        resolved_sg = sg_cfg or load_skillgpt_config(config_rel)
        weights_path = validate_checkpoint_path(lab_cfg.checkpoint_dir, weights_rel)
        if not weights_path.exists():
            return cls(ready=False, reason=f"Weights not found at {weights_path}", sg_cfg=resolved_sg)

        model_cfg_file = weights_path.parent / "model_config.json"
        if sg_cfg is None and model_cfg_file.exists():
            raw_model_cfg = json.loads(model_cfg_file.read_text(encoding="utf-8"))
            resolved_sg = replace(resolved_sg, model=ModelConfig(**raw_model_cfg))

        tok_candidate = validate_checkpoint_path(lab_cfg.checkpoint_dir, tokenizer_rel)
        if not tok_candidate.exists():
            alt_tok = validate_checkpoint_path(resolved_sg.tokenizer.artifact_dir, "tokenizer.json")
            tok_candidate = alt_tok if alt_tok.exists() else tok_candidate
        if not tok_candidate.exists():
            return cls(ready=False, reason=f"Tokenizer not found at {tok_candidate}", sg_cfg=resolved_sg)

        try:
            import torch
            from safetensors.torch import load_model
            from tokenizers import Tokenizer
            from .model import SkillGPT
        except ImportError as exc:
            return cls(
                ready=False,
                reason=f"ML inference dependencies missing: {exc}",
                sg_cfg=resolved_sg,
            )

        device = torch.device(
            "cuda"
            if resolved_sg.training.device.startswith("cuda") and torch.cuda.is_available()
            else "cpu"
        )
        model = SkillGPT(resolved_sg.model).to(device)
        load_model(model, str(weights_path), device=str(device))
        model.eval()

        tokenizer = Tokenizer.from_file(str(tok_candidate))
        end_id = tokenizer.token_to_id(resolved_sg.tasks.tokens["end"])
        eos_id = tokenizer.token_to_id(resolved_sg.tasks.tokens["eos"])
        stop_id = end_id if end_id is not None else eos_id

        return cls(
            ready=True,
            reason="ok",
            sg_cfg=resolved_sg,
            model=model,
            tokenizer=tokenizer,
            device=device,
            stop_token_id=stop_id,
        )

    def generate_text(
        self,
        prompt: str,
        max_tokens: int,
        temperature: float | None = None,
        top_k: int | None = None,
    ) -> str:
        """Generate completion text for a raw or formatted prompt."""
        if not self.ready or self.model is None or self.tokenizer is None or self.sg_cfg is None:
            raise RuntimeError(f"SkillGPT model is not ready: {self.reason}")

        import torch

        ev = self.sg_cfg.evaluation
        temp = ev.gen_temperature if temperature is None else temperature
        k_val = ev.gen_top_k if top_k is None else top_k

        prompt_ids = self.tokenizer.encode(prompt).ids
        max_ctx = max(1, self.sg_cfg.model.context_length - 1)
        prompt_ids = prompt_ids[-max_ctx:]
        if not prompt_ids:
            raise ValueError("Prompt produced zero tokens.")

        idx = torch.tensor([prompt_ids], dtype=torch.long, device=self.device)
        out_ids = self.model.generate(
            idx,
            max_new_tokens=max_tokens,
            temperature=temp,
            top_k=k_val,
            eos_token_id=self.stop_token_id,
        )[0].tolist()

        new_ids = out_ids[len(prompt_ids) :]
        if self.stop_token_id is not None and self.stop_token_id in new_ids:
            new_ids = new_ids[: new_ids.index(self.stop_token_id)]
        return str(self.tokenizer.decode(new_ids)).strip()

    def coach(
        self,
        task: str,
        skill: str,
        user_input: str,
        max_tokens: int,
    ) -> str:
        """Format a 4-task SkillGPT coaching prompt and generate a response."""
        if self.sg_cfg is None:
            raise RuntimeError("SkillGPT configuration is not loaded.")
        prompt = format_coaching_prompt(self.sg_cfg, task=task, skill=skill, user_input=user_input)
        return self.generate_text(prompt, max_tokens=max_tokens)
