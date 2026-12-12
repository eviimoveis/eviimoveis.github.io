"""Orquestra um projeto: análise -> escolha da modalidade -> construção -> pacote web."""
from __future__ import annotations

import json
import shutil
import time
import traceback
from pathlib import Path

from . import ingest, quality
from .hardware import detect
from .log import Logger

VIEWER_DIR = Path(__file__).resolve().parent.parent / "viewer"


def read_json(p: Path, default=None):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(p: Path, obj):
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    tmp.replace(p)


class Status:
    def __init__(self, proj: Path):
        self.path = proj / "status.json"

    def set(self, **kw):
        st = read_json(self.path, {}) or {}
        st.update(kw, updated=time.time())
        write_json(self.path, st)


def uploads(proj: Path) -> list[Path]:
    d = proj / "uploads"
    return sorted(p for p in d.iterdir() if p.is_file()) if d.exists() else []


def analyze_project(proj: Path) -> dict:
    rep = quality.analyze(uploads(proj))
    pub = quality.public(rep)
    write_json(proj / "analysis.json", pub)
    return pub


def package_viewer(out: Path, mode: int):
    """Copia o visualizador para dentro do tour (pasta autocontida, incorporável)."""
    for f in ("index.html", "style.css", "viewer.js", {1: "photo.js", 2: "pano.js", 3: "splat.js"}[mode]):
        shutil.copy2(VIEWER_DIR / f, out / f)
    vend = out / "vendor"
    vend.mkdir(exist_ok=True)
    for f in ("three.module.min.js", "three.core.min.js", "gsap.min.js"):
        shutil.copy2(VIEWER_DIR / "vendor" / f, vend / f)
    if mode == 3:
        shutil.copy2(VIEWER_DIR / "vendor" / "spark.module.js", vend / "spark.module.js")
        shutil.copytree(VIEWER_DIR / "vendor" / "addons", vend / "addons", dirs_exist_ok=True)


def build_project(proj: Path, mode: int | str = "auto", quality_level: str = "auto") -> dict:
    st = Status(proj)
    log = Logger(proj / "build.log", progress_cb=lambda stage, f: st.set(stage=stage, progress=round(f, 3)))
    (proj / "build.log").write_text("", encoding="utf-8")
    meta = read_json(proj / "project.json", {}) or {}
    t0 = time.time()
    st.set(state="running", stage="analyze", progress=0.0, error=None, started=t0)
    try:
        hw = detect()
        log.info(f"Hardware: {hw.device} ({hw.device_name}), backend {hw.backend}, {hw.cpu_threads} threads, {hw.ram_gb} GB RAM")
        an_full = quality.analyze(uploads(proj), log)
        an = quality.public(an_full)
        write_json(proj / "analysis.json", an)
        cls = an_full["_classified"]
        chosen = an["recommended"] if mode in ("auto", None, 0) else int(mode)
        if chosen is None:
            raise RuntimeError("Nenhum arquivo de imagem ou vídeo utilizável foi enviado.")
        if not an["modes"][str(chosen)]["viable"] and chosen != 3:
            raise RuntimeError(f"Modalidade {chosen} inviável: {an['modes'][str(chosen)]['reason']}")
        log.info(f"Modalidade: {chosen} — {quality.MODE_NAMES[chosen]}")
        out = proj / "tour"
        if out.exists():
            shutil.rmtree(out)
        out.mkdir()
        work = proj / "work"
        titles = meta.get("titles", {})
        report: dict = {"requested_mode": mode, "hardware": hw.to_dict()}

        if chosen == 3:
            from .modes import splat3d

            frames = work / "frames"
            if frames.exists():
                shutil.rmtree(frames)
            imgs = []
            if cls["videos"]:
                st.set(stage="frames")
                imgs += ingest.extract_frames(cls["videos"], frames, log)
            if cls["photos"]:
                imgs += ingest.prepare_photos(cls["photos"], frames)
            r3 = splat3d.build(frames, work, out, hw, log, sequential=bool(cls["videos"]),
                               quality=quality_level)
            report["mode3"] = r3
            if r3.get("ok"):
                final = 3
            else:
                # reserva honesta: tour fotográfico com as imagens reais
                log.info(f"Reconstrução 3D recusada: {r3.get('reason', '').rstrip('.')}. Gerando tour fotográfico como alternativa.")
                from .modes import photo

                src = cls["photos"] or _pick_frames(imgs, 16)
                shutil.rmtree(out)
                out.mkdir()
                report["mode1"] = photo.build(src, out, log, titles=titles)
                report["fallback"] = r3.get("reason")
                final = 1
        elif chosen == 2:
            from .modes import pano

            report["mode2"] = pano.build(cls["panoramas"], out, log, titles=titles)
            final = 2
        else:
            from .modes import photo

            report["mode1"] = photo.build(cls["photos"], out, log, titles=titles)
            final = 1

        tour = read_json(out / "tour.json")
        tour["title"] = meta.get("name", "")
        write_json(out / "tour.json", tour)
        package_viewer(out, final)
        size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
        report.update({"mode": final, "mode_name": quality.MODE_NAMES[final], "seconds": round(time.time() - t0, 1),
                       "package_mb": round(size / 1e6, 2)})
        write_json(proj / "report.json", report)
        log.info(f"Concluído: {quality.MODE_NAMES[final]} em {report['seconds']}s, pacote {report['package_mb']} MB")
        st.set(state="done", stage="done", progress=1.0, mode=final, finished=time.time())
        return report
    except Exception as e:  # noqa: BLE001
        log.info("ERRO: " + "".join(traceback.format_exception_only(type(e), e)).strip())
        (proj / "error.txt").write_text(traceback.format_exc(), encoding="utf-8")
        st.set(state="error", error=str(e), finished=time.time())
        raise


def _pick_frames(frames: list[Path], k: int) -> list[Path]:
    if len(frames) <= k:
        return frames
    step = len(frames) / k
    return [frames[int(i * step)] for i in range(k)]
