"""Estimativa de profundidade monocular (opcional) para o efeito de paralaxe do Modo 1.

Modelo: Depth Anything V2 Small (Apache-2.0), roda localmente na CPU/GPU.
O mapa de profundidade NÃO altera a foto: serve apenas para um deslocamento
sutil (paralaxe) enquanto o usuário move o mouse/celular; em repouso a foto
aparece exatamente como foi capturada.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

MODEL = "depth-anything/Depth-Anything-V2-Small-hf"
_pipe = None


def available() -> bool:
    try:
        import transformers  # noqa: F401

        return True
    except ImportError:
        return False


def estimate(img: Image.Image, out: Path, size: int = 512) -> bool:
    global _pipe
    try:
        if _pipe is None:
            from transformers import pipeline

            import torch

            dev = 0 if torch.cuda.is_available() else -1
            _pipe = pipeline("depth-estimation", model=MODEL, device=dev)
        small = img.copy()
        small.thumbnail((size * 2, size * 2))
        d = np.asarray(_pipe(small)["predicted_depth"].squeeze().cpu().numpy(), dtype=np.float32)
        # saída é disparidade relativa (maior = mais perto); normaliza robustamente
        lo, hi = np.percentile(d, 2), np.percentile(d, 98)
        d = np.clip((d - lo) / max(hi - lo, 1e-6), 0, 1)
        Image.fromarray((d * 255).astype(np.uint8)).resize(small.size, Image.BILINEAR).save(out)
        return True
    except Exception as e:  # sem internet/modelo: segue sem paralaxe
        print(f"[depth] indisponível: {e}")
        return False
