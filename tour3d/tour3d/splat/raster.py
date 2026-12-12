"""Rasterizador diferenciável de Gaussian Splatting em PyTorch puro.

Funciona em qualquer dispositivo suportado pelo PyTorch (CPU, CUDA, MPS, ROCm),
sem kernels CUDA próprios. É mais lento que o gsplat, por isso é usado como
reserva universal; quando há NVIDIA + gsplat, `render()` usa o gsplat.

Algoritmo (igual ao 3DGS original, só que vetorizado em tensores):
  1. projeta cada gaussiana (média + covariância 2D via jacobiana da projeção);
  2. ordena por profundidade e gera pares (bloco 8x8, gaussiana);
  3. para cada par avalia a opacidade nos 64 pixels do bloco;
  4. composição alfa "frente-para-trás" com soma cumulativa segmentada por bloco.
"""
from __future__ import annotations

import math

import torch
import torch.nn.functional as F

C0 = 0.28209479177387814  # coeficiente SH de grau 0
TILE = 8


def quat_to_rot(q: torch.Tensor) -> torch.Tensor:
    q = F.normalize(q, dim=-1)
    w, x, y, z = q.unbind(-1)
    return torch.stack([
        1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    ], -1).reshape(q.shape[:-1] + (3, 3))


def project(means, quats, log_scales, K, w2c, W, H):
    """Retorna média 2D, cônica (inversa da cov 2D), raio, profundidade e máscara."""
    R, t = w2c[:3, :3], w2c[:3, 3]
    pc = means @ R.T + t
    z = pc[:, 2]
    fx, fy, cx, cy = K[0, 0], K[1, 1], K[0, 2], K[1, 2]
    zc = z.clamp(min=1e-3)
    # limita x/z e y/z como no 3DGS (estabilidade de gaussianas fora da tela)
    limx = 1.3 * (0.5 * W / fx)
    limy = 1.3 * (0.5 * H / fy)
    tx = (pc[:, 0] / zc).clamp(-limx, limx) * zc
    ty = (pc[:, 1] / zc).clamp(-limy, limy) * zc
    zero = torch.zeros_like(zc)
    J = torch.stack([
        torch.stack([fx / zc, zero, -fx * tx / zc**2], -1),
        torch.stack([zero, fy / zc, -fy * ty / zc**2], -1),
    ], -2)  # [N,2,3]
    Rq = quat_to_rot(quats)
    M = Rq * torch.exp(log_scales)[:, None, :]
    cov3 = M @ M.transpose(1, 2)
    T = J @ R
    cov2 = T @ cov3 @ T.transpose(1, 2)
    a = cov2[:, 0, 0] + 0.3
    b = cov2[:, 0, 1]
    c = cov2[:, 1, 1] + 0.3
    det = (a * c - b * b).clamp(min=1e-10)
    conic = torch.stack([c / det, -b / det, a / det], -1)
    mid = 0.5 * (a + c)
    lam = mid + torch.sqrt((mid * mid - det).clamp(min=0.1))
    radius = torch.ceil(3.0 * torch.sqrt(lam))
    mx = fx * pc[:, 0] / zc + cx
    my = fy * pc[:, 1] / zc + cy
    means2d = torch.stack([mx, my], -1)
    visible = (z > 0.05) & (mx + radius > 0) & (mx - radius < W) & (my + radius > 0) & (my - radius < H)
    return means2d, conic, radius, z, visible


def render_torch(means, quats, log_scales, opac_logit, colors, K, w2c, W, H, bg):
    """Renderiza uma vista. Retorna (imagem [H,W,3], alfa [H,W], info)."""
    dev = means.device
    means2d, conic, radius, depth, visible = project(means, quats, log_scales, K, w2c, W, H)
    vis_idx = torch.nonzero(visible, as_tuple=False).squeeze(1)
    info = {"means2d": means2d, "visible": visible, "radius": radius}
    if vis_idx.numel() == 0:
        img = bg.expand(H, W, 3).clone()
        return img, torch.zeros(H, W, device=dev), info

    order = torch.argsort(depth[vis_idx].detach())
    gidx = vis_idx[order]                        # índices globais em ordem de profundidade
    m2 = means2d[gidx]
    con = conic[gidx]
    op = torch.sigmoid(opac_logit[gidx])
    col = colors[gidx]
    r = radius[gidx].detach()

    TW, TH = math.ceil(W / TILE), math.ceil(H / TILE)
    with torch.no_grad():
        mxd, myd = m2[:, 0].detach(), m2[:, 1].detach()
        tx0 = ((mxd - r) / TILE).floor().clamp(0, TW - 1).long()
        tx1 = ((mxd + r) / TILE).floor().clamp(0, TW - 1).long()
        ty0 = ((myd - r) / TILE).floor().clamp(0, TH - 1).long()
        ty1 = ((myd + r) / TILE).floor().clamp(0, TH - 1).long()
        wx = tx1 - tx0 + 1
        cnt = wx * (ty1 - ty0 + 1)
        n = gidx.numel()
        rank = torch.repeat_interleave(torch.arange(n, device=dev), cnt)
        offs = torch.cumsum(cnt, 0) - cnt
        local = torch.arange(rank.numel(), device=dev) - offs[rank]
        ptx = tx0[rank] + local % wx[rank]
        pty = ty0[rank] + local // wx[rank]
        tile_id = pty * TW + ptx
        key = tile_id * n + rank
        srt = torch.argsort(key)
        rank, tile_id = rank[srt], tile_id[srt]
        ptx, pty = ptx[srt], pty[srt]
        P = rank.numel()
        # primeira linha de cada bloco (para a soma cumulativa segmentada)
        newtile = torch.ones(P, dtype=torch.bool, device=dev)
        newtile[1:] = tile_id[1:] != tile_id[:-1]
        start_rows = torch.nonzero(newtile, as_tuple=False).squeeze(1)
        seg = torch.cumsum(newtile.long(), 0) - 1
        row_start = start_rows[seg]
        lx = torch.arange(TILE, device=dev).repeat(TILE)
        ly = torch.arange(TILE, device=dev).repeat_interleave(TILE)
        px = ptx[:, None] * TILE + lx[None, :]   # [P,64]
        py = pty[:, None] * TILE + ly[None, :]
        inside = (px < W) & (py < H)

    dx = (px.float() + 0.5) - m2[rank, 0:1]
    dy = (py.float() + 0.5) - m2[rank, 1:2]
    c = con[rank]
    sigma = 0.5 * (c[:, 0:1] * dx * dx + c[:, 2:3] * dy * dy) + c[:, 1:2] * dx * dy
    alpha = (op[rank, None] * torch.exp(-sigma.clamp(min=0))).clamp(max=0.99)
    alpha = torch.where((sigma >= 0) & (alpha >= 1.0 / 255.0) & inside, alpha, torch.zeros_like(alpha))
    # float32 basta: o erro relativo em T fica < 0,1% nas cenas testadas
    L = torch.log1p(-alpha)
    # (transposta: cumsum na dimensão contígua é ~3x mais rápido na CPU)
    Lc = torch.cumsum(L.T.contiguous(), 1).T - L   # soma cumulativa exclusiva
    excl = Lc - Lc[row_start]            # reinicia a cada bloco
    w = alpha * torch.exp(excl)          # peso de cada gaussiana em cada pixel [P,64]
    contrib = torch.cat([w[..., None] * col[rank][:, None, :], w[..., None]], -1)  # [P,64,4]
    # soma por bloco (linhas contíguas): index_add por linha é vetorizado
    nt = int(seg[-1]) + 1
    tiles = torch.zeros(nt, TILE * TILE * 4, device=dev, dtype=means.dtype).index_add(0, seg, contrib.reshape(P, -1))
    tiles = tiles.reshape(nt, TILE, TILE, 4)
    tid = tile_id[start_rows]
    canvas = torch.zeros(TH * TW, TILE, TILE, 4, device=dev, dtype=means.dtype).index_copy(0, tid, tiles)
    canvas = canvas.reshape(TH, TW, TILE, TILE, 4).permute(0, 2, 1, 3, 4).reshape(TH * TILE, TW * TILE, 4)[:H, :W]
    acc = canvas[..., 3]
    img = canvas[..., :3] + (1 - acc[..., None]) * bg
    info["pairs"] = P
    return img, acc, info


def render_gsplat(means, quats, log_scales, opac_logit, colors, K, w2c, W, H, bg):
    """Caminho rápido com gsplat (apenas NVIDIA/CUDA)."""
    from gsplat import rasterization

    rgb, alpha, meta = rasterization(
        means, F.normalize(quats, dim=-1), torch.exp(log_scales), torch.sigmoid(opac_logit), colors,
        w2c[None], K[None], W, H, backgrounds=bg[None], packed=False, absgrad=False,
    )
    means2d = meta["means2d"]
    if means2d.dim() == 3:
        means2d = means2d[0]
    radii = meta["radii"][0]
    if radii.dim() == 2:
        radii = radii.max(-1).values
    info = {"means2d": means2d, "visible": radii > 0, "radius": radii.float(), "pairs": -1}
    return rgb[0], alpha[0, ..., 0], info
