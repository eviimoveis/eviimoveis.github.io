from __future__ import annotations

import sys
import time
from pathlib import Path


class Logger:
    """Log simples: grava em arquivo (lido pela interface) e na saída padrão."""

    def __init__(self, path: Path | None = None, progress_cb=None):
        self.path = path
        self.progress_cb = progress_cb
        self.t0 = time.time()

    def info(self, msg: str) -> None:
        line = f"[{time.time() - self.t0:7.1f}s] {msg}"
        print(line, file=sys.stderr, flush=True)
        if self.path:
            with open(self.path, "a", encoding="utf-8") as f:
                f.write(line + "\n")

    def progress(self, stage: str, frac: float) -> None:
        if self.progress_cb:
            self.progress_cb(stage, max(0.0, min(1.0, frac)))
