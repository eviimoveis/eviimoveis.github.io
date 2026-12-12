"""Ingestão: classifica arquivos, corrige orientação, extrai quadros de vídeos."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".tif", ".tiff"}
VID_EXT = {".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv", ".3gp"}


def open_image(path: Path) -> Image.Image:
    if path.suffix.lower() in (".heic", ".heif"):
        try:
            import pillow_heif  # type: ignore

            pillow_heif.register_heif_opener()
        except ImportError as e:
            raise RuntimeError("Para HEIC instale: pip install pillow-heif") from e
    im = Image.open(path)
    im = ImageOps.exif_transpose(im)  # corrige rotação do celular
    return im.convert("RGB")


def is_equirect(path: Path, im: Image.Image | None = None) -> bool:
    """Panorama 360° equiretangular: proporção 2:1 (ou metadado GPano)."""
    try:
        head = path.read_bytes()[:200_000]
        if b"GPano:ProjectionType" in head and b"equirectangular" in head:
            return True
    except OSError:
        pass
    if im is None:
        with Image.open(path) as im0:
            w, h = ImageOps.exif_transpose(im0).size
    else:
        w, h = im.size
    return w >= 2000 and abs(w / h - 2.0) < 0.03


def classify(files: list[Path]) -> dict:
    out = {"photos": [], "panoramas": [], "videos": [], "ignored": []}
    for f in sorted(files):
        ext = f.suffix.lower()
        if ext in VID_EXT:
            out["videos"].append(f)
        elif ext in IMG_EXT:
            try:
                out["panoramas" if is_equirect(f) else "photos"].append(f)
            except Exception:
                out["ignored"].append(f)
        else:
            out["ignored"].append(f)
    return out


def video_info(path: Path) -> dict:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height,r_frame_rate,nb_frames:format=duration", "-of", "json", str(path)],
                       capture_output=True, text=True)
    d = json.loads(r.stdout or "{}")
    st = (d.get("streams") or [{}])[0]
    num, den = (st.get("r_frame_rate") or "30/1").split("/")
    return {"width": st.get("width"), "height": st.get("height"),
            "fps": float(num) / float(den or 1), "duration": float(d.get("format", {}).get("duration", 0) or 0)}


def sharpness(gray: np.ndarray) -> float:
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def extract_frames(videos: list[Path], dst: Path, log, target_frames: int = 180, max_side: int = 1600) -> list[Path]:
    """Extrai quadros a ~4 fps e mantém o mais nítido de cada janela (evita borrões)."""
    dst.mkdir(parents=True, exist_ok=True)
    total_dur = sum(max(video_info(v)["duration"], 1) for v in videos)
    out: list[Path] = []
    for vi, v in enumerate(videos):
        info = video_info(v)
        share = max(10, int(target_frames * max(info["duration"], 1) / total_dur))
        tmp = dst / f"_tmp{vi}"
        tmp.mkdir(exist_ok=True)
        fps = min(info["fps"] or 30, max(1.0, 4 * share / max(info["duration"], 1)))
        subprocess.run(["ffmpeg", "-v", "error", "-i", str(v), "-vf",
                        f"fps={fps:.3f},scale='if(gt(iw,ih),min({max_side},iw),-2)':'if(gt(iw,ih),-2,min({max_side},ih))'",
                        "-q:v", "2", str(tmp / "f_%05d.jpg")], check=True)
        cand = sorted(tmp.glob("*.jpg"))
        win = max(1, -(-len(cand) // share))  # teto: no máximo `share` quadros
        for i in range(0, len(cand), win):
            group = cand[i:i + win]
            best = max(group, key=lambda p: sharpness(cv2.imread(str(p), cv2.IMREAD_GRAYSCALE)))
            name = dst / f"v{vi:02d}_{len(out):05d}.jpg"
            shutil.move(str(best), name)
            out.append(name)
        shutil.rmtree(tmp)
        log.info(f"Vídeo {v.name}: {info['duration']:.0f}s, {info['width']}x{info['height']} -> {len(cand)} quadros candidatos, mantidos {len([o for o in out if o.name.startswith(f'v{vi:02d}')])}")
    return out


def prepare_photos(photos: list[Path], dst: Path, max_side: int = 1600) -> list[Path]:
    dst.mkdir(parents=True, exist_ok=True)
    out = []
    for i, p in enumerate(photos):
        im = open_image(p)
        im.thumbnail((max_side, max_side), Image.LANCZOS)
        name = dst / f"p_{i:04d}.jpg"
        im.save(name, quality=95)
        out.append(name)
    return out
