"""Limpeza, alinhamento e exportação do modelo 3D.

- Remove gaussianas transparentes, gigantes, nunca vistas por nenhuma câmera
  ou fora da região efetivamente capturada (nada fora do que foi fotografado).
- Alinha a cena: "para cima" = média do vetor up das câmeras; piso e teto
  estimados pela distribuição de altura dos pontos.
- Gera .ply (padrão 3DGS, abre no SuperSplat/Blender) e .splat (compacto, web).
- Gera pontos de navegação a partir das posições REAIS das câmeras.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from .raster import C0


def _rot_to_quat(R: np.ndarray) -> np.ndarray:
    m = R
    t = np.trace(m)
    if t > 0:
        s = np.sqrt(t + 1.0) * 2
        q = [0.25 * s, (m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = np.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q = [(m[2, 1] - m[1, 2]) / s, 0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s]
    elif m[1, 1] > m[2, 2]:
        s = np.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q = [(m[0, 2] - m[2, 0]) / s, (m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s]
    else:
        s = np.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q = [(m[1, 0] - m[0, 1]) / s, (m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s]
    return np.array(q)


def _quat_mul(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    w1, x1, y1, z1 = a[..., 0], a[..., 1], a[..., 2], a[..., 3]
    w2, x2, y2, z2 = b[..., 0], b[..., 1], b[..., 2], b[..., 3]
    return np.stack([
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
    ], -1)


def camera_frames(views) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Centros, direções de visada e vetores 'up' das câmeras no mundo."""
    C, D, U = [], [], []
    for v in views:
        w2c = v["w2c"]
        R, t = w2c[:3, :3], w2c[:3, 3]
        C.append(-R.T @ t)
        D.append(R.T @ np.array([0, 0, 1.0]))
        U.append(R.T @ np.array([0, -1.0, 0]))  # COLMAP: y para baixo
    return np.array(C), np.array(D), np.array(U)


def alignment(views, pts) -> dict:
    """Transformação de similaridade que leva a cena para: Y para cima, piso em y=0,
    escala ~ metros assumindo altura média da câmera de 1,5 m (aproximação)."""
    C, D, U = camera_frames(views)
    up = U.mean(0)
    up /= np.linalg.norm(up)
    fwd = D.mean(0) - up * (D.mean(0) @ up)
    if np.linalg.norm(fwd) < 1e-6:
        fwd = np.cross(up, [1, 0, 0])
    fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, up)
    # linhas = eixos destino (x=right, y=up, z=-fwd) -> convenção three.js
    R = np.stack([right, up, -fwd])
    h_pts = pts @ up
    h_cam = C @ up
    floor = np.percentile(h_pts[h_pts < np.median(h_cam)], 3) if (h_pts < np.median(h_cam)).sum() > 20 else h_pts.min()
    cam_h = float(np.median(h_cam) - floor)
    s = 1.5 / cam_h if cam_h > 1e-6 else 1.0
    center = C.mean(0)
    t = -s * (R @ center)
    t[1] = -s * floor  # piso em y = 0
    # recalcula translação horizontal: centro das câmeras em x=z=0
    return {"R": R, "s": s, "t": t, "cam_height_raw": cam_h}


def apply_alignment(A, x):
    return A["s"] * (x @ A["R"].T) + A["t"]


def clean(params: dict, views, A: dict, log) -> dict:
    means = params["means"]
    op = 1 / (1 + np.exp(-params["opac"]))
    sc = np.exp(params["log_scales"])
    C, _, _ = camera_frames(views)
    n0 = len(means)
    keep = op > 0.05
    keep &= params["seen"] > 0
    # região capturada: caixa das câmeras expandida pelo alcance típico de visão
    rad = np.linalg.norm(C - C.mean(0), axis=1)
    reach = max(np.percentile(rad, 90), 1e-6) * 2.5
    dmin = np.min(np.linalg.norm(means[:, None, :] - C[None, ::max(1, len(C) // 64), :], axis=2), axis=1)
    keep &= dmin < reach
    keep &= sc.max(1) < reach * 0.25
    out = {k: v[keep] for k, v in params.items()}
    log.info(f"Limpeza: {n0} -> {int(keep.sum())} gaussianas (removidas transparentes, nunca vistas, "
             f"gigantes ou fora da área capturada)")
    return out


def transform_params(p: dict, A: dict) -> dict:
    q_align = _rot_to_quat(A["R"])
    q = p["quats"] / np.linalg.norm(p["quats"], axis=1, keepdims=True)
    return {
        "means": apply_alignment(A, p["means"]).astype(np.float32),
        "quats": _quat_mul(np.broadcast_to(q_align, q.shape), q).astype(np.float32),
        "log_scales": (p["log_scales"] + np.log(A["s"])).astype(np.float32),
        "opac": p["opac"].astype(np.float32),
        "f_dc": p["f_dc"].astype(np.float32),
    }


def write_ply(p: dict, path: Path):
    n = len(p["means"])
    fields = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
              "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]
    data = np.concatenate([p["means"], np.zeros((n, 3)), p["f_dc"], p["opac"][:, None],
                           p["log_scales"], p["quats"]], 1).astype("<f4")
    header = "ply\nformat binary_little_endian 1.0\nelement vertex %d\n" % n
    header += "".join(f"property float {f}\n" for f in fields) + "end_header\n"
    with open(path, "wb") as f:
        f.write(header.encode())
        f.write(data.tobytes())


def write_splat(p: dict, path: Path):
    """Formato .splat (32 bytes/gaussiana): ~8x menor que o PLY."""
    sc = np.exp(p["log_scales"])
    op = 1 / (1 + np.exp(-p["opac"]))
    order = np.argsort(-(sc.prod(1) * op))
    rgb = np.clip(0.5 + C0 * p["f_dc"], 0, 1)
    q = p["quats"] / np.linalg.norm(p["quats"], axis=1, keepdims=True)
    buf = np.zeros(len(order), dtype=[("pos", "<f4", 3), ("scale", "<f4", 3), ("rgba", "u1", 4), ("rot", "u1", 4)])
    buf["pos"] = p["means"][order]
    buf["scale"] = sc[order]
    buf["rgba"][:, :3] = (rgb[order] * 255).round()
    buf["rgba"][:, 3] = (op[order] * 255).round()
    buf["rot"] = np.clip(q[order] * 128 + 128, 0, 255).round()
    path.write_bytes(buf.tobytes())


def nav_nodes(views, A: dict, min_dist: float = 0.6) -> list[dict]:
    """Pontos de navegação = posições reais das fotos, espaçadas >= min_dist (m)."""
    C, D, _ = camera_frames(views)
    Ca = apply_alignment(A, C)
    Da = D @ A["R"].T
    nodes: list[dict] = []
    for i in np.argsort([v["name"] for v in views]):
        c = Ca[i]
        if all(np.linalg.norm(c[[0, 2]] - np.array(n["pos"])[[0, 2]]) >= min_dist for n in nodes):
            d = Da[i]
            nodes.append({"id": f"n{len(nodes)}", "pos": [round(float(x), 3) for x in c],
                          "yaw": round(float(np.arctan2(-d[0], -d[2])), 4), "photo": views[i]["name"]})
    # agrupa em "ambientes" por proximidade (ligação simples, limiar 2,5 m)
    room = list(range(len(nodes)))

    def find(a):
        while room[a] != a:
            room[a] = room[room[a]]
            a = room[a]
        return a

    for i in range(len(nodes)):
        for j in range(i + 1, len(nodes)):
            if np.linalg.norm(np.array(nodes[i]["pos"]) - np.array(nodes[j]["pos"])) < 2.5:
                room[find(i)] = find(j)
    labels = {}
    for i, n in enumerate(nodes):
        r = find(i)
        labels.setdefault(r, len(labels))
        n["room"] = labels[r]
    return nodes


def scene_bounds(p: dict) -> dict:
    m = p["means"]
    lo = np.percentile(m, 2, axis=0)
    hi = np.percentile(m, 98, axis=0)
    ceiling = float(np.percentile(m[:, 1], 97))
    return {"min": lo.round(3).tolist(), "max": hi.round(3).tolist(), "floor": 0.0, "ceiling": round(ceiling, 3)}


def write_json(obj, path: Path):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
