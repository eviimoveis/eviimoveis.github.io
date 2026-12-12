"""Servidor local: painel web + API + fila de processamento.

Escalável de forma simples: cada construção roda em um processo separado;
TOUR3D_WORKERS define quantas rodam ao mesmo tempo (padrão 1, pois a
reconstrução 3D usa toda a CPU/GPU).
"""
from __future__ import annotations

import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
import zipfile
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import pipeline
from .hardware import detect

ROOT = Path(__file__).resolve().parent.parent
WORKSPACE = Path(os.environ.get("TOUR3D_WORKSPACE", ROOT / "workspace")).resolve()
SITE_TOURS = Path(os.environ.get("TOUR3D_SITE_TOURS", ROOT.parent / "tours")).resolve()
WORKERS = int(os.environ.get("TOUR3D_WORKERS", "1"))
MAX_UPLOAD = 4 * 1024**3
WORKSPACE.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="tour3d")
jobs: "queue.Queue[tuple[str, str, str]]" = queue.Queue()


def _proj(pid: str) -> Path:
    if not re.fullmatch(r"[a-z0-9\-]{3,64}", pid):
        raise HTTPException(400, "id inválido")
    p = WORKSPACE / pid
    if not p.exists():
        raise HTTPException(404, "projeto não encontrado")
    return p


def _slug(s: str) -> str:
    import unicodedata

    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:40] or "tour"


def _worker():
    while True:
        pid, mode, q = jobs.get()
        proj = WORKSPACE / pid
        try:
            subprocess.run([sys.executable, "-m", "tour3d.cli", "build", str(proj), "--mode", mode, "--quality", q],
                           cwd=ROOT, stdout=open(proj / "worker.out", "w"), stderr=subprocess.STDOUT)
        finally:
            st = pipeline.read_json(proj / "status.json", {}) or {}
            if st.get("state") in ("queued", "running"):
                pipeline.Status(proj).set(state="error", error="O processo de construção terminou inesperadamente.")
            jobs.task_done()


for _ in range(WORKERS):
    threading.Thread(target=_worker, daemon=True).start()


@app.get("/api/system")
def system():
    return {"hardware": detect().to_dict(), "workers": WORKERS, "queue": jobs.qsize(), "site_tours": str(SITE_TOURS)}


@app.get("/api/projects")
def list_projects():
    out = []
    for p in sorted(WORKSPACE.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
        if (p / "project.json").exists():
            meta = pipeline.read_json(p / "project.json", {})
            meta["status"] = pipeline.read_json(p / "status.json", {})
            out.append(meta)
    return out


@app.post("/api/projects")
async def create_project(req: Request):
    body = await req.json()
    name = (body.get("name") or "Imóvel").strip()[:120]
    pid = f"{_slug(name)}-{uuid.uuid4().hex[:6]}"
    p = WORKSPACE / pid
    (p / "uploads").mkdir(parents=True)
    meta = {"id": pid, "name": name, "created": time.time()}
    pipeline.write_json(p / "project.json", meta)
    pipeline.write_json(p / "status.json", {"state": "new"})
    return meta


@app.get("/api/projects/{pid}")
def get_project(pid: str):
    p = _proj(pid)
    log = (p / "build.log").read_text(encoding="utf-8")[-6000:] if (p / "build.log").exists() else ""
    return {
        **(pipeline.read_json(p / "project.json", {}) or {}),
        "status": pipeline.read_json(p / "status.json", {}),
        "files": [{"name": f.name, "size": f.stat().st_size} for f in pipeline.uploads(p)],
        "analysis": pipeline.read_json(p / "analysis.json"),
        "report": pipeline.read_json(p / "report.json"),
        "log": log,
        "has_tour": (p / "tour" / "index.html").exists(),
        "qa": sorted(f.name for f in (p / "tour" / "qa").glob("*.jpg")) if (p / "tour" / "qa").exists() else [],
    }


@app.delete("/api/projects/{pid}")
def delete_project(pid: str):
    shutil.rmtree(_proj(pid))
    return {"ok": True}


@app.post("/api/projects/{pid}/files")
async def upload(pid: str, files: list[UploadFile] = File(...)):
    p = _proj(pid)
    saved = []
    for f in files:
        name = re.sub(r"[^\w.\-]+", "_", Path(f.filename or "arquivo").name)[:120]
        dst = p / "uploads" / name
        size = 0
        with open(dst, "wb") as out:
            while chunk := await f.read(1 << 20):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    raise HTTPException(413, "arquivo grande demais")
                out.write(chunk)
        saved.append(name)
    return {"saved": saved}


@app.delete("/api/projects/{pid}/files/{name}")
def delete_file(pid: str, name: str):
    f = _proj(pid) / "uploads" / Path(name).name
    if f.exists():
        f.unlink()
    return {"ok": True}


@app.post("/api/projects/{pid}/analyze")
def analyze(pid: str):
    return pipeline.analyze_project(_proj(pid))


@app.post("/api/projects/{pid}/build")
async def build(pid: str, req: Request):
    p = _proj(pid)
    body = await req.json() if (await req.body()) else {}
    st = pipeline.read_json(p / "status.json", {}) or {}
    if st.get("state") in ("queued", "running"):
        raise HTTPException(409, "já está em processamento")
    pipeline.Status(p).set(state="queued", stage="fila", progress=0.0, error=None)
    jobs.put((pid, str(body.get("mode", "auto")), str(body.get("quality", "auto"))))
    return {"queued": True, "position": jobs.qsize()}


@app.put("/api/projects/{pid}/tour")
async def save_tour(pid: str, req: Request):
    p = _proj(pid)
    tour = await req.json()
    if not isinstance(tour, dict) or "nodes" not in tour:
        raise HTTPException(400, "tour inválido")
    pipeline.write_json(p / "tour" / "tour.json", tour)
    return {"ok": True}


@app.get("/api/projects/{pid}/export.zip")
def export_zip(pid: str):
    p = _proj(pid)
    src = p / "tour"
    if not (src / "index.html").exists():
        raise HTTPException(404, "tour ainda não gerado")
    meta = pipeline.read_json(p / "project.json", {})
    zp = p / "export.zip"
    with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED) as z:
        for f in src.rglob("*"):
            if f.is_file() and "qa" not in f.relative_to(src).parts:
                z.write(f, f"{_slug(meta.get('name', pid))}/{f.relative_to(src)}")
    return FileResponse(zp, filename=f"tour-{_slug(meta.get('name', pid))}.zip")


@app.post("/api/projects/{pid}/publish")
def publish(pid: str):
    """Copia o tour para a pasta de tours do site (padrão: ../tours/<slug>)."""
    p = _proj(pid)
    meta = pipeline.read_json(p / "project.json", {})
    slug = _slug(meta.get("name", pid))
    dst = SITE_TOURS / slug
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(p / "tour", dst, ignore=shutil.ignore_patterns("qa"))
    return {"ok": True, "path": str(dst), "url_path": f"/tours/{slug}/index.html"}


@app.get("/tours/{pid}/{path:path}")
def tour_file(pid: str, path: str):
    base = (_proj(pid) / "tour").resolve()
    f = (base / (path or "index.html")).resolve()
    if base not in f.parents and f != base or not f.is_file():
        raise HTTPException(404)
    return FileResponse(f, headers={"Cache-Control": "no-cache"})


app.mount("/viewer", StaticFiles(directory=ROOT / "viewer"), name="viewer")
app.mount("/app", StaticFiles(directory=ROOT / "web", html=True), name="web")


@app.get("/")
def root():
    return RedirectResponse("/app/")
