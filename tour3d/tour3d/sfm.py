"""Fotogrametria (Structure-from-Motion) com COLMAP via pycolmap.

Recupera a posição/orientação real de cada foto e uma nuvem de pontos esparsa.
Nada é inventado: imagens que o COLMAP não consegue registrar ficam de fora e
são reportadas.
"""
from __future__ import annotations

import shutil
import time
from pathlib import Path

import numpy as np
import pycolmap

from .log import Logger


def run_sfm(image_dir: Path, work_dir: Path, sequential: bool, log: Logger, num_threads: int = -1) -> dict:
    t0 = time.time()
    work_dir.mkdir(parents=True, exist_ok=True)
    db = work_dir / "database.db"
    if db.exists():
        db.unlink()
    sparse = work_dir / "sparse"
    if sparse.exists():
        shutil.rmtree(sparse)
    sparse.mkdir()

    names = sorted(p.name for p in image_dir.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    log.info(f"SfM: {len(names)} imagens, extraindo pontos-chave (SIFT)…")
    ext = pycolmap.FeatureExtractionOptions()
    ext.num_threads = num_threads
    ext.sift.max_num_features = 8192
    # Superfícies lisas (paredes brancas) têm pouca textura: aumenta sensibilidade.
    ext.sift.peak_threshold = 0.004
    reader = pycolmap.ImageReaderOptions()
    reader.camera_model = "OPENCV"
    pycolmap.extract_features(
        db, image_dir, image_names=names, camera_mode=pycolmap.CameraMode.SINGLE,
        reader_options=reader, extraction_options=ext, device=pycolmap.Device.auto,
    )
    t1 = time.time()
    log.info(f"SfM: extração concluída em {t1 - t0:.0f}s. Correspondência de imagens…")
    if sequential and len(names) > 120:
        pairing = pycolmap.SequentialPairingOptions()
        pairing.overlap = 20
        pairing.quadratic_overlap = True
        pycolmap.match_sequential(db, pairing_options=pairing)
    else:
        pycolmap.match_exhaustive(db)
    t2 = time.time()
    log.info(f"SfM: correspondência concluída em {t2 - t1:.0f}s. Reconstrução global (GLOMAP)…")

    # 1º: mapeamento global (mais robusto em interiores); 2º: incremental se registrar pouco.
    models: dict = {}
    method = "global"
    try:
        (sparse / "global").mkdir()
        models = {f"global/{k}": v for k, v in pycolmap.global_mapping(db, image_dir, sparse / "global").items()}
    except Exception as e:  # noqa: BLE001
        log.info(f"SfM: mapeamento global falhou ({e}); usando incremental.")
    best_reg = max((m.num_reg_images() for m in models.values()), default=0)
    if best_reg < 0.85 * len(names):
        log.info(f"SfM: global registrou {best_reg}/{len(names)}; tentando também o incremental…")
        opts = pycolmap.IncrementalPipelineOptions()
        opts.num_threads = num_threads
        opts.min_model_size = 5
        opts.random_seed = 0
        (sparse / "incremental").mkdir()
        inc = pycolmap.incremental_mapping(db, image_dir, sparse / "incremental", options=opts)
        inc_best = max((m.num_reg_images() for m in inc.values()), default=0)
        if inc_best > best_reg:
            models, method = {f"incremental/{k}": v for k, v in inc.items()}, "incremental"
    t3 = time.time()
    if not models:
        return {"ok": False, "registered": 0, "total": len(names), "seconds": round(t3 - t0, 1),
                "reason": "O COLMAP não conseguiu encaixar as imagens entre si (pouca sobreposição ou textura)."}

    best_id = max(models, key=lambda k: models[k].num_reg_images())
    rec = models[best_id]
    reg = rec.num_reg_images()
    metrics = {
        "ok": True,
        "registered": int(reg),
        "total": len(names),
        "registered_ratio": round(reg / max(1, len(names)), 3),
        "num_models": len(models),
        "method": method,
        "points3d": int(rec.num_points3D()),
        "mean_reprojection_error": round(float(rec.compute_mean_reprojection_error()), 3),
        "mean_track_length": round(float(rec.compute_mean_track_length()), 2),
        "registered_names": sorted(img.name for img in rec.images.values() if img.has_pose),
        "seconds": round(t3 - t0, 1),
        "seconds_detail": {"features": round(t1 - t0, 1), "matching": round(t2 - t1, 1), "mapping": round(t3 - t2, 1)},
    }
    model_dir = sparse / str(best_id)
    log.info(f"SfM: {reg}/{len(names)} imagens registradas, {metrics['points3d']} pontos 3D, "
             f"erro médio {metrics['mean_reprojection_error']} px ({metrics['seconds']}s).")

    # Remove distorção da lente -> câmeras PINHOLE para o treino.
    und = work_dir / "undistorted"
    if und.exists():
        shutil.rmtree(und)
    pycolmap.undistort_images(und, model_dir, image_dir, output_type="COLMAP")
    metrics["undistorted_dir"] = str(und)
    return metrics


def load_scene(und_dir: Path, max_width: int):
    """Carrega câmeras, imagens (reduzidas) e pontos da reconstrução sem distorção."""
    from PIL import Image

    rec = pycolmap.Reconstruction(str(und_dir / "sparse"))
    views = []
    for img in sorted(rec.images.values(), key=lambda i: i.name):
        if not img.has_pose:
            continue
        cam = rec.cameras[img.camera_id]
        fx, fy, cx, cy = _pinhole(cam)
        pil = Image.open(und_dir / "images" / img.name).convert("RGB")
        s = min(1.0, max_width / pil.width)
        w, h = int(round(pil.width * s)), int(round(pil.height * s))
        if s < 1:
            pil = pil.resize((w, h), Image.LANCZOS)
        T = np.eye(4)
        T[:3, :4] = img.cam_from_world().matrix()
        views.append({
            "name": img.name,
            "image": np.asarray(pil, dtype=np.float32) / 255.0,
            "K": np.array([[fx * s, 0, cx * s], [0, fy * s, cy * s], [0, 0, 1]], dtype=np.float32),
            "w2c": T.astype(np.float32),
        })
    pts = np.array([p.xyz for p in rec.points3D.values()], dtype=np.float32)
    cols = np.array([p.color for p in rec.points3D.values()], dtype=np.float32) / 255.0
    return views, pts, cols


def _pinhole(cam):
    p = cam.params
    m = cam.model.name if hasattr(cam.model, "name") else str(cam.model)
    if "SIMPLE" in m:
        return p[0], p[0], p[1], p[2]
    return p[0], p[1], p[2], p[3]
