"""Detecção automática de hardware.

Escolhe o melhor backend disponível sem depender de uma placa específica:
  1. NVIDIA (CUDA) + gsplat  -> rasterizador CUDA (mais rápido)
  2. Qualquer GPU suportada pelo PyTorch (CUDA sem gsplat, Apple MPS, AMD ROCm)
     -> rasterizador próprio em PyTorch
  3. CPU -> mesmo rasterizador PyTorch, em resolução reduzida
"""
from __future__ import annotations

import os
import platform
from dataclasses import asdict, dataclass


@dataclass
class HardwareInfo:
    device: str            # "cuda" | "mps" | "cpu"
    device_name: str
    backend: str           # "gsplat-cuda" | "torch"
    cpu_threads: int
    ram_gb: float
    vram_gb: float | None
    profile: str           # "gpu" | "cpu" — define resolução/iterações padrão

    def to_dict(self) -> dict:
        return asdict(self)


def _ram_gb() -> float:
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemTotal"):
                    return round(int(line.split()[1]) / 1024 / 1024, 1)
    except OSError:
        pass
    try:
        import psutil  # type: ignore

        return round(psutil.virtual_memory().total / 1024**3, 1)
    except Exception:
        return 0.0


def detect(force_cpu: bool | None = None) -> HardwareInfo:
    if force_cpu is None:
        force_cpu = os.environ.get("TOUR3D_FORCE_CPU") == "1"
    import torch

    threads = os.cpu_count() or 1
    ram = _ram_gb()
    if not force_cpu and torch.cuda.is_available():
        name = torch.cuda.get_device_name(0)
        vram = round(torch.cuda.get_device_properties(0).total_memory / 1024**3, 1)
        backend = "torch"
        try:
            import gsplat  # noqa: F401
            from gsplat.cuda._backend import _C  # type: ignore

            if _C is not None:
                backend = "gsplat-cuda"
        except Exception:
            pass
        return HardwareInfo("cuda", name, backend, threads, ram, vram, "gpu")
    if not force_cpu and getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return HardwareInfo("mps", "Apple Silicon (Metal)", "torch", threads, ram, None, "gpu")
    return HardwareInfo("cpu", platform.processor() or platform.machine(), "torch", threads, ram, None, "cpu")


if __name__ == "__main__":
    import json

    print(json.dumps(detect().to_dict(), indent=2, ensure_ascii=False))
