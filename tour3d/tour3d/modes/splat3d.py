"""Modo 3 — Tour 3D real (fotogrametria + Gaussian Splatting)."""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
from PIL import Image

from ..hardware import HardwareInfo
from ..log import Logger
from ..sfm import load_scene, run_sfm
from ..splat import export as ex
from ..splat.train import PRESETS, Trainer

# limites mínimos de qualidade para aceitar o resultado como "3D real"
MIN_REGISTERED = 20
MIN_REGISTERED_RATIO = 0.6
MIN_PSNR_TEST = 17.0


def build(frames_dir: Path, work: Path, out: Path, hw: HardwareInfo, log: Logger, *,
          sequential: bool, quality: str = "auto", progress=None) -> dict:
    t0 = time.time()
    import torch

    torch.set_num_threads(max(1, hw.cpu_threads))
    preset = dict(PRESETS["gpu" if (quality == "high" or (quality == "auto" and hw.profile == "gpu")) else "cpu"])
    report: dict = {"mode": 3, "hardware": hw.to_dict(), "preset": preset}

    log.progress("sfm", 0.0)
    sfm = run_sfm(frames_dir, work / "sfm", sequential, log)
    report["sfm"] = {k: v for k, v in sfm.items() if k not in ("registered_names", "undistorted_dir")}
    if not sfm["ok"] or sfm["registered"] < MIN_REGISTERED or sfm["registered_ratio"] < MIN_REGISTERED_RATIO:
        report["ok"] = False
        report["reason"] = sfm.get("reason") or (
            f"Somente {sfm['registered']} de {sfm['total']} imagens puderam ser posicionadas em 3D "
            f"(mínimo {MIN_REGISTERED} e {int(MIN_REGISTERED_RATIO * 100)}%).")
        report["recapture"] = [
            "Grave um vídeo contínuo andando devagar, sem cortes, passando por todos os cômodos.",
            "Mantenha sobreposição: cada parte do ambiente deve aparecer em várias imagens seguidas.",
            "Evite apontar só para paredes lisas; inclua cantos, portas, janelas e o piso.",
        ]
        return report
    log.progress("sfm", 1.0)

    views, pts, cols = load_scene(Path(sfm["undistorted_dir"]), preset["width"])
    C, _, _ = ex.camera_frames(views)
    scene_scale = float(np.linalg.norm(C - C.mean(0), axis=1).max() * 1.1)
    log.info(f"Treino: {len(views)} vistas a {views[0]['image'].shape[1]}x{views[0]['image'].shape[0]} px, "
             f"{len(pts)} pontos iniciais, backend {hw.backend} ({hw.device}), {preset['iters']} iterações")
    tr = Trainer(views, pts, cols, hw, log, preset, scene_scale)
    stats = tr.train(progress=lambda f: log.progress("train", f))
    report["train"] = stats
    log.info(f"Treino concluído: PSNR em vistas não usadas no treino = {stats.get('psnr_test')} dB")

    # comparação lado a lado (foto real x render) para as vistas de teste
    out.mkdir(parents=True, exist_ok=True)
    qa = out / "qa"
    qa.mkdir(exist_ok=True)
    for i in tr.test_idx[:4]:
        real = (tr.views[i]["gt"].cpu().numpy() * 255).astype(np.uint8)
        Image.fromarray(np.concatenate([real, tr.render_view(i)], 1)).save(qa / f"compare_{tr.views[i]['name']}")

    raw = tr.export_arrays()
    A = ex.alignment(views, pts)
    cleaned = ex.clean(raw, views, A, log)
    p = ex.transform_params(cleaned, A)
    ex.write_ply(p, work / "scene.ply")
    ex.write_splat(p, out / "scene.splat")
    nodes = ex.nav_nodes(views, A)
    bounds = ex.scene_bounds(p)
    # miniaturas das fotos reais para os pontos de navegação
    thumbs = out / "thumbs"
    thumbs.mkdir(exist_ok=True)
    for n in nodes:
        im = Image.open(Path(sfm["undistorted_dir"]) / "images" / n["photo"]).convert("RGB")
        im.thumbnail((320, 320))
        name = Path(n["photo"]).stem + ".jpg"
        im.save(thumbs / name, quality=80)
        n["thumb"] = f"thumbs/{name}"
    psnr = stats.get("psnr_test")
    report.update({
        "ok": True,
        "quality_ok": psnr is None or psnr >= MIN_PSNR_TEST,
        "gaussians_final": int(len(p["means"])),
        "splat_mb": round((out / "scene.splat").stat().st_size / 1e6, 2),
        "ply_mb": round((work / "scene.ply").stat().st_size / 1e6, 2),
        "nodes": len(nodes),
        "rooms": len({n["room"] for n in nodes}),
        "scale_note": "Escala aproximada: assume câmera a ~1,5 m do piso.",
        "total_seconds": round(time.time() - t0, 1),
    })
    if not report["quality_ok"]:
        report["warning"] = (f"Fidelidade baixa (PSNR {psnr} dB < {MIN_PSNR_TEST}). "
                             "Recomenda-se nova captura com mais imagens e boa iluminação.")
    tour = {
        "version": 1, "mode": 3, "label": "Tour 3D (reconstrução real por Gaussian Splatting)",
        "scene": "scene.splat", "eye_height": 1.5, "bounds": bounds, "nodes": nodes,
        "quality": {"psnr_test": psnr, "registered": sfm["registered"], "total": sfm["total"]},
    }
    ex.write_json(tour, out / "tour.json")
    log.progress("done", 1.0)
    return report
