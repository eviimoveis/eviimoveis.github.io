"""Análise de qualidade do material e escolha automática da modalidade.

Mede, para cada imagem: resolução, nitidez (variância do Laplaciano),
exposição (pixels estourados/escuros) e textura (pontos-chave SIFT). Mede
também a sobreposição entre imagens (correspondências geometricamente
verificadas). Com isso decide quais modalidades são viáveis e, quando o
material é insuficiente, diz exatamente o que recapturar.
"""
from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

from . import ingest

MODE_NAMES = {1: "Tour fotográfico", 2: "Tour panorâmico 360°", 3: "Tour 3D real"}
MIN_IMAGES_3D = 30


def _gray(path: Path, max_side=1024) -> np.ndarray:
    im = ingest.open_image(path)
    im.thumbnail((max_side, max_side))
    return cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2GRAY)


_SIFT = None


def features(gray: np.ndarray, n=2000):
    global _SIFT
    if _SIFT is None:
        _SIFT = cv2.SIFT_create(nfeatures=n)
    kp, des = _SIFT.detectAndCompute(gray, None)
    pts = np.array([k.pt for k in kp], dtype=np.float32) if kp else np.zeros((0, 2), np.float32)
    return pts, des


def match(fa, fb, ratio=0.75) -> dict:
    """Correspondências verificadas por geometria epipolar (RANSAC)."""
    (pa, da), (pb, db) = fa, fb
    if da is None or db is None or len(pa) < 8 or len(pb) < 8:
        return {"inliers": 0}
    knn = cv2.BFMatcher(cv2.NORM_L2).knnMatch(da, db, k=2)
    good = [m for m, n in (x for x in knn if len(x) == 2) if m.distance < ratio * n.distance]
    if len(good) < 12:
        return {"inliers": len(good) // 3}
    A = pa[[m.queryIdx for m in good]]
    B = pb[[m.trainIdx for m in good]]
    F, mask = cv2.findFundamentalMat(A, B, cv2.FM_RANSAC, 2.0, 0.999)
    if mask is None:
        return {"inliers": 0}
    m = mask.ravel().astype(bool)
    return {"inliers": int(m.sum()), "a": A[m], "b": B[m]}


def image_metrics(path: Path) -> dict:
    g = _gray(path)
    full = ingest.open_image(path)
    w, h = full.size
    lap = ingest.sharpness(g)
    pts, des = features(g)
    issues = []
    if min(w, h) < 720:
        issues.append("resolução baixa")
    if lap < 35:
        issues.append("possivelmente desfocada/tremida")
    dark = float((g < 15).mean())
    bright = float((g > 250).mean())
    if g.mean() < 50 or dark > 0.25:
        issues.append("escura")
    if bright > 0.08:
        issues.append("áreas estouradas (janelas/luz)")
    if len(pts) < 300:
        issues.append("pouca textura (paredes lisas)")
    return {"file": path.name, "width": w, "height": h, "sharpness": round(lap, 1),
            "mean_brightness": round(float(g.mean()), 1), "dark_frac": round(dark, 3),
            "clipped_frac": round(bright, 3), "keypoints": int(len(pts)), "issues": issues,
            "_feat": (pts, des), "_size": g.shape[::-1]}


def analyze(files: list[Path], log=None) -> dict:
    cls = ingest.classify(files)
    photos, panos, videos = cls["photos"], cls["panoramas"], cls["videos"]
    rep: dict = {
        "counts": {"photos": len(photos), "panoramas": len(panos), "videos": len(videos), "ignored": len(cls["ignored"])},
        "ignored": [p.name for p in cls["ignored"]],
        "images": [], "videos": [], "modes": {}, "recapture": [],
    }
    metrics = [image_metrics(p) for p in photos[:400]]
    rep["images"] = [{k: v for k, v in m.items() if not k.startswith("_")} for m in metrics]
    for v in videos:
        info = ingest.video_info(v)
        info["file"] = v.name
        iss = []
        if info["duration"] < 20:
            iss.append("vídeo curto (< 20 s): cobertura provavelmente insuficiente")
        if (info["height"] or 0) and min(info["width"], info["height"]) < 720:
            iss.append("resolução baixa")
        info["issues"] = iss
        rep["videos"].append(info)

    # sobreposição entre fotos (pares consecutivos + todos os pares se forem poucas)
    n = len(metrics)
    pairs = []
    if 1 < n <= 40:
        pairs = [(i, j) for i in range(n) for j in range(i + 1, n)]
    elif n > 40:
        pairs = [(i, i + 1) for i in range(n - 1)] + [(i, i + 2) for i in range(n - 2)]
    overlaps = {}
    for i, j in pairs:
        overlaps[(i, j)] = match(metrics[i]["_feat"], metrics[j]["_feat"])["inliers"]
    linked = sum(1 for i in range(n) if any(overlaps.get((min(i, j), max(i, j)), 0) >= 30 for j in range(n) if j != i))
    rep["overlap"] = {"pairs_checked": len(pairs), "images_with_overlap": linked,
                      "ratio": round(linked / n, 3) if n else 0.0}

    # ---- decisão por modalidade ----
    m1_ok = n > 0
    rep["modes"][1] = {"name": MODE_NAMES[1], "viable": m1_ok,
                       "reason": f"{n} fotografia(s) comum(ns)." if m1_ok else "Nenhuma fotografia comum enviada."}
    rep["modes"][2] = {"name": MODE_NAMES[2], "viable": len(panos) > 0,
                       "reason": f"{len(panos)} panorama(s) 360° equiretangular(es) detectado(s)." if panos
                       else "Nenhuma imagem 360° (proporção 2:1) encontrada."}
    vid_ok = any(v["duration"] >= 20 for v in rep["videos"])
    photo3d_ok = n >= MIN_IMAGES_3D and rep["overlap"]["ratio"] >= 0.6
    if vid_ok or photo3d_ok:
        r3 = ("Vídeo com duração suficiente." if vid_ok else f"{n} fotos com sobreposição ({int(rep['overlap']['ratio'] * 100)}%).")
        r3 += " Viabilidade final confirmada pela fotogrametria (COLMAP) durante o processamento."
    else:
        r3 = (f"Material insuficiente para reconstrução 3D: são necessárias ≥ {MIN_IMAGES_3D} imagens "
              f"sobrepostas ou um vídeo de percurso (enviadas: {n} fotos, {len(videos)} vídeo(s)).")
        if n:
            r3 += f" Sobreposição detectada: {linked} de {n} fotos compartilham conteúdo com outra foto."
    rep["modes"][3] = {"name": MODE_NAMES[3], "viable": vid_ok or photo3d_ok, "reason": r3}

    if rep["modes"][3]["viable"]:
        rec = 3
    elif panos and len(panos) >= n:
        rec = 2
    elif m1_ok:
        rec = 1
    elif panos:
        rec = 2
    else:
        rec = None
    rep["recommended"] = rec

    # ---- orientações de recaptura ----
    bad = [m for m in rep["images"] if m["issues"]]
    if bad:
        rep["recapture"].append(f"{len(bad)} imagem(ns) com problemas: " +
                                "; ".join(f"{m['file']}: {', '.join(m['issues'])}" for m in bad[:8]))
    if not rep["modes"][3]["viable"]:
        rep["recapture"] += [
            "Para o Tour 3D real: grave um vídeo de 1–3 min por pavimento, andando devagar, celular na altura do peito, sem cortes.",
            "Use sempre a mesma lente (não alterne 0,5x/1x), trave a exposição e acenda todas as luzes.",
            "Passe duas vezes por cada porta (ida e volta) para ligar um cômodo ao outro.",
            "Inclua cantos, rodapés, batentes e janelas — paredes lisas sozinhas não têm pontos de referência.",
        ]
    if any("pouca textura" in m["issues"] for m in rep["images"]):
        rep["recapture"].append("Ambientes muito lisos (paredes brancas/piso uniforme) dificultam a reconstrução: enquadre sempre algum detalhe (porta, janela, pilar, tomada).")
    rep["_metrics"] = metrics
    rep["_classified"] = cls
    return rep


def public(rep: dict) -> dict:
    """Versão serializável (sem dados internos)."""
    out = {k: v for k, v in rep.items() if not k.startswith("_")}
    out["modes"] = {str(k): v for k, v in rep["modes"].items()}
    return out
