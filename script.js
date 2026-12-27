/* ===== EVI Imóveis - funcionamento do site ===== */

const WHATSAPP = "5511911297820"; // (11) 91129-7820
const URL_SITE = "https://eviimoveis.github.io/";
const ICONE_COMPARTILHAR = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>';
const PASTA_FOTOS = "fotos/";
const EXTENSOES = ["webp", "jpg", "jpeg", "png"]; // .webp primeiro: é o formato das fotos do ZAP
const MAX_FOTOS = 40; // até CODIGO, CODIGO-2 ... CODIGO-40

const ORDEM_REGIOES = ["Zona Oeste", "Centro / Jardins", "Zona Sul", "Zona Norte", "Zona Leste", "Interior de SP", "Outras regiões"];
const NOME_NEGOCIO = { venda: "Venda", aluguel: "Aluguel", ambos: "Aluguel/Venda" };

let negocioAtual = "todos";
const $ = (id) => document.getElementById(id);

/* ---------- Utilidades ---------- */
const reais = (v) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const m2 = (v) => v.toLocaleString("pt-BR", { maximumFractionDigits: 0 }) + " m²";
const escapar = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const idAncora = (prefixo, r) => prefixo + "-" + r.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w]+/g, "-").toLowerCase();

function linkWhats(imovel) {
  let msg = "Olá! Vim pelo site da EVI Imóveis e gostaria de mais informações";
  if (imovel) msg += ` sobre este imóvel: ${imovel.tipo} em ${imovel.bairro}\n${URL_SITE}#imovel-${encodeURIComponent(imovel.codigo)}`;
  else msg += ".";
  return `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(msg)}`;
}

/* Ícones da imagem padrão (aparece enquanto o imóvel não tem foto) */
const ICONES = {
  Casa: '<path d="M8 30 32 10l24 20v24H40V40H24v14H8z"/>',
  Apartamento: '<path d="M14 8h36v48H14zM22 16h6v6h-6zm14 0h6v6h-6zM22 28h6v6h-6zm14 0h6v6h-6zM28 44h8v12h-8z"/>',
  Comercial: '<path d="M8 12h48l4 14H4zM10 30h44v26H10zM18 36h12v20H18zm18 0h12v10H36z"/>',
  Terreno: '<path d="M4 50 22 24l10 14 8-10 20 22zM46 10a6 6 0 1 1 0 12 6 6 0 0 1 0-12z"/>',
  Galpão: '<path d="M4 26 32 10l28 16v30H4zM16 34h32v22H16z"/>',
};
function fotoPadrao(tipo) {
  const ic = ICONES[tipo] || (tipo.includes("Terreno") ? ICONES.Terreno : ICONES.Casa);
  return `<div class="foto__padrao"><svg viewBox="0 0 64 64" fill="currentColor">${ic}</svg>Foto em breve</div>`;
}

/* Tenta carregar fotos/CODIGO.jpg (ou .jpeg/.png/.webp). Se não existir, fica a imagem padrão. */
function carregarFoto(img, nomeBase, aoFalhar) {
  const apelido = (typeof APELIDOS_FOTOS !== "undefined") && APELIDOS_FOTOS[nomeBase];
  if (apelido) {
    img.onerror = () => { img.remove(); if (aoFalhar) aoFalhar(); };
    img.src = PASTA_FOTOS + encodeURIComponent(apelido);
    return;
  }
  let i = 0;
  const tentar = () => {
    if (i >= EXTENSOES.length) { img.remove(); if (aoFalhar) aoFalhar(); return; }
    img.src = `${PASTA_FOTOS}${nomeBase}.${EXTENSOES[i++]}`;
  };
  img.onerror = tentar;
  tentar();
}

/* ---------- Filtros ---------- */
function preencherSelect(id, valores) {
  const sel = $(id);
  const atual = sel.value;
  sel.length = 1;
  valores.forEach((v) => sel.add(new Option(v, v)));
  if (valores.includes(atual)) sel.value = atual;
}

function montarFiltros() {
  const regioes = [...new Set(IMOVEIS.map((i) => i.regiao))].sort((a, b) => ORDEM_REGIOES.indexOf(a) - ORDEM_REGIOES.indexOf(b));
  preencherSelect("f-regiao", regioes);
  preencherSelect("f-tipo", [...new Set(IMOVEIS.map((i) => i.tipo))].sort());
  atualizarBairros();
}

function atualizarBairros() {
  const r = $("f-regiao").value;
  const bairros = [...new Set(IMOVEIS.filter((i) => !r || i.regiao === r).map((i) => i.bairro))].sort();
  preencherSelect("f-bairro", bairros);
}

/* Qual preço usar no filtro/ordenação */
function precoDe(imovel) {
  let campo = negocioAtual === "venda" ? "venda" : negocioAtual === "aluguel" ? "aluguel" : $("f-valor-de").value;
  return imovel[campo] || 0;
}

// texto sem acentos e em minúsculas, para a busca achar "pompeia" em "Vila Pompéia"
const normalizar = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

function filtrar() {
  const busca = normalizar($("f-busca").value);
  const f = {
    regiao: $("f-regiao").value, bairro: $("f-bairro").value, tipo: $("f-tipo").value,
    pMin: +$("f-preco-min").value || 0, pMax: +$("f-preco-max").value || Infinity,
    aMin: +$("f-area-min").value || 0, aMax: +$("f-area-max").value || Infinity,
  };
  const usaPreco = f.pMin > 0 || f.pMax < Infinity;
  let lista = IMOVEIS.filter((i) =>
    // com busca digitada, procura em todas as abas (o cliente pode não saber se é venda ou aluguel)
    (busca || negocioAtual === "todos" || i.negocio === negocioAtual) &&
    (!busca || [i.codigo, i.bairro, i.titulo, i.cidade].some((c) => normalizar(c).includes(busca))) &&
    (!f.regiao || i.regiao === f.regiao) &&
    (!f.bairro || i.bairro === f.bairro) &&
    (!f.tipo || i.tipo === f.tipo) &&
    i.area >= f.aMin && i.area <= f.aMax &&
    (!usaPreco || (precoDe(i) > 0 && precoDe(i) >= f.pMin && precoDe(i) <= f.pMax))
  );
  const ordem = $("f-ordem").value;
  if (ordem === "menor") lista.sort((a, b) => (precoDe(a) || Infinity) - (precoDe(b) || Infinity));
  if (ordem === "maior") lista.sort((a, b) => precoDe(b) - precoDe(a));
  if (ordem === "area") lista.sort((a, b) => b.area - a.area);
  return lista;
}

/* ---------- Cards ---------- */
function htmlCaracteristicas(i, limite) {
  if (!i.beneficios.length) return "";
  const lista = limite ? i.beneficios.slice(0, limite) : i.beneficios;
  const resto = i.beneficios.length - lista.length;
  return `<ul class="beneficios${limite ? " beneficios--card" : ""}">${lista.map((b) => `<li>✓ ${escapar(b)}</li>`).join("")}${resto > 0 ? `<li class="mais">+ ${resto}</li>` : ""}</ul>`;
}

function htmlPrecos(i) {
  let h = "";
  if (i.venda) h += `<div class="preco">${reais(i.venda)} <small>venda</small></div>`;
  if (i.aluguel) h += `<div class="preco">${reais(i.aluguel)} <small>/mês aluguel</small></div>`;
  const taxas = [];
  if (i.condominio) taxas.push("Condomínio " + reais(i.condominio));
  if (i.iptu) taxas.push("IPTU " + reais(i.iptu));
  if (taxas.length) h += `<div class="taxas">${taxas.join(" · ")}</div>`;
  return h;
}

function htmlInfos(i) {
  const p = [`📐 ${m2(i.area)}`];
  if (i.quartos) p.push(`🛏️ ${i.quartos} quarto${i.quartos > 1 ? "s" : ""}${i.suites ? ` (${i.suites} suíte${i.suites > 1 ? "s" : ""})` : ""}`);
  if (i.banheiros) p.push(`🚿 ${i.banheiros} banheiro${i.banheiros > 1 ? "s" : ""}`);
  if (i.vagas) p.push(`🚗 ${i.vagas} vaga${i.vagas > 1 ? "s" : ""}`);
  return p.map((x) => `<span>${x}</span>`).join("");
}

function criarFoto(i, nomeBase, comSelos) {
  const div = document.createElement("div");
  div.className = "foto";
  div.innerHTML = fotoPadrao(i.tipo) + (comSelos
    ? `<span class="selo selo--${i.negocio}">${NOME_NEGOCIO[i.negocio]}</span><span class="codigo">Cód. ${escapar(i.codigo)}</span>`
    : "");
  const img = document.createElement("img");
  img.alt = `${i.tipo} em ${i.bairro}`;
  img.loading = "lazy";
  // Foto vertical: mostra inteira, com a própria foto desfocada preenchendo as laterais
  img.addEventListener("load", () => {
    if (img.naturalHeight > img.naturalWidth) {
      div.classList.add("foto--vertical");
      div.style.setProperty("--foto-fundo", `url("${img.src}")`);
    }
  });
  div.prepend(img);
  return { div, img, nomeBase };
}

function criarCard(i) {
  const card = document.createElement("article");
  card.className = "card";
  const foto = criarFoto(i, i.codigo, true);
  carregarFoto(foto.img, i.codigo);
  foto.div.onclick = () => abrirDetalhe(i);
  const compartilharFoto = document.createElement("button");
  compartilharFoto.className = "compartilhar-foto";
  compartilharFoto.setAttribute("aria-label", `Compartilhar o imóvel ${i.codigo}`);
  compartilharFoto.innerHTML = ICONE_COMPARTILHAR;
  compartilharFoto.onclick = (e) => { e.stopPropagation(); compartilhar(i); };
  foto.div.append(compartilharFoto);
  card.append(foto.div);

  const corpo = document.createElement("div");
  corpo.className = "card__corpo";
  corpo.innerHTML = `
    <div class="card__local">${escapar(i.tipo)} · ${escapar(i.bairro)}, ${escapar(i.cidade)}</div>
    <h3 class="card__titulo">${escapar(i.titulo)}</h3>
    <div class="precos">${htmlPrecos(i)}</div>
    <div class="infos">${htmlInfos(i)}</div>
    ${htmlCaracteristicas(i, 4)}
    <div class="card__acoes">
      <button class="botao botao--detalhes">Ver detalhes</button>
      <a class="botao botao--whats" href="${linkWhats(i)}" target="_blank" rel="noopener">Tenho interesse</a>
    </div>`;
  corpo.querySelector(".botao--detalhes").onclick = () => abrirDetalhe(i);
  card.append(corpo);
  if (window.EVI_ADMIN) window.EVI_ADMIN.decorarCard(card, i);
  return card;
}

/* ---------- Lista separada por região e bairro ---------- */
function renderizar() {
  const lista = filtrar();
  const area = $("lista");
  area.innerHTML = "";

  // contadores das abas
  document.querySelectorAll(".aba").forEach((b) => {
    const n = b.dataset.negocio === "todos" ? IMOVEIS.length : IMOVEIS.filter((i) => i.negocio === b.dataset.negocio).length;
    b.querySelector(".contador").textContent = `(${n})`;
  });

  $("resultado").textContent = `${lista.length} imóve${lista.length === 1 ? "l encontrado" : "is encontrados"}`;

  const porRegiao = {};
  lista.forEach((i) => ((porRegiao[i.regiao] ||= {})[i.bairro] ||= []).push(i));
  const regioes = Object.keys(porRegiao).sort((a, b) => ORDEM_REGIOES.indexOf(a) - ORDEM_REGIOES.indexOf(b));
  const bairrosEmOrdem = regioes.flatMap((r) => Object.keys(porRegiao[r]).sort());

  // Menu "Ir para" com os bairros
  $("atalhos").innerHTML = bairrosEmOrdem.length > 1
    ? `<span class="atalhos__rotulo">Ir para:</span>` + bairrosEmOrdem.map((b) => `<a href="#${idAncora("bairro", b)}">${escapar(b)}</a>`).join("")
    : "";

  if (!lista.length) {
    area.innerHTML = `<div class="vazio"><p>Nenhum imóvel encontrado com esses filtros.</p>
      <p>Fale com a gente no WhatsApp que buscamos para você!</p></div>`;
  }

  regioes.forEach((r) => {
    const sec = document.createElement("section");
    sec.className = "regiao";
    sec.innerHTML = `<h2 class="regiao__titulo">${escapar(r)}</h2>`;
    Object.keys(porRegiao[r]).sort().forEach((b) => sec.append(criarBairro(b, porRegiao[r][b])));
    area.append(sec);
  });

  // Em Venda ou Aluguel, avisa que há imóveis que servem para os dois
  if (negocioAtual === "venda" || negocioAtual === "aluguel") {
    const n = IMOVEIS.filter((i) => i.negocio === "ambos").length;
    if (n) {
      const p = document.createElement("p");
      p.className = "veja-tambem";
      p.innerHTML = `Veja também <button>${n} imóveis disponíveis para Aluguel/Venda</button>`;
      p.querySelector("button").onclick = () => trocarAba("ambos");
      area.append(p);
    }
  }
}

/* ---------- Bairro: grade de 2 em 2 com "Ver mais" ---------- */
const MOSTRAR_POR_BAIRRO = 4; // quantos imóveis aparecem antes do botão "Ver mais"

function criarBairro(nome, imoveis) {
  const bloco = document.createElement("div");
  bloco.className = "bairro";
  bloco.id = idAncora("bairro", nome);
  const qtd = imoveis.length;
  bloco.innerHTML = `
    <h3 class="bairro__titulo">
      <span class="bairro__nome">📍 ${escapar(nome)}</span>
      <span class="bairro__info">${escapar(imoveis[0].cidade)} · ${qtd} imóve${qtd === 1 ? "l" : "is"}</span>
    </h3>
    <div class="grade grade--bairro"></div>`;
  const grade = bloco.querySelector(".grade");
  imoveis.forEach((i, n) => {
    const card = criarCard(i);
    if (n >= MOSTRAR_POR_BAIRRO) card.hidden = true;
    grade.append(card);
  });
  const escondidos = qtd - MOSTRAR_POR_BAIRRO;
  if (escondidos > 0) {
    const botao = document.createElement("button");
    botao.className = "botao botao--ver-mais";
    botao.textContent = `Ver mais ${escondidos} imóve${escondidos === 1 ? "l" : "is"} em ${nome} ▾`;
    botao.onclick = () => {
      grade.querySelectorAll(".card[hidden]").forEach((c) => (c.hidden = false));
      botao.remove();
    };
    bloco.append(botao);
  }
  return bloco;
}

/* ---------- Janela de detalhes ---------- */
function abrirDetalhe(i) {
  const c = $("detalhe-conteudo");
  c.innerHTML = "";
  const galeria = document.createElement("div");
  galeria.className = "galeria";
  const principal = criarFoto(i, i.codigo, true);
  carregarFoto(principal.img, i.codigo);
  galeria.append(principal.div);
  const total = Math.min(i.fotos || 0, MAX_FOTOS);
  if (total) {
    // Quantidade conhecida (campo "fotos" em imoveis.js): carrega só essas, conforme rola a tela
    for (let n = 2; n <= total; n++) {
      const extra = criarFoto(i, `${i.codigo}-${n}`, false);
      extra.img.loading = "lazy";
      carregarFoto(extra.img, `${i.codigo}-${n}`, () => extra.div.remove());
      galeria.append(extra.div);
    }
  } else {
    // Quantidade não informada: procura CODIGO-2, CODIGO-3... e para na primeira que não existir
    const procurar = (n) => {
      if (n > MAX_FOTOS) return;
      const extra = criarFoto(i, `${i.codigo}-${n}`, false);
      extra.div.classList.add("oculto");
      extra.img.loading = "eager";
      extra.img.onload = () => { extra.div.classList.remove("oculto"); procurar(n + 1); };
      carregarFoto(extra.img, `${i.codigo}-${n}`, () => extra.div.remove());
      galeria.append(extra.div);
    };
    procurar(2);
  }
  c.append(galeria);
  // Clique em qualquer foto abre o visor em tela cheia
  galeria.onclick = (e) => {
    const foto = e.target.closest(".foto");
    if (!foto) return;
    const imgs = [...galeria.querySelectorAll(".foto:not(.oculto) img")];
    const n = imgs.indexOf(foto.querySelector("img"));
    if (n >= 0) abrirVisor(i, imgs, n);
  };

  const corpo = document.createElement("div");
  corpo.className = "detalhe__corpo";
  corpo.innerHTML = `
    <div class="card__local">${escapar(i.tipo)} · ${escapar(i.bairro)}, ${escapar(i.cidade)} · Cód. ${escapar(i.codigo)}</div>
    <h2>${escapar(i.titulo)}</h2>
    <div class="precos">${htmlPrecos(i)}</div>
    <div class="infos">${htmlInfos(i)}</div>
    <div class="detalhe__acoes">
      <a class="botao botao--whats" href="${linkWhats(i)}" target="_blank" rel="noopener">Tenho interesse – chamar no WhatsApp</a>
      <button type="button" class="botao botao--compartilhar">${ICONE_COMPARTILHAR} Compartilhar</button>
    </div>
    ${i.beneficios.length ? `<h3 class="detalhe__secao">Características (${i.beneficios.length})</h3>${htmlCaracteristicas(i)}` : ""}
    <h3 class="detalhe__secao">Descrição</h3>
    <p class="descricao">${escapar(i.descricao)}</p>`;
  corpo.querySelector(".botao--compartilhar").onclick = () => compartilhar(i);
  c.append(corpo);
  $("detalhe").showModal();
  $("detalhe").scrollTop = 0;
}
/* ---------- Visor de fotos em tela cheia ---------- */
const visor = { imgs: [], n: 0 };
function mostrarFoto(n) {
  const total = visor.imgs.length;
  visor.n = (n + total) % total;
  const img = visor.imgs[visor.n];
  $("visor-foto").src = img.currentSrc || img.src;
  $("visor-foto").alt = img.alt;
  $("visor-contador").textContent = `${visor.n + 1} / ${total}`;
  const varias = total > 1;
  $("visor-ant").hidden = !varias;
  $("visor-prox").hidden = !varias;
}
function abrirVisor(imovel, imgs, n) {
  visor.imgs = imgs;
  $("visor-whats").href = linkWhats(imovel);
  mostrarFoto(n);
  $("visor").showModal();
  // botão "voltar" do celular fecha só o visor
  history.pushState({ visor: true }, "");
}
function fecharVisor() {
  if (!$("visor").open) return;
  $("visor").close();
}
$("visor-ant").onclick = () => mostrarFoto(visor.n - 1);
$("visor-prox").onclick = () => mostrarFoto(visor.n + 1);
$("visor-fechar").onclick = fecharVisor;
$("visor").addEventListener("click", (e) => { if (e.target.id === "visor") fecharVisor(); });
$("visor").addEventListener("close", () => { if (history.state && history.state.visor) history.back(); });
window.addEventListener("popstate", fecharVisor);
document.addEventListener("keydown", (e) => {
  if (!$("visor").open) return;
  if (e.key === "ArrowLeft") mostrarFoto(visor.n - 1);
  if (e.key === "ArrowRight") mostrarFoto(visor.n + 1);
});
let toqueX = null;
$("visor").addEventListener("touchstart", (e) => { toqueX = e.touches[0].clientX; }, { passive: true });
$("visor").addEventListener("touchend", (e) => {
  if (toqueX === null) return;
  const dx = e.changedTouches[0].clientX - toqueX;
  toqueX = null;
  if (Math.abs(dx) > 50) mostrarFoto(visor.n + (dx < 0 ? 1 : -1));
});

$("detalhe").addEventListener("click", (e) => { if (e.target.id === "detalhe") e.target.close(); });

/* ---------- Abas ---------- */
function trocarAba(negocio) {
  negocioAtual = negocio;
  document.querySelectorAll(".aba").forEach((b) => b.classList.toggle("ativa", b.dataset.negocio === negocio));
  $("campo-valor-de").classList.toggle("oculto", negocio === "venda" || negocio === "aluguel");
  renderizar();
  $("imoveis").scrollIntoView({ behavior: "smooth" });
}
document.querySelectorAll(".aba").forEach((b) => (b.onclick = () => trocarAba(b.dataset.negocio)));

/* ---------- Eventos ---------- */
$("f-regiao").addEventListener("change", () => { atualizarBairros(); renderizar(); });
["f-bairro", "f-tipo", "f-valor-de", "f-ordem"].forEach((id) => $(id).addEventListener("change", renderizar));
$("f-busca").addEventListener("input", renderizar);
// Enter / "buscar" no teclado do celular: fecha o teclado e rola até o resultado
$("f-busca").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  e.target.blur();
  // espera o teclado do celular fechar e rola até a lista (descontando o topo fixo)
  setTimeout(() => {
    const topo = $("resultado").getBoundingClientRect().top + window.scrollY - 130;
    window.scrollTo({ top: Math.max(0, topo), behavior: "smooth" });
  }, 450); // espera também o recálculo das animações, que devolve a rolagem para onde estava
});
["f-preco-min", "f-preco-max", "f-area-min", "f-area-max"].forEach((id) => $(id).addEventListener("input", renderizar));
$("limpar").onclick = () => { $("filtros").reset(); atualizarBairros(); renderizar(); };

document.querySelectorAll("[data-whats]").forEach((a) => { a.href = linkWhats(); a.target = "_blank"; a.rel = "noopener"; });
$("ano").textContent = new Date().getFullYear();

/* ---------- Imóveis inativos (arquivo inativos.txt) ----------
   Um código por linha. Linhas vazias ou começando com # são ignoradas.
   Os imóveis da lista somem do site inteiro (cards, abas, filtros e link direto). */
async function aplicarInativos() {
  // Modo administrador (admin.js): mostra todos, marcando os inativos
  const doAdmin = window.EVI_ADMIN ? await window.EVI_ADMIN.iniciar() : null;
  if (doAdmin) return;
  try {
    const resp = await fetch("inativos.txt", { cache: "no-store" });
    if (!resp.ok) return;
    const codigos = new Set((await resp.text()).split(/\r?\n/)
      .map((l) => l.replace(/#.*/, "").trim().toUpperCase())
      .filter(Boolean));
    for (let k = IMOVEIS.length - 1; k >= 0; k--) {
      if (codigos.has(String(IMOVEIS[k].codigo).toUpperCase())) IMOVEIS.splice(k, 1);
    }
  } catch (e) {
    console.warn("Não foi possível ler inativos.txt", e);
  }
}

/* ---------- Edições feitas pelo administrador (arquivo edicoes.json) ----------
   Formato: { "CODIGO": { "aluguel": 5000, "titulo": "..." } }. Sobrepõe os dados de imoveis.js. */
const CAMPOS_EDITAVEIS = ["titulo", "negocio", "venda", "aluguel", "condominio", "iptu", "area", "quartos", "banheiros", "vagas", "descricao"];
// Aplica as edições num imóvel e devolve os valores originais (para poder desfazer)
window.aplicarEdicoesNoImovel = function (i, ed) {
  const original = {};
  CAMPOS_EDITAVEIS.forEach((c) => { original[c] = i[c]; });
  if (ed) CAMPOS_EDITAVEIS.forEach((c) => { if (c in ed) i[c] = ed[c]; });
  return original;
};
async function aplicarEdicoes() {
  let edicoes = null;
  if (window.EVI_ADMIN && window.EVI_ADMIN.ativo) edicoes = window.EVI_ADMIN.edicoes;
  if (!edicoes) {
    try {
      const resp = await fetch("edicoes.json", { cache: "no-store" });
      edicoes = resp.ok ? await resp.json() : {};
    } catch (e) { edicoes = {}; }
  }
  IMOVEIS.forEach((i) => { i._original = window.aplicarEdicoesNoImovel(i, edicoes[String(i.codigo).toUpperCase()]); });
}

async function iniciar() {
  await aplicarInativos();
  await aplicarEdicoes();
  montarFiltros();
  $("campo-valor-de").classList.remove("oculto");
  renderizar();
  abrirPeloLink();
}
iniciar();

/* ---------- Compartilhar um imóvel ---------- */
const linkDoImovel = (i) => `${URL_SITE}#imovel-${encodeURIComponent(i.codigo)}`;

function textoDoImovel(i) {
  const precos = [];
  if (i.venda) precos.push(`Venda ${reais(i.venda)}`);
  if (i.aluguel) precos.push(`Aluguel ${reais(i.aluguel)}/mês`);
  return `${i.titulo}\n${i.tipo} · ${i.bairro} · ${m2(i.area)}${precos.length ? "\n" + precos.join(" · ") : ""}\nCód. ${i.codigo} – EVI Imóveis`;
}

async function compartilhar(i) {
  const url = linkDoImovel(i);
  const texto = textoDoImovel(i);
  // celular: abre a lista de apps do próprio aparelho (WhatsApp, Instagram, e-mail...)
  if (navigator.share) {
    try { await navigator.share({ title: i.titulo, text: texto, url }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }
  }
  // computador: copia o link e oferece enviar pelo WhatsApp
  let copiou = false;
  try { await navigator.clipboard.writeText(url); copiou = true; } catch (e) {}
  avisoCompartilhar(i, url, texto, copiou);
}

function avisoCompartilhar(i, url, texto, copiou) {
  let el = $("aviso-compartilhar");
  if (!el) {
    el = document.createElement("div");
    el.id = "aviso-compartilhar";
    el.className = "aviso-compartilhar";
    el.setAttribute("role", "status");
    // fica dentro da janela aberta (se houver), senão no corpo da página
    document.body.append(el);
  }
  const alvo = document.querySelector("dialog[open]") || document.body;
  if (el.parentElement !== alvo) alvo.append(el);
  el.innerHTML = `
    <span>${copiou ? "✓ Link do imóvel copiado" : "Link do imóvel:"}</span>
    ${copiou ? "" : `<input class="aviso-compartilhar__link" readonly value="${escapar(url)}">`}
    <a class="botao botao--whats" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(texto + "\n" + url)}">Enviar pelo WhatsApp</a>
    <button type="button" class="aviso-compartilhar__fechar" aria-label="Fechar">✕</button>`;
  el.querySelector(".aviso-compartilhar__fechar").onclick = () => el.classList.remove("aviso-compartilhar--visivel");
  const campo = el.querySelector(".aviso-compartilhar__link");
  if (campo) { campo.focus(); campo.select(); }
  el.classList.add("aviso-compartilhar--visivel");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("aviso-compartilhar--visivel"), 8000);
}

/* ---------- Link direto para um imóvel (#imovel-CODIGO) ---------- */
function abrirPeloLink() {
  const m = location.hash.match(/^#imovel-(.+)$/);
  if (!m) return;
  const cod = decodeURIComponent(m[1]).toUpperCase();
  const i = IMOVEIS.find((x) => String(x.codigo).toUpperCase() === cod);
  if (i) abrirDetalhe(i);
}
window.addEventListener("hashchange", abrirPeloLink);
