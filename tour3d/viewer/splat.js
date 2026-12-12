// Modo 3 — Tour 3D real (Gaussian Splatting) com navegação em primeira pessoa e visão geral.
import * as THREE from "three";
import { SparkRenderer, SplatMesh, SplatEdit, SplatEditSdf, SplatEditSdfType, SplatEditRgbaBlendMode } from "@sparkjsdev/spark";

const gsap = window.gsap;
const ALLOWED_RADIUS = 1.6; // só caminha até 1,6 m de algum ponto onde houve captura

export async function start(tour, ui) {
  const renderer = new THREE.WebGLRenderer({ antialias: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setClearColor(0x0d0d0f);
  ui.stage.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 200);
  camera.rotation.order = "YXZ";
  scene.add(new SparkRenderer({ renderer }));

  const nodes = tour.nodes || [];
  const b = tour.bounds;
  const eye = tour.eye_height ?? 1.5;

  // ---------- recorte do teto para a visão geral ----------
  const cutY = Math.max(eye + 0.3, (b?.ceiling ?? 2.6) - 0.25);
  const cutBox = new SplatEditSdf({ type: SplatEditSdfType.BOX, opacity: 1 });
  cutBox.position.set(0, cutY + 50, 0);
  cutBox.scale.set(500, 50, 500);
  const cut = new SplatEdit({ rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY, sdfs: [cutBox] });
  scene.add(cut);

  // ---------- carrega a cena ----------
  ui.loader(0, "Carregando modelo 3D…");
  const splat = new SplatMesh({
    url: ui.url(tour.scene),
    onProgress: (e) => e.total && ui.loader(e.loaded / e.total, `Carregando modelo 3D… ${(e.loaded / 1e6).toFixed(1)} MB`),
  });
  scene.add(splat);
  await splat.initialized;

  // ---------- pontos de navegação (posições reais das fotos) ----------
  const markers = new THREE.Group();
  scene.add(markers);
  const ringGeo = new THREE.RingGeometry(0.17, 0.24, 40).rotateX(-Math.PI / 2);
  const dotGeo = new THREE.CircleGeometry(0.07, 24).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false });
  for (const n of nodes) {
    const g = new THREE.Group();
    g.add(new THREE.Mesh(ringGeo, mat), new THREE.Mesh(dotGeo, mat));
    g.position.set(n.pos[0], 0.02, n.pos[2]);
    g.renderOrder = 10;
    g.children.forEach((c) => (c.renderOrder = 10));
    g.userData.node = n;
    markers.add(g);
  }
  const cursor = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.26, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthTest: false }));
  cursor.renderOrder = 11; cursor.visible = false;
  scene.add(cursor);

  // ---------- estado da câmera ----------
  const st = { x: 0, y: eye, z: 0, yaw: 0, pitch: 0 };
  const startNode = nodes[0];
  if (startNode) Object.assign(st, { x: startNode.pos[0], y: startNode.pos[1], z: startNode.pos[2], yaw: startNode.yaw });
  let mode = "walk";
  const orbit = { theta: 0.8, phi: 0.95, r: 8, tx: 0, ty: 0, tz: 0 };
  if (b) {
    orbit.tx = (b.min[0] + b.max[0]) / 2; orbit.tz = (b.min[2] + b.max[2]) / 2; orbit.ty = 0.5;
    orbit.r = Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]) * 1.15 + 2;
  }

  function apply() {
    if (mode === "walk") {
      camera.position.set(st.x, st.y, st.z);
      camera.rotation.set(st.pitch, st.yaw, 0);
    } else {
      const { theta, phi, r, tx, ty, tz } = orbit;
      camera.position.set(tx + r * Math.sin(phi) * Math.sin(theta), ty + r * Math.cos(phi), tz + r * Math.sin(phi) * Math.cos(theta));
      camera.lookAt(tx, ty, tz);
    }
  }

  function nearestAllowed(x, z) {
    if (!nodes.length) return [x, z];
    let best = null, bd = Infinity;
    for (const n of nodes) { const d = Math.hypot(x - n.pos[0], z - n.pos[2]); if (d < bd) { bd = d; best = n; } }
    if (bd <= ALLOWED_RADIUS) return [x, z];
    const k = ALLOWED_RADIUS / bd;
    return [best.pos[0] + (x - best.pos[0]) * k, best.pos[2] + (z - best.pos[2]) * k];
  }

  function moveTo(x, z, yaw) {
    [x, z] = nearestAllowed(x, z);
    const tw = { x, z, duration: Math.min(1.4, 0.35 + Math.hypot(x - st.x, z - st.z) * 0.35), ease: "power2.inOut", onUpdate: apply };
    if (yaw != null) {
      const dy = Math.atan2(Math.sin(yaw - st.yaw), Math.cos(yaw - st.yaw));
      tw.yaw = st.yaw + dy;
    }
    gsap.to(st, tw);
  }

  function goNode(n) {
    if (mode !== "walk") return exitDoll(n);
    moveTo(n.pos[0], n.pos[2], n.yaw);
    ui.setTitle(roomLabel(n));
  }
  const roomLabel = (n) => (tour.rooms?.[n.room]?.name) || `Ambiente ${n.room + 1}`;

  // ---------- visão geral (dollhouse) ----------
  function enterDoll() {
    mode = "doll";
    cursor.visible = false;
    gsap.to(cutBox, { opacity: 0, duration: 0.6 });
    const from = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    orbit.theta = st.yaw + Math.PI;
    const p = { k: 0 };
    const q0 = camera.quaternion.clone();
    gsap.to(p, {
      k: 1, duration: 1.2, ease: "power2.inOut",
      onUpdate: () => {
        apply();
        const to = camera.position.clone(), qt = camera.quaternion.clone();
        camera.position.set(from.x + (to.x - from.x) * p.k, from.y + (to.y - from.y) * p.k, from.z + (to.z - from.z) * p.k);
        camera.quaternion.copy(q0).slerp(qt, p.k);
      },
    });
    ui.setTitle("Visão geral");
    return true;
  }
  function exitDoll(n) {
    const target = n || nodes.reduce((a, c) => (Math.hypot(c.pos[0] - orbit.tx, c.pos[2] - orbit.tz) < Math.hypot(a.pos[0] - orbit.tx, a.pos[2] - orbit.tz) ? c : a), nodes[0]);
    gsap.to(cutBox, { opacity: 1, duration: 0.6, delay: 0.6 });
    const from = camera.position.clone(), q0 = camera.quaternion.clone();
    Object.assign(st, { x: target.pos[0], y: target.pos[1], z: target.pos[2], yaw: target.yaw, pitch: 0 });
    mode = "walk";
    apply();
    const to = camera.position.clone(), qt = camera.quaternion.clone();
    const p = { k: 0 };
    mode = "anim";
    gsap.to(p, {
      k: 1, duration: 1.2, ease: "power2.inOut",
      onUpdate: () => { camera.position.lerpVectors(from, to, p.k); camera.quaternion.copy(q0).slerp(qt, p.k); },
      onComplete: () => { mode = "walk"; apply(); },
    });
    document.getElementById("btn-doll").classList.remove("active");
    ui.setTitle(roomLabel(target));
    return false;
  }
  if (nodes.length && b) ui.enableDoll(() => (mode === "walk" ? enterDoll() : exitDoll()));

  // ---------- interação ----------
  const el = renderer.domElement;
  const ray = new THREE.Raycaster();
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const ndc = (x, y) => new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
  const pointers = new Map();
  let last = null, down = null, pinch0 = null;
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = { x: e.clientX, y: e.clientY }; down = { x: e.clientX, y: e.clientY, t: performance.now() };
    if (pointers.size === 2) { const [a, c] = [...pointers.values()]; pinch0 = { d: Math.hypot(a.x - c.x, a.y - c.y), r: orbit.r, fov: camera.fov }; }
  });
  el.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) { hover(e); return; }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinch0) {
      const [a, c] = [...pointers.values()];
      const s = pinch0.d / Math.hypot(a.x - c.x, a.y - c.y);
      if (mode === "doll") orbit.r = THREE.MathUtils.clamp(pinch0.r * s, 2, 60);
      else { camera.fov = THREE.MathUtils.clamp(pinch0.fov * s, 35, 90); camera.updateProjectionMatrix(); }
      apply(); return;
    }
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    last = { x: e.clientX, y: e.clientY };
    if (mode === "walk") {
      st.yaw += dx * 0.004; st.pitch = THREE.MathUtils.clamp(st.pitch + dy * 0.004, -1.3, 1.3);
    } else if (mode === "doll") {
      orbit.theta -= dx * 0.006; orbit.phi = THREE.MathUtils.clamp(orbit.phi - dy * 0.005, 0.15, 1.45);
    }
    apply();
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch0 = null;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6 && performance.now() - down.t < 500) click(e);
    if (!pointers.size) { last = null; down = null; }
  };
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (mode === "doll") orbit.r = THREE.MathUtils.clamp(orbit.r * Math.exp(e.deltaY * 0.001), 2, 60);
    else { camera.fov = THREE.MathUtils.clamp(camera.fov + e.deltaY * 0.03, 35, 90); camera.updateProjectionMatrix(); }
    apply();
  }, { passive: false });

  function hover(e) {
    if (mode !== "walk" || e.pointerType !== "mouse") return;
    ray.setFromCamera(ndc(e.clientX, e.clientY), camera);
    const p = new THREE.Vector3();
    if (ray.ray.intersectPlane(floor, p) && p.distanceTo(camera.position) < 12) {
      const [x, z] = nearestAllowed(p.x, p.z);
      cursor.position.set(x, 0.02, z); cursor.visible = true;
    } else cursor.visible = false;
  }
  function click(e) {
    ray.setFromCamera(ndc(e.clientX, e.clientY), camera);
    const hit = ray.intersectObjects(markers.children, true)[0];
    if (hit) { let o = hit.object; while (!o.userData.node) o = o.parent; return goNode(o.userData.node); }
    if (mode !== "walk") return;
    const p = new THREE.Vector3();
    if (ray.ray.intersectPlane(floor, p) && p.distanceTo(camera.position) < 12) moveTo(p.x, p.z);
  }
  const keys = new Set();
  addEventListener("keydown", (e) => keys.add(e.key.toLowerCase()));
  addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
  addEventListener("resize", () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

  // ---------- interface ----------
  const q = tour.quality || {};
  ui.setBadge(`<b>Tour 3D</b> · reconstrução real${q.psnr_test ? ` · fidelidade ${q.psnr_test} dB` : ""}`,
    `Reconstruído por fotogrametria + Gaussian Splatting a partir de ${q.registered ?? "?"} imagens reais. Áreas não capturadas não são exibidas nem inventadas.`);
  ui.setHelp(`<h3>Como navegar</h3>
    <p><b>Arraste</b> para olhar em volta. <b>Clique/toque no piso</b> ou nos <b>círculos</b> para caminhar.</p>
    <p>Teclado: <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> ou setas para andar.</p>
    <p><b>Visão geral</b>: vista de cima do imóvel, sem o teto (arraste para girar, roda/pinça para zoom).</p>
    <p style="opacity:.7">Só é possível andar nas áreas que foram efetivamente filmadas/fotografadas.</p>`);
  const groups = {};
  for (const n of nodes) (groups[n.room] ||= []).push(n);
  ui.setRooms(Object.entries(groups).map(([r, ns]) => ({
    name: tour.rooms?.[r]?.name || `Ambiente ${+r + 1}`,
    items: ns.map((n) => ({ id: n.id, thumb: ui.url(n.thumb), label: "" })),
  })), startNode?.id, (id) => goNode(nodes.find((n) => n.id === id)));
  if (startNode) ui.setTitle(roomLabel(startNode));
  renderer.setSize(innerWidth, innerHeight);
  apply();
  ui.hideLoader();

  let t = performance.now();
  const fwd = new THREE.Vector3(), right = new THREE.Vector3();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.05, (now - t) / 1000); t = now;
    if (mode === "walk") {
      let mx = 0, mz = 0, turn = 0;
      if (keys.has("w") || keys.has("arrowup")) mz += 1;
      if (keys.has("s") || keys.has("arrowdown")) mz -= 1;
      if (keys.has("a")) mx -= 1;
      if (keys.has("d")) mx += 1;
      if (keys.has("arrowleft")) turn += 1;
      if (keys.has("arrowright")) turn -= 1;
      if (mx || mz || turn) {
        st.yaw += turn * 1.6 * dt;
        fwd.set(-Math.sin(st.yaw), 0, -Math.cos(st.yaw)); right.set(Math.cos(st.yaw), 0, -Math.sin(st.yaw));
        const sp = 1.4 * dt;
        [st.x, st.z] = nearestAllowed(st.x + (fwd.x * mz + right.x * mx) * sp, st.z + (fwd.z * mz + right.z * mx) * sp);
        apply();
      }
    }
    renderer.render(scene, camera);
  });
}
