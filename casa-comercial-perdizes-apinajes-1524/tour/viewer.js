// Visualizador de tours — carrega tour.json e abre a modalidade correspondente.
const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const TOUR_URL = params.get("tour") || "tour.json";
const BASE = new URL(TOUR_URL, location.href);
const gsap = window.gsap;

export const ui = {
  edit: params.get("edit") === "1",
  url: (p) => new URL(p, BASE).href,
  hotspots: $("#hotspots"),
  stage: $("#stage"),
  setBadge(html, title = "") { $("#badge").innerHTML = html; $("#badge").title = title; },
  setTitle(t) { $("#scene-title").textContent = t || ""; },
  loader(frac, text) {
    if (text) $("#loader-text").textContent = text;
    if (frac != null) $("#loader-bar").style.width = `${Math.round(frac * 100)}%`;
  },
  hideLoader() { const l = $("#loader"); l.style.opacity = 0; setTimeout(() => l.remove(), 500); },
  fade(to, d = 0.35) { return new Promise((r) => gsap.to("#fade", { opacity: to, duration: d, ease: "power2.inOut", onComplete: r })); },
  error(msg) { const e = $("#error"); e.textContent = msg; e.classList.remove("hidden"); },
  setHelp(html) { $("#help").innerHTML = html; },
  // grupos: [{name, items:[{id, thumb, label}]}]
  setRooms(groups, current, onSelect) {
    const nav = $("#rooms");
    nav.innerHTML = "";
    for (const g of groups) {
      const h = document.createElement("h4"); h.textContent = g.name; nav.appendChild(h);
      const row = document.createElement("div"); row.className = "row";
      for (const it of g.items) {
        const b = document.createElement("button");
        b.dataset.id = it.id;
        b.innerHTML = `<img loading="lazy" alt="" src="${it.thumb}"><span>${it.label || ""}</span>`;
        b.onclick = () => { onSelect(it.id); nav.classList.add("hidden"); };
        if (it.id === current) b.classList.add("current");
        row.appendChild(b);
      }
      nav.appendChild(row);
    }
  },
  markRoom(id) { document.querySelectorAll("#rooms button").forEach((b) => b.classList.toggle("current", b.dataset.id === id)); },
  enableDoll(cb) { const b = $("#btn-doll"); b.classList.remove("hidden"); b.onclick = () => b.classList.toggle("active", cb()); },
  makeHotspot(label, onClick) {
    const el = document.createElement("div");
    el.className = "hs" + (ui.edit ? " edit" : "");
    el.innerHTML = `<label></label>`;
    el.querySelector("label").textContent = label || "";
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
    ui.hotspots.appendChild(el);
    return el;
  },
  clearHotspots() { ui.hotspots.innerHTML = ""; },
  save(tour) { window.parent?.postMessage({ type: "tour3d-save", tour }, "*"); },
};

$("#btn-rooms").onclick = () => { $("#rooms").classList.toggle("hidden"); $("#help").classList.add("hidden"); };
$("#btn-help").onclick = () => { $("#help").classList.toggle("hidden"); $("#rooms").classList.add("hidden"); };
$("#btn-fs").onclick = () => {
  const d = document;
  if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
  else {
    const el = d.documentElement;
    (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
  }
};
ui.stage.addEventListener("pointerdown", () => { $("#rooms").classList.add("hidden"); $("#help").classList.add("hidden"); });

async function main() {
  let tour;
  try {
    const r = await fetch(TOUR_URL, { cache: "no-cache" });
    tour = await r.json();
  } catch (e) {
    ui.error("Não foi possível carregar o tour (tour.json).");
    return;
  }
  document.title = tour.title ? `${tour.title} — Tour virtual` : "Tour virtual";
  const mod = tour.mode === 1 ? "./photo.js" : tour.mode === 2 ? "./pano.js" : "./splat.js";
  try {
    const m = await import(mod);
    await m.start(tour, ui);
  } catch (e) {
    console.error(e);
    ui.error("Falha ao abrir o tour: " + (e.message || e));
  }
}
main();
