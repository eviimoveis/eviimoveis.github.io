"""Modo 1 — Tour fotográfico.

Usa as fotos originais (apenas redimensionadas/comprimidas para web, sem
retoque). Liga as fotos que compartilham conteúdo real (correspondências
SIFT verificadas por RANSAC) e posiciona o ponto de navegação onde o conteúdo
da outra foto aparece. Fotos sem relação viram ambientes separados,
acessíveis pela lista de ambientes.
"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np

from .. import depth as depthmod
from .. import ingest
from ..quality import features, match
from ..splat.export import write_json

MIN_INLIERS = 30


def build(photos: list[Path], out: Path, log, *, use_depth: bool = True, titles: dict | None = None) -> dict:
    t0 = time.time()
    out.mkdir(parents=True, exist_ok=True)
    (out / "img").mkdir(exist_ok=True)
    (out / "depth").mkdir(exist_ok=True)
    nodes = []
    feats = []
    import cv2

    for i, p in enumerate(photos):
        im = ingest.open_image(p)
        web = im.copy()
        web.thumbnail((2560, 2560))
        name = f"img/{i:03d}.jpg"
        web.save(out / name, quality=86, optimize=True, progressive=True)
        (out / "thumb").mkdir(exist_ok=True)
        th = web.copy()
        th.thumbnail((360, 360))
        th.save(out / f"thumb/{i:03d}.jpg", quality=78)
        small = im.copy()
        small.thumbnail((1024, 1024))
        g = cv2.cvtColor(np.asarray(small), cv2.COLOR_RGB2GRAY)
        feats.append((features(g), small.size))
        node = {"id": f"p{i}", "image": name, "w": web.width, "h": web.height, "title": (titles or {}).get(p.name, ""),
                "source": p.name, "links": [], "thumb": f"thumb/{i:03d}.jpg"}
        if use_depth and depthmod.available():
            dn = f"depth/{i:03d}.png"
            if depthmod.estimate(im, out / dn):
                node["depth"] = dn
        nodes.append(node)
        log.info(f"Foto {i + 1}/{len(photos)}: {p.name} ({web.width}x{web.height})"
                 + (" + profundidade" if "depth" in node else ""))
        log.progress("photos", (i + 1) / len(photos))

    # ligações entre fotos com conteúdo em comum
    n = len(nodes)
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    n_links = 0
    for i in range(n):
        for j in range(i + 1, n):
            r = match(feats[i][0], feats[j][0])
            if r["inliers"] < MIN_INLIERS:
                continue
            parent[find(i)] = find(j)
            (wi, hi), (wj, hj) = feats[i][1], feats[j][1]
            ca = r["a"].mean(0) / [wi, hi]
            cb = r["b"].mean(0) / [wj, hj]
            spread_a = float(np.linalg.norm(r["a"].std(0) / [wi, hi]))
            spread_b = float(np.linalg.norm(r["b"].std(0) / [wj, hj]))
            # zoom da transição: quanto menor a região comum em A, mais "entramos" nela
            nodes[i]["links"].append({"to": nodes[j]["id"], "x": round(float(ca[0]), 4), "y": round(float(ca[1]), 4),
                                      "zoom": round(float(np.clip(0.35 / max(spread_a, 0.05), 1.15, 2.2)), 2),
                                      "matches": r["inliers"]})
            nodes[j]["links"].append({"to": nodes[i]["id"], "x": round(float(cb[0]), 4), "y": round(float(cb[1]), 4),
                                      "zoom": round(float(np.clip(0.35 / max(spread_b, 0.05), 1.15, 2.2)), 2),
                                      "matches": r["inliers"]})
            n_links += 1
    rooms: dict[int, int] = {}
    for i, nd in enumerate(nodes):
        nd["room"] = rooms.setdefault(find(i), len(rooms))
    tour = {
        "version": 1, "mode": 1,
        "label": "Tour fotográfico — fotos reais do imóvel (não é uma reconstrução 3D)",
        "nodes": nodes,
        "rooms": [{"id": r, "name": f"Ambiente {r + 1}"} for r in range(len(rooms))],
        "start": nodes[0]["id"] if nodes else None,
        "parallax": 0.012,
    }
    write_json(tour, out / "tour.json")
    rep = {"mode": 1, "ok": True, "photos": n, "links": n_links, "rooms": len(rooms),
           "depth_maps": sum(1 for nd in nodes if "depth" in nd), "total_seconds": round(time.time() - t0, 1)}
    log.info(f"Tour fotográfico: {n} fotos, {n_links} ligações, {len(rooms)} ambiente(s) em {rep['total_seconds']}s")
    return rep
