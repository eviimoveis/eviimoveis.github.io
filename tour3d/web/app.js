// Painel do Tour3D
const $ = (s) => document.querySelector(s);
const api = async (url, opt = {}) => {
  const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opt });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
};
let current = null, poll = null, lastState = null;
const fmtS = (s) => (s == null ? "—" : s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function loadSystem() {
  const s = await api("/api/system");
  const h = s.hardware;
  $("#hw").textContent = `Processamento: ${h.device === "cpu" ? "CPU (sem GPU)" : h.device_name} · ${h.cpu_threads} threads · ${h.ram_gb} GB RAM`;
}

async function loadProjects() {
  const list = await api("/api/projects");
  $("#projects").innerHTML = list.map((p) => {
    const st = p.status?.state;
    const lbl = { done: "pronto", running: "processando…", queued: "na fila", error: "erro", new: "novo" }[st] || "";
    return `<li data-id="${p.id}" class="${current === p.id ? "sel" : ""}">${esc(p.name)}<small>${lbl}</small></li>`;
  }).join("");
  document.querySelectorAll("#projects li").forEach((li) => (li.onclick = () => open(li.dataset.id)));
}

$("#new").onsubmit = async (e) => {
  e.preventDefault();
  const p = await api("/api/projects", { method: "POST", body: JSON.stringify({ name: $("#new-name").value }) });
  $("#new-name").value = "";
  await loadProjects();
  open(p.id);
};

async function open(id) {
  current = id; lastState = null;
  $("#empty").classList.add("hidden");
  $("#project").classList.remove("hidden");
  document.querySelectorAll("#projects li").forEach((li) => li.classList.toggle("sel", li.dataset.id === id));
  clearInterval(poll);
  await refresh(true);
  poll = setInterval(refresh, 2000);
}

async function refresh(first) {
  if (!current) return;
  const p = await api(`/api/projects/${current}`);
  $("#p-name").textContent = p.name;
  $("#files").innerHTML = p.files.map((f) => `<span>${esc(f.name)} <small>${(f.size / 1e6).toFixed(1)} MB</small> <b data-f="${esc(f.name)}" title="Remover">✕</b></span>`).join("");
  document.querySelectorAll("#files b").forEach((b) => (b.onclick = async () => {
    await api(`/api/projects/${current}/files/${encodeURIComponent(b.dataset.f)}`, { method: "DELETE" });
    await analyze();
  }));
  renderAnalysis(p.analysis);
  const st = p.status || {};
  const running = st.state === "running" || st.state === "queued";
  $("#build").disabled = running || !p.files.length;
  $("#progress").classList.toggle("hidden", !running && st.state !== "error");
  if (running || st.state === "error") {
    const stages = { fila: "Na fila", analyze: "Analisando material", frames: "Extraindo quadros do vídeo", sfm: "Fotogrametria (posição das fotos)", train: "Reconstruindo em 3D (Gaussian Splatting)", photos: "Preparando fotos", panos: "Preparando panoramas", done: "Concluído" };
    $("#pr-bar").style.width = `${Math.round((st.progress || 0) * 100)}%`;
    $("#pr-text").textContent = st.state === "error" ? `Erro: ${st.error}` : `${stages[st.stage] || st.stage || ""} · ${Math.round((st.progress || 0) * 100)}%`;
  }
  $("#log").textContent = p.log || "";
  if (st.state !== lastState) {
    lastState = st.state;
    if (!first) loadProjects();
    renderResult(p);
  }
}

function renderAnalysis(a) {
  if (!a) { $("#modes").innerHTML = `<p class="muted">Envie arquivos para a análise automática.</p>`; $("#issues").innerHTML = ""; return; }
  $("#modes").innerHTML = ["1", "2", "3"].map((k) => {
    const m = a.modes[k], rec = String(a.recommended) === k;
    return `<div class="mode ${m.viable ? "ok" : "no"} ${rec ? "rec" : ""}"><b>${k} · ${esc(m.name)}
      <span class="tag ${m.viable ? "ok" : "no"}">${m.viable ? "viável" : "inviável"}</span>${rec ? '<span class="tag rec">recomendado</span>' : ""}</b>${esc(m.reason)}</div>`;
  }).join("");
  const rc = a.recapture || [];
  $("#issues").innerHTML = rc.length ? `<div class="warn"><b>Para melhorar o resultado / nova captura:</b><ul>${rc.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>` : "";
}

function renderResult(p) {
  const show = p.has_tour && p.status?.state === "done";
  $("#result").classList.toggle("hidden", !show);
  if (!show) return;
  const r = p.report || {};
  const cells = [["Modalidade", r.mode_name], ["Tempo total", fmtS(r.seconds)], ["Tamanho do pacote", `${r.package_mb} MB`]];
  const m3 = r.mode3;
  if (r.mode === 3 && m3) {
    cells.push(["Imagens posicionadas", `${m3.sfm.registered}/${m3.sfm.total}`], ["Fotogrametria", fmtS(m3.sfm.seconds)],
      ["Treino 3D", fmtS(m3.train.train_seconds)], ["Fidelidade (PSNR teste)", `${m3.train.psnr_test ?? "—"} dB`],
      ["Gaussianas", m3.gaussians_final?.toLocaleString("pt-BR")], ["Pontos de navegação", m3.nodes]);
  }
  if (r.mode1) cells.push(["Fotos", r.mode1.photos], ["Ligações automáticas", r.mode1.links], ["Ambientes", r.mode1.rooms]);
  if (r.mode2) cells.push(["Panoramas", r.mode2.panoramas], ["Ligações automáticas", r.mode2.links_auto]);
  let notes = "";
  if (r.fallback) notes += `<p class="note">A reconstrução 3D foi recusada pelo controle de qualidade (${esc(r.fallback)}). Foi gerado um tour fotográfico com as imagens reais.</p>`;
  if (m3?.warning) notes += `<p class="note">${esc(m3.warning)}</p>`;
  if (r.mode2?.warning) notes += `<p class="note">${esc(r.mode2.warning)}</p>`;
  $("#report").innerHTML = cells.map(([k, v]) => `<div>${esc(k)}<b>${esc(v)}</b></div>`).join("");
  $("#report").insertAdjacentHTML("beforebegin", "");
  document.querySelectorAll("#result .note").forEach((n) => n.remove());
  $("#report").insertAdjacentHTML("afterend", notes);
  const url = `/tours/${p.id}/index.html`;
  setPreview(url);
  $("#open").href = url;
  $("#zip").href = `/api/projects/${p.id}/export.zip`;
  const slug = p.name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  $("#embed").value = `<iframe src="/tours/${slug}/index.html" title="Tour virtual — ${esc(p.name)}" style="width:100%;aspect-ratio:16/9;border:0;border-radius:12px" allow="fullscreen; gyroscope; accelerometer" allowfullscreen loading="lazy"></iframe>`;
  $("#qa").innerHTML = p.qa?.length ? `<h4>Controle de qualidade — foto real (esq.) × reconstrução (dir.), vistas não usadas no treino</h4>` +
    p.qa.map((f) => `<img loading="lazy" src="/tours/${p.id}/qa/${f}" alt="">`).join("") : "";
}
function setPreview(url) {
  $("#preview").src = url + ($("#edit").checked ? "?edit=1" : "");
}
$("#edit").onchange = () => setPreview(`/tours/${current}/index.html`);

window.addEventListener("message", async (e) => {
  if (e.data?.type !== "tour3d-save" || !current) return;
  await api(`/api/projects/${current}/tour`, { method: "PUT", body: JSON.stringify(e.data.tour) });
  alert("Tour salvo.");
});

// ---------- upload ----------
const drop = $("#drop");
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => upload(e.dataTransfer.files));
$("#file").onchange = (e) => upload(e.target.files);

function upload(files) {
  if (!files.length || !current) return;
  const fd = new FormData();
  for (const f of files) fd.append("files", f, f.name);
  const xhr = new XMLHttpRequest();
  xhr.open("POST", `/api/projects/${current}/files`);
  xhr.upload.onprogress = (e) => ($("#up-bar").style.width = `${(e.loaded / e.total) * 100}%`);
  xhr.onload = async () => { $("#up-bar").style.width = "0"; $("#file").value = ""; await analyze(); };
  xhr.send(fd);
}
async function analyze() {
  $("#modes").innerHTML = `<p class="muted">Analisando qualidade, sobreposição e modalidades viáveis…</p>`;
  const a = await api(`/api/projects/${current}/analyze`, { method: "POST" });
  renderAnalysis(a);
  refresh();
}

$("#build").onclick = async () => {
  try {
    await api(`/api/projects/${current}/build`, { method: "POST", body: JSON.stringify({ mode: $("#mode").value, quality: $("#quality").value }) });
    lastState = null; refresh();
  } catch (e) { alert(e.message); }
};
$("#copy").onclick = () => { navigator.clipboard.writeText($("#embed").value); $("#copy").textContent = "Copiado!"; setTimeout(() => ($("#copy").textContent = "Copiar código"), 1500); };
$("#publish").onclick = async () => {
  const r = await api(`/api/projects/${current}/publish`, { method: "POST" });
  $("#pub-msg").textContent = `Publicado em ${r.path}. Faça o commit/upload do site para colocar no ar. Endereço: ${r.url_path}`;
};
$("#p-del").onclick = async () => {
  if (!confirm("Excluir este projeto e todos os arquivos?")) return;
  await api(`/api/projects/${current}`, { method: "DELETE" });
  current = null; clearInterval(poll);
  $("#project").classList.add("hidden"); $("#empty").classList.remove("hidden");
  loadProjects();
};

loadSystem();
loadProjects();
