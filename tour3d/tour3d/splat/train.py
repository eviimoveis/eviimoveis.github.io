"""Treinamento de Gaussian Splatting a partir da reconstrução COLMAP.

Simplificação fiel do 3DGS (Kerbl et al. 2023): inicialização pelos pontos
SfM, perda L1 + SSIM, densificação adaptativa (clonar/dividir), poda e reset
de opacidade. Cor por SH de grau 0 (sem efeitos dependentes de vista), o que
reduz memória e tamanho do arquivo final.

Uma a cada 8 fotos fica fora do treino e é usada para medir a qualidade
(PSNR) em vistas que o modelo nunca viu: é a medida honesta de fidelidade.
"""
from __future__ import annotations

import math
import time

import numpy as np
import torch
import torch.nn.functional as F

from ..log import Logger
from .raster import C0, render_gsplat, render_torch

PRESETS = {
    # resolução de treino (largura), iterações, limite de gaussianas
    "cpu": {"width": 320, "iters": 3000, "max_gauss": 80_000},
    "gpu": {"width": 1280, "iters": 15000, "max_gauss": 1_500_000},
}


def _knn_scale(pts: np.ndarray) -> np.ndarray:
    from scipy.spatial import cKDTree

    d, _ = cKDTree(pts).query(pts, k=4)
    m = np.sqrt((d[:, 1:] ** 2).mean(1))
    return np.log(np.clip(m, 1e-7, None))


def _ssim(x: torch.Tensor, y: torch.Tensor) -> torch.Tensor:
    # x,y: [1,3,H,W]
    g = torch.exp(-((torch.arange(11, device=x.device) - 5) ** 2) / (2 * 1.5**2)).float()
    g = (g / g.sum())
    win = (g[:, None] @ g[None, :])[None, None].repeat(3, 1, 1, 1)
    mu_x = F.conv2d(x, win, padding=5, groups=3)
    mu_y = F.conv2d(y, win, padding=5, groups=3)
    sxx = F.conv2d(x * x, win, padding=5, groups=3) - mu_x**2
    syy = F.conv2d(y * y, win, padding=5, groups=3) - mu_y**2
    sxy = F.conv2d(x * y, win, padding=5, groups=3) - mu_x * mu_y
    c1, c2 = 0.01**2, 0.03**2
    s = ((2 * mu_x * mu_y + c1) * (2 * sxy + c2)) / ((mu_x**2 + mu_y**2 + c1) * (sxx + syy + c2))
    return s.mean()


class Gaussians:
    NAMES = ("means", "quats", "log_scales", "opac", "f_dc")

    def __init__(self, pts, cols, device):
        n = len(pts)
        self.p = {
            "means": torch.tensor(pts, device=device),
            "quats": torch.tensor(np.tile([1.0, 0, 0, 0], (n, 1)), dtype=torch.float32, device=device),
            "log_scales": torch.tensor(np.repeat(_knn_scale(pts)[:, None], 3, 1), dtype=torch.float32, device=device),
            "opac": torch.full((n,), math.log(0.1 / 0.9), device=device),
            "f_dc": torch.tensor((cols - 0.5) / C0, dtype=torch.float32, device=device),
        }
        for v in self.p.values():
            v.requires_grad_(True)

    def __len__(self):
        return self.p["means"].shape[0]

    def colors(self):
        return (0.5 + C0 * self.p["f_dc"]).clamp(min=0.0)


class Trainer:
    def __init__(self, views, pts, cols, hw, log: Logger, preset: dict, scene_scale: float):
        self.dev = torch.device(hw.device)
        self.log = log
        self.preset = preset
        self.render = render_gsplat if hw.backend == "gsplat-cuda" else render_torch
        self.backend = hw.backend
        self.scale = scene_scale
        self.views = []
        for v in views:
            self.views.append({
                "name": v["name"],
                "gt": torch.tensor(v["image"], device=self.dev),
                "K": torch.tensor(v["K"], device=self.dev),
                "w2c": torch.tensor(v["w2c"], device=self.dev),
            })
        idx = list(range(len(self.views)))
        self.test_idx = idx[::8] if len(idx) >= 16 else []
        self.train_idx = [i for i in idx if i not in self.test_idx]
        self.g = Gaussians(pts, cols, self.dev)
        self.lrs = {"means": 1.6e-4 * scene_scale, "quats": 1e-3, "log_scales": 5e-3, "opac": 5e-2, "f_dc": 2.5e-3}
        self.opt = torch.optim.Adam([{"params": [self.g.p[k]], "lr": self.lrs[k], "name": k} for k in Gaussians.NAMES], eps=1e-15)
        self._reset_stats()
        self.seen = torch.zeros(len(self.g), device=self.dev)

    # ---------------- densificação -----------------
    def _reset_stats(self):
        n = len(self.g)
        self.grad_acc = torch.zeros(n, device=self.dev)
        self.grad_cnt = torch.zeros(n, device=self.dev)
        self.max_r = torch.zeros(n, device=self.dev)

    def _replace(self, keep: torch.Tensor | None, extra: dict | None):
        """Mantém `keep` e concatena `extra`, preservando o estado do Adam."""
        for grp in self.opt.param_groups:
            k = grp["name"]
            old = grp["params"][0]
            st = self.opt.state.pop(old, None)
            new = old.detach()
            if keep is not None:
                new = new[keep]
            if extra is not None:
                new = torch.cat([new, extra[k]], 0)
            new = new.clone().requires_grad_(True)
            if st:
                for s in ("exp_avg", "exp_avg_sq"):
                    v = st[s]
                    if keep is not None:
                        v = v[keep]
                    if extra is not None:
                        v = torch.cat([v, torch.zeros_like(extra[k])], 0)
                    st[s] = v
                self.opt.state[new] = st
            grp["params"][0] = new
            self.g.p[k] = new
        seen = self.seen if keep is None else self.seen[keep]
        if extra is not None:
            seen = torch.cat([seen, torch.zeros(extra["means"].shape[0], device=self.dev)])
        self.seen = seen

    @torch.no_grad()
    def densify_and_prune(self, prune_big: bool):
        p = self.g.p
        avg = self.grad_acc / self.grad_cnt.clamp(min=1)
        smax = torch.exp(p["log_scales"]).max(1).values
        room = self.preset["max_gauss"] - len(self.g)
        cand = avg >= 0.0002
        n_clone = n_split = 0
        extra = None
        if room > 0 and cand.any():
            # prioriza os maiores gradientes se exceder o limite
            if cand.sum() > room:
                thr = torch.topk(avg[cand], room).values.min()
                cand = avg >= thr
            clone = cand & (smax <= 0.01 * self.scale)
            split = cand & ~clone
            n_clone, n_split = int(clone.sum()), int(split.sum())
            ex = {k: p[k][clone] for k in Gaussians.NAMES}
            # divisão: 2 novas amostras dentro da gaussiana original, escala/1.6
            sidx = torch.nonzero(split).squeeze(1).repeat(2)
            std = torch.exp(p["log_scales"][sidx])
            from .raster import quat_to_rot

            R = quat_to_rot(p["quats"][sidx])
            off = (R @ (torch.randn_like(std) * std)[..., None])[..., 0]
            sp = {
                "means": p["means"][sidx] + off,
                "quats": p["quats"][sidx],
                "log_scales": p["log_scales"][sidx] - math.log(1.6),
                "opac": p["opac"][sidx],
                "f_dc": p["f_dc"][sidx],
            }
            extra = {k: torch.cat([ex[k], sp[k]], 0) for k in Gaussians.NAMES}
            keep = ~split
        else:
            keep = torch.ones(len(self.g), dtype=torch.bool, device=self.dev)
        op = torch.sigmoid(p["opac"])
        keep &= op > 0.005
        if prune_big:
            keep &= smax < 0.2 * self.scale
        n_prune = int((~keep).sum()) - n_split
        self._replace(keep, extra)
        self._reset_stats()
        return n_clone, n_split, max(0, n_prune)

    @torch.no_grad()
    def reset_opacity(self):
        p = self.g.p["opac"]
        p.copy_(torch.minimum(p, torch.full_like(p, math.log(0.01 / 0.99))))
        st = self.opt.state.get(p)
        if st:
            st["exp_avg"].zero_()
            st["exp_avg_sq"].zero_()

    # ---------------- laço principal -----------------
    def step(self, view, bg):
        p = self.g.p
        img, _, info = self.render(p["means"], p["quats"], p["log_scales"], p["opac"], self.g.colors(),
                                   view["K"], view["w2c"], view["gt"].shape[1], view["gt"].shape[0], bg)
        m2 = info["means2d"]
        m2.retain_grad()
        gt = view["gt"]
        l1 = (img - gt).abs().mean()
        ssim = _ssim(img.permute(2, 0, 1)[None], gt.permute(2, 0, 1)[None])
        loss = 0.8 * l1 + 0.2 * (1 - ssim)
        loss.backward()
        return loss.item(), info

    def train(self, progress=None) -> dict:
        P = self.preset
        iters = P["iters"]
        dens_from, dens_until, dens_every = int(iters * 0.1), int(iters * 0.6), max(50, iters // 30)
        reset_every = max(1000, int(iters * 0.3))
        t0 = time.time()
        rng = np.random.default_rng(0)
        order: list[int] = []
        ema = None
        for it in range(1, iters + 1):
            # decaimento exponencial do lr das posições
            frac = it / iters
            self.opt.param_groups[0]["lr"] = self.lrs["means"] * (0.01 ** frac)
            if not order:
                order = list(rng.permutation(self.train_idx))
            v = self.views[order.pop()]
            bg = torch.rand(3, device=self.dev) if it < dens_until else torch.zeros(3, device=self.dev)
            loss, info = self.step(v, bg)
            with torch.no_grad():
                vis = info["visible"]
                self.seen[vis] += 1
                if it < dens_until and info["means2d"].grad is not None:
                    H, W = v["gt"].shape[:2]
                    g = info["means2d"].grad * torch.tensor([W / 2, H / 2], device=self.dev)
                    self.grad_acc[vis] += g[vis].norm(dim=-1)
                    self.grad_cnt[vis] += 1
                    self.max_r[vis] = torch.maximum(self.max_r[vis], info["radius"][vis].float())
            self.opt.step()
            self.opt.zero_grad(set_to_none=True)
            ema = loss if ema is None else 0.95 * ema + 0.05 * loss
            if dens_from <= it < dens_until and it % dens_every == 0:
                c, s, pr = self.densify_and_prune(prune_big=it > reset_every)
                self.log.info(f"  it {it}: +{c} clonadas, +{s} divididas, -{pr} podadas -> {len(self.g)} gaussianas")
            if it % reset_every == 0 and it < dens_until:
                self.reset_opacity()
            if it % 100 == 0 or it == iters:
                el = time.time() - t0
                if it % 500 == 0 or it == iters:
                    self.log.info(f"  it {it}/{iters} perda {ema:.4f}  {len(self.g)} gaussianas  "
                                  f"{el:.0f}s (restam ~{el / it * (iters - it):.0f}s)")
                if progress:
                    progress(it / iters)
        train_s = time.time() - t0
        return {"iterations": iters, "train_seconds": round(train_s, 1), "gaussians": len(self.g),
                "backend": self.backend, "device": str(self.dev), **self.evaluate()}

    @torch.no_grad()
    def evaluate(self) -> dict:
        res = {}
        for name, ids in (("test", self.test_idx), ("train", self.train_idx[::4])):
            if not ids:
                continue
            ps = []
            for i in ids:
                v = self.views[i]
                p = self.g.p
                img, _, _ = self.render(p["means"], p["quats"], p["log_scales"], p["opac"], self.g.colors(),
                                        v["K"], v["w2c"], v["gt"].shape[1], v["gt"].shape[0], torch.zeros(3, device=self.dev))
                mse = ((img.clamp(0, 1) - v["gt"]) ** 2).mean().item()
                ps.append(10 * math.log10(1 / max(mse, 1e-10)))
            res[f"psnr_{name}"] = round(float(np.mean(ps)), 2)
            res[f"n_{name}_views"] = len(ids)
        return res

    @torch.no_grad()
    def render_view(self, i: int) -> np.ndarray:
        v = self.views[i]
        p = self.g.p
        img, _, _ = self.render(p["means"], p["quats"], p["log_scales"], p["opac"], self.g.colors(),
                                v["K"], v["w2c"], v["gt"].shape[1], v["gt"].shape[0], torch.zeros(3, device=self.dev))
        return (img.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)

    def export_arrays(self) -> dict:
        p = {k: v.detach().cpu().numpy() for k, v in self.g.p.items()}
        p["seen"] = self.seen.cpu().numpy()
        return p
