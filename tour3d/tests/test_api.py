"""Teste de ponta a ponta da API com fotos reais (pasta em TOUR3D_TEST_PHOTOS)."""
import glob
import os
import time

from fastapi.testclient import TestClient


def test_flow():
    from tour3d.server import app

    photos = sorted(glob.glob(os.path.join(os.environ["TOUR3D_TEST_PHOTOS"], "*")))
    c = TestClient(app)
    p = c.post("/api/projects", json={"name": "Teste Laje Comercial"}).json()
    pid = p["id"]
    files = [("files", (os.path.basename(f), open(f, "rb"), "image/jpeg")) for f in photos]
    assert c.post(f"/api/projects/{pid}/files", files=files).status_code == 200
    a = c.post(f"/api/projects/{pid}/analyze").json()
    print("recomendado:", a["recommended"], {k: v["viable"] for k, v in a["modes"].items()})
    assert c.post(f"/api/projects/{pid}/build", json={"mode": "auto"}).status_code == 200
    t0 = time.time()
    while True:
        st = c.get(f"/api/projects/{pid}").json()["status"]
        if st["state"] in ("done", "error"):
            break
        assert time.time() - t0 < 600
        time.sleep(2)
    info = c.get(f"/api/projects/{pid}").json()
    print("estado:", st["state"], st.get("error"), "relatório:", info["report"])
    assert st["state"] == "done"
    assert c.get(f"/tours/{pid}/index.html").status_code == 200
    assert c.get(f"/tours/{pid}/tour.json").json()["mode"] == info["report"]["mode"]
    # nada fora da pasta do tour pode ser lido (uploads, project.json…)
    assert c.get(f"/tours/{pid}/../project.json").status_code != 200
    assert c.get(f"/tours/{pid}/%2e%2e/project.json").status_code != 200
    assert c.get(f"/tours/{pid}/..%2fuploads%2f1.jpg").status_code != 200
    z = c.get(f"/api/projects/{pid}/export.zip")
    assert z.status_code == 200 and len(z.content) > 1000
    print("zip:", len(z.content) // 1024, "KB")
