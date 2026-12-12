"""Linha de comando.

  python -m tour3d.cli serve [--port 8765]          # painel web
  python -m tour3d.cli hardware                      # mostra o hardware detectado
  python -m tour3d.cli analyze fotos/*.jpg video.mp4 # só a análise de qualidade
  python -m tour3d.cli new "Nome do imóvel" arquivos... [--mode auto|1|2|3]
  python -m tour3d.cli build workspace/<projeto> [--mode auto] [--quality auto|fast|high]
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
import uuid
from pathlib import Path


def main(argv=None):
    ap = argparse.ArgumentParser(prog="tour3d")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8765)
    sub.add_parser("hardware")
    a = sub.add_parser("analyze")
    a.add_argument("files", nargs="+")
    b = sub.add_parser("build")
    b.add_argument("project")
    b.add_argument("--mode", default="auto")
    b.add_argument("--quality", default="auto")
    n = sub.add_parser("new")
    n.add_argument("name")
    n.add_argument("files", nargs="+")
    n.add_argument("--mode", default="auto")
    n.add_argument("--quality", default="auto")
    n.add_argument("--workspace", default=str(Path(__file__).resolve().parent.parent / "workspace"))
    args = ap.parse_args(argv)

    if args.cmd == "serve":
        import uvicorn

        print(f"Painel: http://{args.host}:{args.port}/")
        uvicorn.run("tour3d.server:app", host=args.host, port=args.port, log_level="warning")
    elif args.cmd == "hardware":
        from .hardware import detect

        print(json.dumps(detect().to_dict(), indent=2, ensure_ascii=False))
    elif args.cmd == "analyze":
        from .quality import analyze, public

        print(json.dumps(public(analyze([Path(f) for f in args.files])), indent=1, ensure_ascii=False))
    elif args.cmd == "build":
        from .pipeline import build_project

        r = build_project(Path(args.project), args.mode if args.mode == "auto" else int(args.mode), args.quality)
        print(json.dumps(r, indent=1, ensure_ascii=False, default=str))
    elif args.cmd == "new":
        from .pipeline import build_project, write_json
        from .server import _slug

        pid = f"{_slug(args.name)}-{uuid.uuid4().hex[:6]}"
        proj = Path(args.workspace) / pid
        (proj / "uploads").mkdir(parents=True)
        for f in args.files:
            shutil.copy2(f, proj / "uploads" / Path(f).name)
        write_json(proj / "project.json", {"id": pid, "name": args.name, "created": time.time()})
        r = build_project(proj, args.mode if args.mode == "auto" else int(args.mode), args.quality)
        print(json.dumps(r, indent=1, ensure_ascii=False, default=str))
        print(f"Tour: {proj / 'tour' / 'index.html'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
