// Modo 2 — Tour panorâmico 360°.
import * as THREE from "three";

const gsap = window.gsap;

// direção no mundo para (longitude, latitude) da imagem equiretangular
// (mesma convenção do construtor: lon = (x/w - 0.5)·2π, lat = (0.5 - y/h)·π)
export function dir(lon, lat) {
  return new THREE.Vector3(-Math.cos(lon) * Math.cos(lat), Math.sin(lat), -Math.sin(lon) * Math.cos(lat));
}

export async function start(tour, ui) {
  const nodes = tour.nodes;
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  ui.stage.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.1, 1000);
  const loader = new THREE.TextureLoader();
  const maxTex = renderer.capabilities.maxTextureSize;

  function sphere() {
    const g = new THREE.SphereGeometry(500, 96, 48);
    g.scale(-1, 1, 1);
    const m = new THREE.MeshBasicMaterial({ transparent: true, opacity: 1, depthWrite: false });
    const mesh = new THREE.Mesh(g, m);
    scene.add(mesh);
    return mesh;
  }
  let cur = sphere(), nxt = sphere();
  nxt.visible = false;

  const cache = new Map();
  const tex = (url) => {
    if (!cache.has(url)) cache.set(url, new Promise((res, rej) => loader.load(url, (t) => {
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; res(t);
    }, undefined, rej)));
    return cache.get(url);
  };

  async function show(mesh, node) {
    // prévia leve primeiro, depois a versão em alta (se a GPU suportar)
    mesh.material.map = await tex(ui.url(node.preview || node.image));
    mesh.material.needsUpdate = true;
    mesh.userData.node = node;
    if (node.preview && maxTex >= 4096) {
      tex(ui.url(node.image)).then((t) => {
        if (mesh.userData.node === node) { mesh.material.map = t; mesh.material.needsUpdate = true; }
      }).catch(() => {});
    }
  }

  // ---------- câmera ----------
  const view = { lon: 0, lat: 0, fov: 75 };
  function applyView() {
    view.lat = THREE.MathUtils.clamp(view.lat, -1.45, 1.45);
    camera.fov = view.fov; camera.updateProjectionMatrix();
    camera.lookAt(dir(view.lon, view.lat));
  }

  let curNode = null, busy = false, hs = [];
  function buildHotspots() {
    ui.clearHotspots();
    hs = (curNode.links || []).map((l) => ({
      l, v: dir(l.yaw, l.pitch ?? -0.25),
      el: ui.makeHotspot(byId[l.to]?.title || "Ir", () => go(l.to, l)),
    }));
  }
  const tmp = new THREE.Vector3();
  function placeHotspots() {
    for (const h of hs) {
      tmp.copy(h.v).multiplyScalar(10).project(camera);
      const vis = tmp.z < 1 && Math.abs(tmp.x) < 1.2 && Math.abs(tmp.y) < 1.2;
      h.el.style.display = vis ? "" : "none";
      if (vis) h.el.style.transform = `translate(${(tmp.x + 1) / 2 * innerWidth}px, ${(1 - tmp.y) / 2 * innerHeight}px)`;
    }
  }

  async function go(id, link) {
    if (busy || !byId[id] || id === curNode?.id) return;
    busy = true;
    ui.clearHotspots(); hs = [];
    const node = byId[id];
    await show(nxt, node);
    nxt.material.opacity = 0; nxt.visible = true;
    scene.remove(nxt); scene.add(nxt);
    const tl = gsap.timeline();
    if (link) {
      // gira para o ponto e "avança" (zoom) enquanto o próximo panorama aparece
      const dl = Math.atan2(Math.sin(link.yaw - view.lon), Math.cos(link.yaw - view.lon));
      tl.to(view, { lon: view.lon + dl, lat: 0, duration: 0.45, ease: "power2.inOut", onUpdate: applyView });
      tl.to(view, { fov: 45, duration: 0.6, ease: "power2.in", onUpdate: applyView });
      tl.to(nxt.material, { opacity: 1, duration: 0.5 }, "-=0.3");
      tl.add(() => { view.fov = 75; view.lon = node.yaw0 ?? view.lon; applyView(); });
    } else {
      tl.to(nxt.material, { opacity: 1, duration: 0.6 });
      tl.add(() => { view.lon = node.yaw0 ?? 0; view.lat = 0; applyView(); });
    }
    await tl.then();
    [cur, nxt] = [nxt, cur];
    nxt.visible = false;
    curNode = node;
    onScene();
    busy = false;
  }

  function onScene() {
    ui.setTitle(curNode.title);
    ui.markRoom(curNode.id);
    buildHotspots();
    for (const l of curNode.links || []) if (byId[l.to]) tex(ui.url(byId[l.to].preview || byId[l.to].image));
    if (ui.edit) refreshEditor();
  }

  // ---------- interação: mouse, toque, teclado ----------
  const el = renderer.domElement;
  const pointers = new Map();
  let last = null, pinch0 = null, downAt = null, vel = { lon: 0, lat: 0 };
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = { x: e.clientX, y: e.clientY };
    downAt = { x: e.clientX, y: e.clientY };
    vel = { lon: 0, lat: 0 };
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch0 = { d: Math.hypot(a.x - b.x, a.y - b.y), fov: view.fov }; }
  });
  el.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinch0) {
      const [a, b] = [...pointers.values()];
      view.fov = THREE.MathUtils.clamp(pinch0.fov * pinch0.d / Math.hypot(a.x - b.x, a.y - b.y), 30, 100);
    } else if (last) {
      const k = (view.fov / 75) * 0.0045;
      vel.lon = -(e.clientX - last.x) * k; vel.lat = (e.clientY - last.y) * k;
      view.lon += vel.lon; view.lat += vel.lat;
      last = { x: e.clientX, y: e.clientY };
    }
    applyView();
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch0 = null;
    if (!pointers.size) last = null;
    if (ui.edit && placing && downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 6) placeAt(e.clientX, e.clientY);
  };
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  el.addEventListener("wheel", (e) => { e.preventDefault(); view.fov = THREE.MathUtils.clamp(view.fov + e.deltaY * 0.04, 30, 100); applyView(); }, { passive: false });
  const keys = new Set();
  addEventListener("keydown", (e) => keys.add(e.key));
  addEventListener("keyup", (e) => keys.delete(e.key));
  addEventListener("resize", () => { camera.aspect = innerWidth / innerHeight; renderer.setSize(innerWidth, innerHeight); applyView(); });

  // ---------- editor ----------
  let placing = false;
  const bar = document.getElementById("editbar");
  function refreshEditor() {
    bar.classList.remove("hidden");
    const opts = nodes.filter((n) => n.id !== curNode.id).map((n) => `<option value="${n.id}">${n.title}</option>`).join("");
    bar.innerHTML = `<b>Editor do tour 360°</b>
      <label>Nome do ambiente<input id="e-title" value="${(curNode.title || "").replace(/"/g, "&quot;")}"></label>
      <label>Ponto leva para<select id="e-to">${opts}</select></label>
      <button id="e-add">${placing ? "Clique no panorama…" : "+ Adicionar ponto"}</button>
      <button id="e-start">Usar esta direção como vista inicial</button>
      <button id="e-clear" class="warn">Remover pontos deste ambiente</button>
      <button id="e-save">Salvar tour</button>`;
    bar.querySelector("#e-title").onchange = (e) => { curNode.title = e.target.value; ui.setTitle(curNode.title); };
    bar.querySelector("#e-add").onclick = () => { placing = true; refreshEditor(); };
    bar.querySelector("#e-start").onclick = () => { curNode.yaw0 = +view.lon.toFixed(4); };
    bar.querySelector("#e-clear").onclick = () => { curNode.links = []; buildHotspots(); };
    bar.querySelector("#e-save").onclick = () => ui.save(tour);
  }
  const ray = new THREE.Raycaster();
  function placeAt(px, py) {
    ray.setFromCamera(new THREE.Vector2((px / innerWidth) * 2 - 1, -(py / innerHeight) * 2 + 1), camera);
    const d = ray.ray.direction;
    const lat = Math.asin(d.y), lon = Math.atan2(-d.z, -d.x);
    const to = bar.querySelector("#e-to")?.value;
    if (to) (curNode.links ||= []).push({ to, yaw: +lon.toFixed(4), pitch: +lat.toFixed(4), manual: true });
    placing = false;
    buildHotspots(); refreshEditor();
  }

  // ---------- início ----------
  ui.setBadge("<b>Tour 360°</b> · panoramas reais", "Cada ambiente é uma fotografia 360° real, sem reconstrução 3D.");
  ui.setHelp(`<h3>Como navegar</h3><p>Arraste para olhar em volta (360°).</p>
    <p>Toque nos <b>círculos</b> para ir ao próximo ambiente, ou use <b>Ambientes</b>.</p>
    <p>Roda do mouse ou pinça: zoom · <kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd>: girar.</p>`);
  ui.setRooms([{ name: "Ambientes", items: nodes.map((n) => ({ id: n.id, thumb: ui.url(n.preview || n.image), label: n.title })) }],
    tour.start, (id) => go(id));
  renderer.setSize(innerWidth, innerHeight);
  ui.loader(0.3, "Carregando panorama…");
  curNode = byId[tour.start] || nodes[0];
  await show(cur, curNode);
  view.lon = curNode.yaw0 ?? 0;
  applyView();
  onScene();
  ui.hideLoader();

  let t = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.05, (now - t) / 1000); t = now;
    if (!pointers.size && (Math.abs(vel.lon) > 1e-5 || Math.abs(vel.lat) > 1e-5)) {
      view.lon += vel.lon; view.lat += vel.lat; vel.lon *= 0.92; vel.lat *= 0.92; applyView();
    }
    const s = 1.4 * dt;
    if (keys.has("ArrowLeft")) { view.lon -= s; applyView(); }
    if (keys.has("ArrowRight")) { view.lon += s; applyView(); }
    if (keys.has("ArrowUp")) { view.lat += s; applyView(); }
    if (keys.has("ArrowDown")) { view.lat -= s; applyView(); }
    placeHotspots();
    renderer.render(scene, camera);
  });
}
