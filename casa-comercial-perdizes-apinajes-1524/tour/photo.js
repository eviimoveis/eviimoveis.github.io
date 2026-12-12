// Modo 1 — Tour fotográfico: fotos reais, transições suaves, paralaxe discreta.
import * as THREE from "three";

const gsap = window.gsap;

const VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4((modelMatrix * vec4(position, 1.0)).xy, 0.0, 1.0); }`;
const FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D map, depthMap;
uniform float hasDepth, strength, zoom, opacity;
uniform vec2 offset, center, uvScale;
void main(){
  vec2 uv = center + (vUv - 0.5) * uvScale / zoom;
  if (hasDepth > 0.5) {
    float d = texture2D(depthMap, uv).r;
    uv -= offset * (d - 0.5) * strength;
  }
  uv = clamp(uv, vec2(0.0005), vec2(0.9995));
  vec4 c = texture2D(map, uv);
  gl_FragColor = vec4(c.rgb, opacity);
  #include <colorspace_fragment>
}`;

export async function start(tour, ui) {
  const nodes = tour.nodes;
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x0d0d0f);
  ui.stage.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const cam = new THREE.Camera();
  const loader = new THREE.TextureLoader();
  const texCache = new Map();

  function loadTex(url, srgb = true) {
    if (!texCache.has(url)) {
      texCache.set(url, new Promise((res, rej) => loader.load(url, (t) => {
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
        res(t);
      }, undefined, rej)));
    }
    return texCache.get(url);
  }

  function makeLayer() {
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthTest: false,
      uniforms: {
        map: { value: null }, depthMap: { value: null }, hasDepth: { value: 0 }, strength: { value: tour.parallax ?? 0.012 },
        zoom: { value: 1 }, opacity: { value: 1 }, offset: { value: new THREE.Vector2() },
        center: { value: new THREE.Vector2(0.5, 0.5) }, uvScale: { value: new THREE.Vector2(1, 1) },
      },
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
    return { mesh, u: mat.uniforms, node: null, fit: "cover", sx: 1, sy: 1 };
  }
  let cur = makeLayer();
  let nxt = makeLayer();
  nxt.mesh.visible = false;

  function fitLayer(L) {
    if (!L.node) return;
    const sa = innerWidth / innerHeight, ia = L.node.w / L.node.h;
    L.fit = Math.abs(Math.log(ia / sa)) < 0.35 ? "cover" : "contain";
    if (L.fit === "cover") {
      L.u.uvScale.value.set(ia > sa ? sa / ia : 1, ia > sa ? 1 : ia / sa);
      L.sx = L.sy = 1;
    } else {
      L.u.uvScale.value.set(1, 1);
      L.sx = ia < sa ? ia / sa : 1; L.sy = ia < sa ? 1 : sa / ia;
    }
    L.mesh.scale.set(L.sx, L.sy, 1);
  }

  async function assign(L, node) {
    L.node = node;
    L.u.map.value = await loadTex(ui.url(node.image));
    L.u.hasDepth.value = 0;
    if (node.depth) {
      try { L.u.depthMap.value = await loadTex(ui.url(node.depth), false); L.u.hasDepth.value = 1; } catch {}
    }
    L.u.zoom.value = 1; L.u.center.value.set(0.5, 0.5); L.u.opacity.value = 1;
    fitLayer(L);
  }

  // imagem (u,v em 0..1, v para baixo) -> pixels de tela
  function imgToScreen(L, x, y) {
    const u = L.u, vy = 1 - y;
    const qx = ((x - u.center.value.x) * u.zoom.value) / u.uvScale.value.x + 0.5;
    const qy = ((vy - u.center.value.y) * u.zoom.value) / u.uvScale.value.y + 0.5;
    const nx = (qx - 0.5) * 2 * L.sx, ny = (qy - 0.5) * 2 * L.sy;
    return [((nx + 1) / 2) * innerWidth, ((1 - ny) / 2) * innerHeight, qx >= 0 && qx <= 1 && qy >= 0 && qy <= 1];
  }
  function screenToImg(L, px, py) {
    const u = L.u;
    const nx = (px / innerWidth) * 2 - 1, ny = 1 - (py / innerHeight) * 2;
    const qx = nx / L.sx / 2 + 0.5, qy = ny / L.sy / 2 + 0.5;
    const x = u.center.value.x + ((qx - 0.5) * u.uvScale.value.x) / u.zoom.value;
    const vy = u.center.value.y + ((qy - 0.5) * u.uvScale.value.y) / u.zoom.value;
    return [x, 1 - vy];
  }

  // ---------- pontos de navegação ----------
  let hsEls = [];
  function buildHotspots() {
    ui.clearHotspots();
    hsEls = (cur.node.links || []).map((l) => {
      const t = byId[l.to];
      const el = ui.makeHotspot(t?.title || roomName(t) || "Ir", () => go(l.to, l));
      return { el, l };
    });
  }
  function placeHotspots() {
    for (const { el, l } of hsEls) {
      const [x, y, vis] = imgToScreen(cur, l.x, l.y);
      el.style.transform = `translate(${x}px, ${y}px)`;
      el.style.left = "0"; el.style.top = "0";
      el.style.display = vis ? "" : "none";
    }
  }

  const roomName = (n) => (n && tour.rooms?.find((r) => r.id === n.room)?.name) || "";
  let busy = false;

  async function go(id, link) {
    if (busy || id === cur.node.id) return;
    busy = true;
    const target = byId[id];
    nxt.mesh.visible = true;
    await assign(nxt, target);
    nxt.u.opacity.value = 0;
    nxt.u.zoom.value = link ? 0.92 : 1;
    scene.remove(nxt.mesh); scene.add(nxt.mesh); // desenha por cima
    ui.clearHotspots();
    const tl = gsap.timeline();
    if (link) {
      // "entra" na direção do ponto: zoom suave até a região em comum
      const fx = THREE.MathUtils.clamp(link.x, 0.2, 0.8), fy = THREE.MathUtils.clamp(1 - link.y, 0.2, 0.8);
      tl.to(cur.u.zoom, { value: link.zoom || 1.5, duration: 0.9, ease: "power2.in" }, 0);
      tl.to(cur.u.center.value, { x: fx, y: fy, duration: 0.9, ease: "power2.in" }, 0);
      tl.to(nxt.u.zoom, { value: 1, duration: 0.8, ease: "power2.out" }, 0.55);
    }
    tl.to(nxt.u.opacity, { value: 1, duration: link ? 0.55 : 0.6, ease: "power1.inOut" }, link ? 0.5 : 0);
    await tl.then();
    [cur, nxt] = [nxt, cur];
    nxt.mesh.visible = false;
    onScene();
    busy = false;
  }

  function onScene() {
    ui.setTitle(cur.node.title || roomName(cur.node));
    ui.markRoom(cur.node.id);
    buildHotspots();
    // pré-carrega vizinhos
    for (const l of cur.node.links || []) { const t = byId[l.to]; if (t) loadTex(ui.url(t.image)); }
    if (ui.edit) refreshEditor();
  }

  // ---------- interação ----------
  const target = new THREE.Vector2(), pos = new THREE.Vector2();
  let drag = null;
  const el = renderer.domElement;
  el.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") target.set(e.clientX / innerWidth - 0.5, -(e.clientY / innerHeight - 0.5));
    if (drag && cur.u.zoom.value > 1.001) {
      const u = cur.u;
      u.center.value.x -= ((e.clientX - drag.x) / innerWidth) * u.uvScale.value.x / u.zoom.value / cur.sx;
      u.center.value.y += ((e.clientY - drag.y) / innerHeight) * u.uvScale.value.y / u.zoom.value / cur.sy;
      clampCenter();
      drag = { x: e.clientX, y: e.clientY };
    } else if (drag && e.pointerType !== "mouse") {
      target.set((e.clientX - drag.x0) / innerWidth, -(e.clientY - drag.y0) / innerHeight);
    }
  });
  el.addEventListener("pointerleave", () => target.set(0, 0));
  el.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t: performance.now() };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointerup", (e) => {
    const click = drag && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6;
    drag = null;
    if (e.pointerType !== "mouse") target.set(0, 0);
    if (click && ui.edit && placing) placeAt(e.clientX, e.clientY);
  });
  function clampCenter() {
    const u = cur.u, hx = u.uvScale.value.x / u.zoom.value / 2, hy = u.uvScale.value.y / u.zoom.value / 2;
    u.center.value.x = THREE.MathUtils.clamp(u.center.value.x, hx, 1 - hx);
    u.center.value.y = THREE.MathUtils.clamp(u.center.value.y, hy, 1 - hy);
  }
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    const u = cur.u;
    const [ix, iy] = screenToImg(cur, e.clientX, e.clientY);
    const z = THREE.MathUtils.clamp(u.zoom.value * Math.exp(-e.deltaY * 0.0015), 1, 3);
    u.zoom.value = z;
    const [jx, jy] = screenToImg(cur, e.clientX, e.clientY);
    u.center.value.x += ix - jx; u.center.value.y -= iy - jy;
    if (z <= 1.001) u.center.value.set(0.5, 0.5); else clampCenter();
  }, { passive: false });
  el.addEventListener("dblclick", () => gsap.to(cur.u.zoom, { value: 1, duration: 0.4, onUpdate: () => cur.u.center.value.set(0.5, 0.5) }));
  const order = nodes.map((n) => n.id);
  addEventListener("keydown", (e) => {
    const i = order.indexOf(cur.node.id);
    if (e.key === "ArrowRight") go(order[(i + 1) % order.length]);
    if (e.key === "ArrowLeft") go(order[(i - 1 + order.length) % order.length]);
  });
  addEventListener("resize", () => { renderer.setSize(innerWidth, innerHeight); fitLayer(cur); fitLayer(nxt); });

  // ---------- editor (painel) ----------
  let placing = false;
  const bar = document.getElementById("editbar");
  function refreshEditor() {
    bar.classList.remove("hidden");
    const opts = nodes.filter((n) => n.id !== cur.node.id).map((n, i) => `<option value="${n.id}">${n.title || n.source || n.id}</option>`).join("");
    bar.innerHTML = `<b>Editor do tour</b>
      <label>Título desta foto<input id="e-title" value="${(cur.node.title || "").replace(/"/g, "&quot;")}"></label>
      <label>Ambiente<input id="e-room" value="${roomName(cur.node).replace(/"/g, "&quot;")}"></label>
      <label>Ponto leva para<select id="e-to">${opts}</select></label>
      <button id="e-add">${placing ? "Clique na foto…" : "+ Adicionar ponto"}</button>
      <button id="e-clear" class="warn">Remover pontos desta foto</button>
      <button id="e-save">Salvar tour</button>
      <div class="hint">Pontos automáticos aparecem quando duas fotos mostram o mesmo conteúdo.</div>`;
    bar.querySelector("#e-title").onchange = (e) => { cur.node.title = e.target.value; ui.setTitle(cur.node.title); };
    bar.querySelector("#e-room").onchange = (e) => { const r = tour.rooms.find((r) => r.id === cur.node.room); if (r) r.name = e.target.value; };
    bar.querySelector("#e-add").onclick = () => { placing = true; refreshEditor(); };
    bar.querySelector("#e-clear").onclick = () => { cur.node.links = []; buildHotspots(); };
    bar.querySelector("#e-save").onclick = () => ui.save(tour);
  }
  function placeAt(px, py) {
    const [x, y] = screenToImg(cur, px, py);
    const to = bar.querySelector("#e-to")?.value;
    if (to) (cur.node.links ||= []).push({ to, x: +x.toFixed(4), y: +y.toFixed(4), zoom: 1.4, manual: true });
    placing = false;
    buildHotspots(); refreshEditor();
  }

  // ---------- início ----------
  ui.setBadge("<b>Tour fotográfico</b> · fotos reais, não é reconstrução 3D",
    "As imagens são as fotografias originais do imóvel. Transições e leve efeito de profundidade são apenas visuais; nenhum ambiente foi reconstruído ou inventado.");
  ui.setHelp(`<h3>Como navegar</h3>
    <p>Toque nos <b>círculos</b> para ir até a próxima foto.</p>
    <p><b>Ambientes</b> mostra todas as fotos.</p>
    <p>Roda do mouse ou pinça: zoom · <kbd>←</kbd> <kbd>→</kbd>: foto anterior/próxima.</p>
    <p style="opacity:.7">Este é um tour fotográfico: as imagens são as fotos reais, sem reconstrução 3D.</p>`);
  const groups = (tour.rooms || [{ id: 0, name: "Fotos" }]).map((r) => ({
    name: r.name,
    items: nodes.filter((n) => (n.room ?? 0) === r.id).map((n) => ({ id: n.id, thumb: ui.url(n.thumb || n.image), label: n.title || "" })),
  }));
  ui.setRooms(groups, tour.start, (id) => go(id));
  renderer.setSize(innerWidth, innerHeight);
  ui.loader(0.3, "Carregando fotos…");
  await assign(cur, byId[tour.start] || nodes[0]);
  ui.loader(1);
  onScene();
  ui.hideLoader();

  renderer.setAnimationLoop(() => {
    pos.lerp(target, 0.06);
    cur.u.offset.value.copy(pos);
    nxt.u.offset.value.copy(pos);
    placeHotspots();
    renderer.render(scene, cam);
  });
}
