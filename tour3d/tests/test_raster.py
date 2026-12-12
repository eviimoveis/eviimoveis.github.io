"""Compara o rasterizador vetorizado com uma referência pixel a pixel (força bruta)."""
import torch

from tour3d.splat.raster import project, render_torch


def test_matches_bruteforce():
    torch.manual_seed(0)
    N, W, H = 300, 37, 29
    means = (torch.randn(N, 3) * torch.tensor([.6, .5, .3]) + torch.tensor([0, 0, 3.])).requires_grad_()
    quats = torch.randn(N, 4).requires_grad_()
    ls = (torch.full((N, 3), -2.5) + torch.randn(N, 3) * .3).requires_grad_()
    op = torch.randn(N).requires_grad_()
    col = torch.rand(N, 3).requires_grad_()
    K = torch.tensor([[30., 0, 18], [0, 30, 14], [0, 0, 1]])
    w2c, bg = torch.eye(4), torch.tensor([.1, .2, .3])
    img, _, _ = render_torch(means, quats, ls, op, col, K, w2c, W, H, bg)
    m2, con, r, z, vis = project(means, quats, ls, K, w2c, W, H)
    ys, xs = torch.meshgrid(torch.arange(H) + .5, torch.arange(W) + .5, indexing="ij")
    T, ref = torch.ones(H, W), torch.zeros(H, W, 3)
    for i in torch.argsort(z.detach()).tolist():
        if not vis[i]:
            continue
        dx, dy, c = xs - m2[i, 0], ys - m2[i, 1], con[i]
        s = 0.5 * (c[0] * dx * dx + c[2] * dy * dy) + c[1] * dx * dy
        a = (torch.sigmoid(op[i]) * torch.exp(-s.clamp(min=0))).clamp(max=.99)
        a = torch.where((s >= 0) & (a >= 1 / 255) & (dx.abs() <= r[i] + 8) & (dy.abs() <= r[i] + 8), a, torch.zeros_like(a))
        ref = ref + (a * T)[..., None] * col[i]
        T = T * (1 - a)
    ref = ref + T[..., None] * bg
    assert (img - ref).abs().max() < 1e-4
    g1 = torch.autograd.grad(img.sum(), [means, col])
    g2 = torch.autograd.grad(ref.sum(), [means, col])
    for a, b in zip(g1, g2):
        assert (a - b).abs().max() / b.abs().max() < 1e-3


if __name__ == "__main__":
    test_matches_bruteforce()
    print("ok")
