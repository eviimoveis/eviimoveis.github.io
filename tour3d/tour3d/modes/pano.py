"""Modo 2 — Tour panorâmico 360°.

Cada panorama equiretangular vira uma esfera navegável. Gera duas resoluções
(prévia leve para abrir rápido + alta). Ligações automáticas são sugeridas
quando dois panoramas compartilham conteúdo (correspondências verificadas);
a direção do ponto é a longitude média desse conteúdo. Ligações podem ser
editadas no editor do painel.
"""
from __future__ import annotations

import math
import time
from pathlib import Path

import cv2
import numpy as np

from .. import ingest
from ..quality import features, match
from ..splat.export import write_json

MIN_INLIERS = 25


def _yaw_pitch(pts: np.ndarray, w: int, h: int) -> tuple[float, float]:
    lon = (pts[:, 0] / w - 0.5) * 2 * math.pi
    lat = (0.5 - pts[:, 1] / h) * math.pi
    # média circular da longitude
    yaw = math.atan2(np.sin(lon).mean(), np.cos(lon).mean())
    return yaw, float(np.median(lat))


def build(panos: list[Path], out: Path, log, *, titles: dict | None = None) -> dict:
    t0 = time.time()
    (out / "pano").mkdir(parents=True, exist_ok=True)
    nodes, feats = [], []
    for i, p in enumerate(panos):
        im = ingest.open_image(p)
        hi = im.resize((min(im.width, 6144), min(im.width, 6144) // 2))
        lo = im.resize((1024, 512))
        hn, ln = f"pano/{i:03d}.jpg", f"pano/{i:03d}_preview.jpg"
        hi.save(out / hn, quality=85, optimize=True, progressive=True)
        lo.save(out / ln, quality=75)
        g = cv2.cvtColor(np.asarray(im.resize((2048, 1024))), cv2.COLOR_RGB2GRAY)
        # ignora polos (muito distorcidos)
        g[:150] = 0
        g[-150:] = 0
        feats.append(features(g, 4000))
        title = (titles or {}).get(p.name) or p.stem.replace("_", " ").replace("-", " ").strip().capitalize()
        nodes.append({"id": f"s{i}", "image": hn, "preview": ln, "title": title, "source": p.name,
                      "yaw0": 0.0, "links": []})
        log.info(f"Panorama {i + 1}/{len(panos)}: {p.name} ({im.width}x{im.height})")
        log.progress("panos", (i + 1) / len(panos))
    n_links = 0
    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            r = match(feats[i], feats[j])
            if r["inliers"] < MIN_INLIERS:
                continue
            yi, pi = _yaw_pitch(r["a"], 2048, 1024)
            yj, pj = _yaw_pitch(r["b"], 2048, 1024)
            nodes[i]["links"].append({"to": nodes[j]["id"], "yaw": round(yi, 4), "pitch": -0.25, "auto": True, "matches": r["inliers"]})
            nodes[j]["links"].append({"to": nodes[i]["id"], "yaw": round(yj, 4), "pitch": -0.25, "auto": True, "matches": r["inliers"]})
            n_links += 1
    tour = {"version": 1, "mode": 2, "label": "Tour panorâmico 360° — fotos 360° reais",
            "nodes": nodes, "start": nodes[0]["id"] if nodes else None}
    write_json(tour, out / "tour.json")
    rep = {"mode": 2, "ok": True, "panoramas": len(nodes), "links_auto": n_links,
           "total_seconds": round(time.time() - t0, 1)}
    if len(nodes) > 1 and n_links == 0:
        rep["warning"] = ("Nenhuma ligação automática encontrada (panoramas sem conteúdo em comum). "
                          "Adicione os pontos de navegação no editor ou use a lista de ambientes.")
    log.info(f"Tour 360°: {len(nodes)} panoramas, {n_links} ligações automáticas ({rep['total_seconds']}s)")
    return rep
