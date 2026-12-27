"""WCC-Aero v1 surrogate model: 3D residual U-Net + pedestrian-plane head.

Input  ``x`` (B, 3, 96, 64, 48) = [sdf, mask, log10Re]
Output volume ``(B, 4, 96, 64, 48)`` = [ûx, ûy, ûz, Cp] in normalized space
       (zeroed where mask == 0), plus full-res decoder features.
Pedestrian head: samples the full-res decoder features + volume SDF/mask at a
coarse 20x16 buffer of the 160x128 pedestrian plane (z = ped_z_H), refines
with 3 bilinear x2 upsample stages, and predicts a residual over the
trilinearly sampled volume prediction [ûx, ûy, Cp] mapped from volume model
space into pedestrian model space by a fixed per-channel affine
(``set_ped_base_affine``; identity when unnormalized). Zero-initialized output
conv -> at init the head equals the mapped volume interpolation.

Torch is imported guardedly: importing this module without PyTorch succeeds;
the model symbols raise ImportError when used. The torch functions mirror the
numpy sampler in ``ml/metrics.py`` (canonical cell-centre grid, edge clamp).
"""
from __future__ import annotations

from ml.config import PED_DIMS, PED_EXTENTS, VOLUME_EXTENTS

try:
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
except ImportError:  # pragma: no cover - torch is optional for pure tests
    torch = None
    nn = None
    F = None


def _require_torch():
    if torch is None:
        raise ImportError("PyTorch is required for ml.model (pip install torch)")
    return torch


def _norm_groups(channels: int, max_groups: int = 8) -> int:
    for g in range(min(channels, max_groups), 0, -1):
        if channels % g == 0:
            return g
    return 1


if torch is not None:

    def _to_tensor(value, *, device, dtype):
        if isinstance(value, torch.Tensor):
            return value.to(device=device, dtype=dtype)
        return torch.tensor(value, device=device, dtype=dtype)

    def trilinear_sample(vol, pts, extents=VOLUME_EXTENTS):
        """Exact trilinear sample of ``vol (B, C, X, Y, Z)`` at ``pts (B, P, 3)``.

        Coordinates are in H units on the canonical cell-centre grid
        (centres ``lo + (i + 0.5) * spacing``); out-of-range coordinates clamp
        to the edge cells. Returns ``(B, C, P)`` in ``vol.dtype``.
        """
        if vol.ndim != 5:
            raise ValueError(f"vol must be (B, C, X, Y, Z), got {tuple(vol.shape)}")
        if pts.ndim != 3 or pts.shape[-1] != 3:
            raise ValueError(f"pts must be (B, P, 3), got {tuple(pts.shape)}")
        b, c, nx, ny, nz = vol.shape
        p = pts.shape[1]
        if pts.shape[0] != b:
            raise ValueError("pts batch size does not match vol")
        # index arithmetic in float32 for coordinate precision
        coords = pts.to(dtype=torch.float32)
        flat = vol.reshape(b, c, nx * ny * nz)

        def _axis(coord, lo, hi, n):
            h = (hi - lo) / float(n)
            f = (coord - lo) / h - 0.5
            f = f.clamp(0.0, float(max(n - 1, 0)))
            i0 = torch.floor(f).to(torch.long)
            if n > 1:
                i0 = i0.clamp(0, n - 2)
            else:
                i0 = torch.zeros_like(i0)
            i1 = (i0 + 1).clamp(max=n - 1)
            w = f - i0.to(f.dtype)
            return i0, i1, w.to(vol.dtype)

        ix0, ix1, wx = _axis(coords[..., 0], *extents[0], nx)
        iy0, iy1, wy = _axis(coords[..., 1], *extents[1], ny)
        iz0, iz1, wz = _axis(coords[..., 2], *extents[2], nz)
        out = None
        for ix, wxi in ((ix0, 1.0 - wx), (ix1, wx)):
            for iy, wyi in ((iy0, 1.0 - wy), (iy1, wy)):
                for iz, wzi in ((iz0, 1.0 - wz), (iz1, wz)):
                    idx = ((ix * ny) + iy) * nz + iz  # (B, P)
                    gathered = torch.gather(
                        flat, 2, idx.unsqueeze(1).expand(b, c, p)
                    )  # (B, C, P)
                    weight = (wxi * wyi * wzi).unsqueeze(1)  # (B, 1, P)
                    term = gathered * weight
                    out = term if out is None else out + term
        return out

    def _ped_grid_points(ped_dims, ped_extents, z, *, device, dtype):
        """Batched pedestrian cell centres ``(B, nx*ny, 3)`` at heights z (B,)."""
        nx, ny = ped_dims
        (x0, x1), (y0, y1) = ped_extents
        xs = x0 + (torch.arange(nx, device=device, dtype=dtype) + 0.5) \
            * ((x1 - x0) / nx)
        ys = y0 + (torch.arange(ny, device=device, dtype=dtype) + 0.5) \
            * ((y1 - y0) / ny)
        xx = xs.view(-1, 1).expand(nx, ny)
        yy = ys.view(1, -1).expand(nx, ny)
        n = nx * ny
        xy = torch.stack([xx.reshape(-1), yy.reshape(-1)], dim=-1)  # (N, 2)
        b = z.shape[0]
        zz = z.reshape(b, 1).expand(b, n).unsqueeze(-1).to(dtype)
        xy_b = xy.unsqueeze(0).expand(b, n, 2)
        return torch.cat([xy_b, zz], dim=-1)

    class ResidualBlock3D(nn.Module):
        """Two 3x3x3 convs + GroupNorm + SiLU with an identity skip."""

        def __init__(self, channels: int):
            super().__init__()
            g = _norm_groups(channels)
            self.conv1 = nn.Conv3d(channels, channels, 3, padding=1)
            self.norm1 = nn.GroupNorm(g, channels)
            self.conv2 = nn.Conv3d(channels, channels, 3, padding=1)
            self.norm2 = nn.GroupNorm(g, channels)

        def forward(self, x):
            h = F.silu(self.norm1(self.conv1(x)))
            h = self.norm2(self.conv2(h))
            return F.silu(h + x)

    def _blocks(channels: int, count: int) -> nn.Sequential:
        return nn.Sequential(*[ResidualBlock3D(channels) for _ in range(count)])

    class UNet3D(nn.Module):
        """3D residual U-Net: ``levels`` downsamples, widths base*2**i."""

        def __init__(self, in_ch: int = 3, out_ch: int = 4,
                     base_width: int = 16, levels: int = 3,
                     blocks_per_level: int = 2, re_film: bool = False):
            super().__init__()
            if levels < 1:
                raise ValueError("levels must be >= 1")
            self.in_ch = in_ch
            self.out_ch = out_ch
            self.levels = levels
            self.re_film = bool(re_film)
            widths = [base_width * (2 ** i) for i in range(levels + 1)]
            self.widths = widths
            self.stem = nn.Conv3d(in_ch, widths[0], 3, padding=1)
            self.enc_blocks = nn.ModuleList(
                [_blocks(widths[i], blocks_per_level) for i in range(levels)]
            )
            self.down = nn.ModuleList(
                [nn.Conv3d(widths[i], widths[i + 1], 3, stride=2, padding=1)
                 for i in range(levels)]
            )
            self.bottleneck = _blocks(widths[-1], blocks_per_level)
            if self.re_film:
                self.re_mlp = nn.Sequential(
                    nn.Linear(1, widths[-1]),
                    nn.SiLU(),
                    nn.Linear(widths[-1], 2 * widths[-1]),
                )
                nn.init.zeros_(self.re_mlp[2].weight)
                nn.init.zeros_(self.re_mlp[2].bias)
            self.up_fuse = nn.ModuleList(
                [nn.Conv3d(widths[i + 1] + widths[i], widths[i], 1)
                 for i in range(levels - 1, -1, -1)]
            )
            self.dec_blocks = nn.ModuleList(
                [_blocks(widths[i], blocks_per_level)
                 for i in range(levels - 1, -1, -1)]
            )
            self.head = nn.Conv3d(widths[0], out_ch, 1)

        def forward(self, x):
            h = self.stem(x)
            skips = []
            for i in range(self.levels):
                h = self.enc_blocks[i](h)
                skips.append(h)
                h = self.down[i](h)
            h = self.bottleneck(h)
            if self.re_film:
                # log10Re broadcast channel mean, centred roughly at Re~1e7
                re = x[:, 2].mean(dim=(1, 2, 3)).unsqueeze(-1) - 7.0
                gamma_beta = self.re_mlp(re)
                gamma, beta = gamma_beta.chunk(2, dim=1)
                gamma = gamma.view(-1, self.widths[-1], 1, 1, 1)
                beta = beta.view(-1, self.widths[-1], 1, 1, 1)
                h = h * (1.0 + gamma) + beta
            feats = None
            for idx, level in enumerate(range(self.levels - 1, -1, -1)):
                skip = skips[level]
                h = F.interpolate(h, size=skip.shape[2:], mode="trilinear",
                                  align_corners=False)
                h = torch.cat([h, skip], dim=1)
                h = self.up_fuse[idx](h)
                h = self.dec_blocks[idx](h)
                if level == 0:
                    feats = h
            raw = self.head(feats)
            pred = raw * x[:, 1:2]  # zero invalid/solid voxels
            return pred, feats

    class _UpBlock2D(nn.Module):
        def __init__(self, in_ch: int, out_ch: int):
            super().__init__()
            self.conv = nn.Conv2d(in_ch, out_ch, 3, padding=1)
            self.norm = nn.GroupNorm(_norm_groups(out_ch), out_ch)

        def forward(self, x):
            x = F.interpolate(x, scale_factor=2.0, mode="bilinear",
                              align_corners=False)
            return F.silu(self.norm(self.conv(x)))

    class PedestrianHead(nn.Module):
        """2D refiner predicting a residual over volume-interpolated ped fields.

        Coarse buffer (nx/coarse_div x ny/coarse_div) samples full-res decoder
        features + input SDF/mask at z = ped_z_H, then three bilinear x2
        upsample stages reach the full pedestrian grid; the zero-initialized
        output conv adds a residual to the trilinearly sampled volume
        prediction channels [ûx, ûy, Cp], masked by the sampled fluid mask.
        """

        def __init__(self, feat_ch: int, width: int = 32, out_ch: int = 3,
                     *, volume_extents=VOLUME_EXTENTS,
                     ped_extents=PED_EXTENTS, ped_dims=PED_DIMS,
                     coarse_div: int = 8):
            super().__init__()
            self.feat_ch = feat_ch
            self.width = width
            self.out_ch = out_ch
            self.volume_extents = tuple(tuple(e) for e in volume_extents)
            self.ped_extents = tuple(tuple(e) for e in ped_extents)
            self.ped_dims = tuple(ped_dims)
            self.coarse_div = int(coarse_div)
            if self.coarse_div != 8:
                # There are exactly three x2 bilinear upsample stages.
                raise ValueError(
                    "coarse_div must be 8 (three x2 upsample stages)"
                )
            nx, ny = self.ped_dims
            if nx % self.coarse_div or ny % self.coarse_div:
                raise ValueError("ped_dims must be divisible by coarse_div")
            self.coarse_dims = (nx // self.coarse_div,
                                ny // self.coarse_div)
            self.stem = nn.Conv2d(feat_ch + 2, width, 3, padding=1)
            self.stem_norm = nn.GroupNorm(_norm_groups(width), width)
            self.up_blocks = nn.ModuleList([
                _UpBlock2D(width, width * 2),
                _UpBlock2D(width * 2, width * 2),
                _UpBlock2D(width * 2, width),
            ])
            self.out = nn.Conv2d(width, out_ch, 1)
            nn.init.zeros_(self.out.weight)
            nn.init.zeros_(self.out.bias)
            # Volume model space -> pedestrian model space affine (per channel
            # [u_x, u_y, Cp]), set from the Normalizer via set_ped_base_affine;
            # identity by default (unnormalized ablation / unset).
            self.register_buffer("base_scale", torch.ones(3).view(1, 3, 1, 1))
            self.register_buffer("base_bias", torch.zeros(3).view(1, 3, 1, 1))

        def forward(self, feats, x, vol_pred, ped_z_h):
            # feats (B, C, X, Y, Z); x (B, 3, ...); vol_pred (B, 4, ...)
            device = feats.device
            b = feats.shape[0]
            # Sample geometry/features in float32 regardless of AMP dtype so
            # the concatenations and the residual add can never mix dtypes.
            f32 = torch.float32
            z = _to_tensor(ped_z_h, device=device, dtype=f32)
            if z.ndim == 0:
                z = z.reshape(1).expand(b)
            z = z.reshape(-1)
            if z.shape[0] != b:
                raise ValueError("ped_z_H batch size mismatch")

            # ---- coarse buffer
            cnx, cny = self.coarse_dims
            pts_c = _ped_grid_points((cnx, cny), self.ped_extents, z,
                                     device=device, dtype=f32)
            cfeat = trilinear_sample(feats.float(), pts_c, self.volume_extents)
            cfeat = cfeat.reshape(b, self.feat_ch, cnx, cny)
            cgeom = trilinear_sample(x[:, 0:2].float(), pts_c,
                                     self.volume_extents)
            cgeom = cgeom.reshape(b, 2, cnx, cny)
            h = self.stem(torch.cat([cfeat, cgeom], dim=1))
            h = F.silu(self.stem_norm(h))
            for blk in self.up_blocks:
                h = blk(h)
            delta = self.out(h).float()  # (B, 3, nx, ny)

            # ---- full-resolution base from the volume prediction
            nx, ny = self.ped_dims
            pts_f = _ped_grid_points(self.ped_dims, self.ped_extents, z,
                                     device=device, dtype=f32)
            base = trilinear_sample(vol_pred.float()[:, [0, 1, 3]], pts_f,
                                    self.volume_extents)
            base = base.reshape(b, 3, nx, ny)
            base = base * self.base_scale + self.base_bias
            mask_f = trilinear_sample(x[:, 1:2].float(), pts_f,
                                      self.volume_extents)
            mask_f = mask_f.reshape(b, 1, nx, ny)
            return (base + delta) * mask_f

    def set_ped_base_affine(head, scale, bias):
        """Set the PedestrianHead volume-space -> ped-space base affine.

        ``scale``/``bias`` are length-3 sequences (or tensors) for
        ``[u_x, u_y, Cp]``, from ``Normalizer.ped_base_affine``.
        """
        s = torch.as_tensor(scale, dtype=head.base_scale.dtype,
                            device=head.base_scale.device).reshape(1, 3, 1, 1)
        b = torch.as_tensor(bias, dtype=head.base_bias.dtype,
                            device=head.base_bias.device).reshape(1, 3, 1, 1)
        with torch.no_grad():
            head.base_scale.copy_(s)
            head.base_bias.copy_(b)

    class WccAeroNet(nn.Module):
        """UNet3D backbone + optional PedestrianHead."""

        def __init__(self, in_ch: int = 3, out_ch: int = 4,
                     base_width: int = 16, levels: int = 3,
                     blocks_per_level: int = 2, re_film: bool = False,
                     re_input: bool = True,
                     ped_head: bool = True, ped_width: int = 32):
            super().__init__()
            self.re_input = bool(re_input)
            self.unet = UNet3D(
                in_ch=in_ch, out_ch=out_ch, base_width=base_width,
                levels=levels, blocks_per_level=blocks_per_level,
                re_film=re_film,
            )
            self.ped = (PedestrianHead(base_width, width=ped_width)
                        if ped_head else None)

        def forward(self, x, ped_z_H=None):
            if not self.re_input:
                # "No Re conditioning" ablation: zero the log10Re channel
                # (also disables FiLM's Re signal).
                x = torch.cat([x[:, :2], torch.zeros_like(x[:, 2:3])], dim=1)
            vol, feats = self.unet(x)
            ped = None
            if self.ped is not None:
                if ped_z_H is None:
                    raise ValueError("ped_z_H is required when ped_head=True")
                ped = self.ped(feats, x, vol, ped_z_H)
            return {"volume": vol, "ped": ped}

    def make_model(cfg, device=None):
        """Build a ``WccAeroNet`` from a ``TrainConfig``."""
        model = WccAeroNet(**cfg.model_kwargs())
        if device is not None:
            model = model.to(device)
        return model

    def count_parameters(model) -> int:
        return int(sum(p.numel() for p in model.parameters() if p.requires_grad))

else:  # pragma: no cover - only hit when PyTorch is not installed

    def trilinear_sample(*args, **kwargs):
        _require_torch()

    def make_model(*args, **kwargs):
        _require_torch()

    def set_ped_base_affine(*args, **kwargs):
        _require_torch()

    def count_parameters(*args, **kwargs):
        _require_torch()
