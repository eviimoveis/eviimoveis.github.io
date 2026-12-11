/* ===== EVI Imóveis - modo administrador (só para o dono do site) =====
   Ative abrindo o site com #admin no final do endereço e colando a chave do GitHub.
   A chave fica salva SÓ neste aparelho. Clientes nunca veem nada disto.
   O botão Inativar/Reativar edita o arquivo inativos.txt do repositório. */
(function () {
  const REPO = "eviimoveis/eviimoveis.github.io";
  const BRANCH = "claude/funny-noether-tbkdch";
  const API_BASE = `https://api.github.com/repos/${REPO}/contents/`;
  const ARQ_INATIVOS = "inativos.txt";
  const ARQ_EDICOES = "edicoes.json";
  // Campos que o administrador pode editar pelo botão "Editar"
  const CAMPOS = [
    { id: "titulo", rotulo: "Título", tipo: "texto" },
    { id: "negocio", rotulo: "Negócio", tipo: "opcoes", opcoes: [["venda", "Venda"], ["aluguel", "Aluguel"], ["ambos", "Aluguel/Venda"]] },
    { id: "venda", rotulo: "Preço de venda (R$)", tipo: "numero" },
    { id: "aluguel", rotulo: "Aluguel por mês (R$)", tipo: "numero" },
    { id: "condominio", rotulo: "Condomínio (R$)", tipo: "numero" },
    { id: "iptu", rotulo: "IPTU (R$)", tipo: "numero" },
    { id: "area", rotulo: "Área (m²)", tipo: "numero" },
    { id: "quartos", rotulo: "Quartos", tipo: "numero" },
    { id: "banheiros", rotulo: "Banheiros", tipo: "numero" },
    { id: "vagas", rotulo: "Vagas", tipo: "numero" },
    { id: "descricao", rotulo: "Descrição", tipo: "textoLongo" },
  ];
  const CHAVE_LS = "evi_admin_chave";

  const lerChave = () => { try { return localStorage.getItem(CHAVE_LS) || ""; } catch (e) { return ""; } };
  const salvarChave = (v) => { try { v ? localStorage.setItem(CHAVE_LS, v) : localStorage.removeItem(CHAVE_LS); } catch (e) {} };

  const b64ParaTexto = (b) => decodeURIComponent(escape(atob(b.replace(/\s/g, ""))));
  const textoParaB64 = (t) => btoa(unescape(encodeURIComponent(t)));

  const admin = {
    ativo: !!lerChave(),
    inativos: new Set(),
    sha: null,
    cabecalho: "",
    edicoes: {},
    shaEdicoes: null,
  };
  window.EVI_ADMIN = admin;

  async function api(metodo, corpo, arquivo = ARQ_INATIVOS, permitir404 = false) {
    const url = API_BASE + arquivo;
    const resp = await fetch(metodo === "GET" ? `${url}?ref=${encodeURIComponent(BRANCH)}&t=${Date.now()}` : url, {
      method: metodo,
      headers: { Authorization: `Bearer ${lerChave()}`, Accept: "application/vnd.github+json" },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    if (resp.status === 401 || resp.status === 403) throw new Error("chave");
    if (resp.status === 404 && permitir404) return null;
    if (!resp.ok) throw new Error("http " + resp.status);
    return resp.json();
  }

  // Lê a lista atual direto do GitHub (mais atual que o site publicado)
  async function carregarLista() {
    const dados = await api("GET");
    admin.sha = dados.sha;
    const texto = b64ParaTexto(dados.content);
    const linhas = texto.split(/\r?\n/);
    admin.cabecalho = linhas.filter((l) => l.trim().startsWith("#")).join("\n");
    admin.inativos = new Set(linhas.map((l) => l.replace(/#.*/, "").trim().toUpperCase()).filter(Boolean));
  }

  async function carregarEdicoes() {
    const dados = await api("GET", null, ARQ_EDICOES, true);
    admin.shaEdicoes = dados ? dados.sha : null;
    try { admin.edicoes = dados ? JSON.parse(b64ParaTexto(dados.content) || "{}") : {}; }
    catch (e) { admin.edicoes = {}; }
  }

  async function gravarEdicoes(mensagem) {
    const texto = JSON.stringify(admin.edicoes, null, 2) + "\n";
    const corpo = { message: mensagem, content: textoParaB64(texto), branch: BRANCH };
    if (admin.shaEdicoes) corpo.sha = admin.shaEdicoes;
    const r = await api("PUT", corpo, ARQ_EDICOES);
    admin.shaEdicoes = r.content.sha;
  }

  async function gravarLista(mensagem) {
    const corpo = (admin.cabecalho ? admin.cabecalho + "\n" : "") + [...admin.inativos].sort().join("\n") + "\n";
    const r = await api("PUT", { message: mensagem, content: textoParaB64(corpo), sha: admin.sha, branch: BRANCH });
    admin.sha = r.content.sha;
  }

  // Chamado pelo script.js no início: devolve a lista do GitHub (ou null para usar a do site)
  admin.iniciar = async function () {
    if (location.hash === "#admin" && !admin.ativo) mostrarLogin();
    if (!admin.ativo) return null;
    try {
      await carregarLista();
      await carregarEdicoes();
      mostrarBarra();
      return admin.inativos;
    } catch (e) {
      aviso(e.message === "chave"
        ? "A chave do modo administrador não funcionou. Entre de novo com #admin."
        : "Não consegui falar com o GitHub agora. Os botões de inativar ficam desligados.");
      if (e.message === "chave") { salvarChave(""); admin.ativo = false; }
      return null;
    }
  };

  // Chamado pelo script.js para cada card
  admin.decorarCard = function (card, i) {
    if (!admin.ativo) return;
    const cod = String(i.codigo).toUpperCase();
    const inativo = admin.inativos.has(cod);
    card.classList.toggle("card--inativo", inativo);
    const barra = document.createElement("div");
    barra.className = "admin-card";
    barra.innerHTML = inativo
      ? `<span class="admin-card__selo">INATIVO</span><button class="admin-card__botao admin-card__botao--reativar">Reativar</button>`
      : `<span class="admin-card__selo admin-card__selo--ativo">Ativo</span><button class="admin-card__botao">Inativar</button>`;
    barra.querySelector("button").onclick = (e) => alternar(e.currentTarget, i);
    const editar = document.createElement("button");
    editar.className = "admin-card__botao admin-card__botao--editar";
    editar.textContent = "Editar";
    editar.onclick = () => abrirEditor(i);
    barra.querySelector("button").before(editar);
    card.prepend(barra);
  };

  async function alternar(botao, i) {
    const cod = String(i.codigo).toUpperCase();
    const vaiInativar = !admin.inativos.has(cod);
    botao.disabled = true;
    botao.textContent = "Salvando…";
    const tentar = async () => {
      vaiInativar ? admin.inativos.add(cod) : admin.inativos.delete(cod);
      await gravarLista(`${vaiInativar ? "Inativa" : "Reativa"} ${cod} pelo site`);
    };
    try {
      try { await tentar(); }
      catch (e) {
        if (e.message === "chave") throw e;
        await carregarLista(); // alguém mudou o arquivo no meio: recarrega e tenta de novo
        await tentar();
      }
      aviso(vaiInativar
        ? `${cod} inativado. Some para os clientes em 1 a 2 minutos.`
        : `${cod} reativado. Volta para os clientes em 1 a 2 minutos.`);
    } catch (e) {
      vaiInativar ? admin.inativos.delete(cod) : admin.inativos.add(cod);
      aviso(e.message === "chave"
        ? "A chave não tem permissão para salvar. Gere uma nova chave e entre de novo com #admin."
        : "Não consegui salvar. Confira a internet e tente de novo.");
    }
    renderizar();
    atualizarBarra();
  }

  /* ---------- Editor de dados do imóvel ---------- */
  const escHtml = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function abrirEditor(i) {
    const cod = String(i.codigo).toUpperCase();
    const original = i._original || {};
    const d = document.createElement("dialog");
    d.className = "admin-editor";
    const campo = (c) => {
      const v = i[c.id] ?? "";
      const id = `ed-${c.id}`;
      if (c.tipo === "opcoes") return `<label for="${id}">${c.rotulo}<select id="${id}">${c.opcoes.map(([val, nome]) => `<option value="${val}"${v === val ? " selected" : ""}>${nome}</option>`).join("")}</select></label>`;
      if (c.tipo === "textoLongo") return `<label for="${id}" class="admin-editor__largo">${c.rotulo}<textarea id="${id}" rows="6">${escHtml(v)}</textarea></label>`;
      if (c.tipo === "numero") return `<label for="${id}">${c.rotulo}<input id="${id}" type="number" min="0" step="any" inputmode="decimal" value="${escHtml(v)}"></label>`;
      return `<label for="${id}" class="admin-editor__largo">${c.rotulo}<input id="${id}" type="text" value="${escHtml(v)}"></label>`;
    };
    const temEdicoes = !!admin.edicoes[cod];
    d.innerHTML = `
      <form method="dialog" class="admin-editor__form">
        <h2>Editar ${escHtml(cod)}</h2>
        <p class="admin-editor__dica">Deixe o número em 0 para não mostrar (ex.: sem condomínio). Valores sem ponto: 1850000.</p>
        <div class="admin-editor__campos">${CAMPOS.map(campo).join("")}</div>
        <div class="admin-editor__acoes">
          ${temEdicoes ? `<button type="button" class="botao botao--detalhes admin-editor__desfazer">Desfazer edições</button>` : ""}
          <span class="admin-editor__espaco"></span>
          <button type="button" class="botao botao--detalhes admin-editor__cancelar">Cancelar</button>
          <button type="submit" class="botao botao--whats admin-editor__salvar">Salvar</button>
        </div>
      </form>`;
    document.body.append(d);
    d.showModal();
    const fechar = () => { d.close(); d.remove(); };
    d.querySelector(".admin-editor__cancelar").onclick = fechar;
    const desfazer = d.querySelector(".admin-editor__desfazer");
    if (desfazer) desfazer.onclick = () => salvarEdicao(i, null, d, fechar);
    d.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      const mudancas = {};
      CAMPOS.forEach((c) => {
        const el = d.querySelector(`#ed-${c.id}`);
        let v = el.value;
        if (c.tipo === "numero") v = v === "" ? 0 : Number(v);
        else v = v.trim();
        const base = c.id in original ? original[c.id] : i[c.id];
        if (v !== base && !(c.tipo === "numero" && Number(base || 0) === v)) mudancas[c.id] = v;
      });
      salvarEdicao(i, mudancas, d, fechar);
    };
  }

  async function salvarEdicao(i, mudancas, d, fechar) {
    const cod = String(i.codigo).toUpperCase();
    const botao = d.querySelector(".admin-editor__salvar");
    botao.disabled = true; botao.textContent = "Salvando…";
    const anterior = admin.edicoes[cod];
    const mensagem = `${mudancas ? "Edita" : "Desfaz edições de"} ${cod} pelo site`;
    const aplicarNaLista = () => {
      if (mudancas && Object.keys(mudancas).length) admin.edicoes[cod] = mudancas;
      else delete admin.edicoes[cod];
    };
    try {
      aplicarNaLista();
      try { await gravarEdicoes(mensagem); }
      catch (e) {
        if (e.message === "chave") throw e;
        await carregarEdicoes(); // alguém mudou o arquivo no meio: recarrega e tenta de novo
        aplicarNaLista();
        await gravarEdicoes(mensagem);
      }
      // mostra a mudança na tela na hora
      if (i._original) Object.assign(i, i._original);
      i._original = window.aplicarEdicoesNoImovel(i, admin.edicoes[cod]);
      fechar();
      renderizar();
      aviso(`${cod} salvo. A mudança aparece para os clientes em 1 a 2 minutos.`);
    } catch (e) {
      if (anterior) admin.edicoes[cod] = anterior; else delete admin.edicoes[cod];
      botao.disabled = false; botao.textContent = "Salvar";
      aviso(e.message === "chave"
        ? "A chave não tem permissão para salvar. Gere uma nova chave e entre de novo com #admin."
        : "Não consegui salvar. Confira a internet e tente de novo.");
    }
  }

  /* ---------- Interface ---------- */
  function aviso(texto) {
    let el = document.getElementById("admin-aviso");
    if (!el) {
      el = document.createElement("div");
      el.id = "admin-aviso";
      el.className = "admin-aviso";
      document.body.append(el);
    }
    el.textContent = texto;
    el.classList.add("admin-aviso--visivel");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("admin-aviso--visivel"), 5000);
  }

  function mostrarBarra() {
    const barra = document.createElement("div");
    barra.id = "admin-barra";
    barra.className = "admin-barra";
    barra.innerHTML = `<span><strong>Modo administrador</strong> · <span id="admin-contagem"></span></span>
      <button id="admin-sair" class="admin-barra__sair">Sair</button>`;
    document.body.prepend(barra);
    document.getElementById("admin-sair").onclick = () => {
      salvarChave("");
      location.href = location.pathname;
    };
    atualizarBarra();
  }

  function atualizarBarra() {
    const el = document.getElementById("admin-contagem");
    if (el) el.textContent = `${admin.inativos.size} imóve${admin.inativos.size === 1 ? "l inativo" : "is inativos"} · só você vê esta barra`;
  }

  function mostrarLogin() {
    const d = document.createElement("dialog");
    d.className = "admin-login";
    d.innerHTML = `
      <form method="dialog" id="admin-form">
        <h2>Modo administrador</h2>
        <p>Cole a chave do GitHub. Ela fica salva só neste aparelho.</p>
        <input id="admin-chave" type="password" autocomplete="off" placeholder="ghp_..." required>
        <p id="admin-erro" class="admin-login__erro" hidden></p>
        <div class="admin-login__acoes">
          <button type="button" id="admin-cancelar" class="botao botao--detalhes">Cancelar</button>
          <button type="submit" class="botao botao--whats">Entrar</button>
        </div>
      </form>`;
    document.body.append(d);
    d.showModal();
    d.querySelector("#admin-cancelar").onclick = () => { d.close(); history.replaceState(null, "", location.pathname); };
    d.querySelector("#admin-form").onsubmit = async (e) => {
      e.preventDefault();
      const chave = d.querySelector("#admin-chave").value.trim();
      salvarChave(chave);
      try {
        await carregarLista();
        location.href = location.pathname; // recarrega já no modo administrador
      } catch (err) {
        salvarChave("");
        const erro = d.querySelector("#admin-erro");
        erro.hidden = false;
        erro.textContent = err.message === "chave" ? "Chave inválida ou sem permissão." : "Não consegui falar com o GitHub. Tente de novo.";
      }
    };
  }
})();
