/* ===== EVI Imóveis - animações (GSAP + ScrollTrigger) =====
   Só deixa o site mais vivo: nada aqui muda dados ou botões.
   Quem pediu "reduzir movimento" no celular/computador vê o site parado. */
(function () {
  if (!window.gsap) return; // se o GSAP não carregar, o site funciona normal
  gsap.registerPlugin(ScrollTrigger);

  const mm = gsap.matchMedia();

  mm.add("(prefers-reduced-motion: no-preference)", () => {
    /* 1) Abertura: topo desce, título sobe palavra por palavra, botão aparece */
    const titulo = document.querySelector(".banner h1");
    if (titulo && !titulo.querySelector(".anim-palavra")) {
      titulo.innerHTML = titulo.textContent.trim().split(/\s+/)
        .map((p) => `<span class="anim-palavra"><span>${p}</span></span>`).join(" ");
    }
    gsap.timeline({ defaults: { ease: "power3.out" } })
      .from(".topo", { yPercent: -100, duration: 0.6 })
      .from(".banner h1 .anim-palavra > span", { yPercent: 110, duration: 0.8, stagger: 0.08 }, "-=0.2")
      .from(".banner p", { autoAlpha: 0, y: 20, duration: 0.6 }, "-=0.45")
      .from(".banner .botao", { autoAlpha: 0, scale: 0.85, duration: 0.5, ease: "back.out(2)" }, "-=0.3")
      .from(".abas .aba", { autoAlpha: 0, y: 24, duration: 0.5, stagger: 0.07 }, 0.5)
      .from(".filtros, .atalhos", { autoAlpha: 0, y: 24, duration: 0.6, stagger: 0.1 }, 0.7);

    /* 2) Fundo do banner se move devagar ao rolar (profundidade) */
    gsap.to(".banner", {
      backgroundPositionY: "40%",
      ease: "none",
      scrollTrigger: { trigger: ".banner", start: "top top", end: "bottom top", scrub: true },
    });

    /* 3) Botão fixo do WhatsApp: entra com pulo e "respira" a cada poucos segundos */
    gsap.from(".whats-fixo", { scale: 0, duration: 0.6, delay: 1.2, ease: "back.out(2.5)" });
    gsap.timeline({ repeat: -1, repeatDelay: 6, delay: 4 })
      .to(".whats-fixo", { scale: 1.12, duration: 0.3, ease: "power1.out" })
      .to(".whats-fixo", { scale: 1, duration: 0.5, ease: "elastic.out(1, 0.4)" });

    /* 4) Bairros e imóveis entram ao rolar a página.
          A lista é montada pelo script.js (e muda com os filtros), então observamos quando ela muda. */
    const lista = document.getElementById("lista");
    let jaAnimou = false;
    const animarLista = () => {
      // só o que ainda não foi animado (ao filtrar ou abrir "Ver mais", entram só os novos)
      gsap.utils.toArray("#lista .bairro__titulo:not([data-anim])").forEach((t) => {
        t.dataset.anim = "1";
        gsap.from(t, {
          autoAlpha: 0, x: -40, duration: 0.7, ease: "power3.out",
          scrollTrigger: { trigger: t, start: "top 90%", once: true },
        });
      });

      const cards = gsap.utils.toArray("#lista .card:not([hidden]):not([data-anim])");
      if (!cards.length) return;
      cards.forEach((c) => { c.dataset.anim = "1"; });
      // primeira vez: entrada mais elaborada; ao filtrar/trocar aba: troca rápida e suave
      const rapido = jaAnimou;
      jaAnimou = true;
      gsap.set(cards, { autoAlpha: 0, y: rapido ? 24 : 50, scale: rapido ? 0.97 : 1 });
      ScrollTrigger.batch(cards, {
        start: "top 95%",
        once: true,
        onEnter: (lote) => {
          gsap.to(lote, { autoAlpha: 1, y: 0, scale: 1, duration: rapido ? 0.45 : 0.7, stagger: rapido ? 0.05 : 0.12, ease: "power3.out", overwrite: true, clearProps: "transform,visibility,opacity" });
          lote.forEach((c) => {
            const img = c.querySelector(".foto img");
            if (img) gsap.fromTo(img, { scale: 1.12 }, { scale: 1, duration: 1.2, ease: "power2.out", clearProps: "transform" });
          });
        },
      });
      // só na primeira vez: ao filtrar, o refresh devolveria a página para onde estava
      // (atrapalhando a rolagem até o resultado); os gatilhos novos já se calculam sozinhos
      if (!rapido) ScrollTrigger.refresh();
    };
    let agendado = null;
    const obs = new MutationObserver(() => {
      cancelAnimationFrame(agendado);
      agendado = requestAnimationFrame(() => { animarLista(); contarAbas(); });
    });
    if (lista) {
      obs.observe(lista, { childList: true, subtree: true, attributeFilter: ["hidden"] });
      if (lista.children.length) animarLista();
    }

    /* 6) Contadores das abas sobem de 0 até o total (só na abertura) */
    let contou = false;
    const contarAbas = () => {
      if (contou) return;
      const alvos = gsap.utils.toArray(".abas .contador").filter((c) => /\d/.test(c.textContent));
      if (!alvos.length) return;
      contou = true;
      alvos.forEach((c, k) => {
        const total = parseInt(c.textContent.replace(/\D/g, ""), 10) || 0;
        const n = { v: 0 };
        gsap.to(n, { v: total, duration: 1.2, delay: 0.6 + k * 0.08, ease: "power2.out",
          onUpdate: () => { c.textContent = `(${Math.round(n.v)})`; } });
      });
    };

    /* 7) Janela "Ver detalhes": abre crescendo e as fotos aparecem uma a uma */
    const detalhe = document.getElementById("detalhe");
    if (detalhe) {
      new MutationObserver(() => {
        if (!detalhe.open) return;
        // a janela só esmaece; quem sobe e cresce é o conteúdo de dentro
        // (mexer em posição/tamanho da própria janela tira ela do modo "presa na tela")
        gsap.fromTo(detalhe, { opacity: 0 }, { opacity: 1, duration: 0.35, ease: "power2.out", clearProps: "opacity" });
        gsap.fromTo("#detalhe-conteudo", { y: 40, scale: 0.96 }, { y: 0, scale: 1, duration: 0.45, ease: "power3.out", clearProps: "transform" });
        const fotos = gsap.utils.toArray("#detalhe .galeria .foto").slice(0, 13);
        gsap.from(fotos, { autoAlpha: 0, scale: 0.9, duration: 0.4, stagger: 0.05, delay: 0.15, ease: "power2.out", clearProps: "transform,opacity,visibility" });
        gsap.from("#detalhe .detalhe__corpo > *", { autoAlpha: 0, y: 16, duration: 0.4, stagger: 0.04, delay: 0.25, ease: "power2.out", clearProps: "transform,opacity,visibility" });
        // características "sendo marcadas" uma a uma
        gsap.from("#detalhe .detalhe__corpo .beneficios li", { autoAlpha: 0, scale: 0.6, duration: 0.35, stagger: 0.03, delay: 0.55, ease: "back.out(2)", clearProps: "transform,opacity,visibility" });
        // depois de 2 s, o botão "Tenho interesse" dá um pulinho e um brilho passa por ele
        const botao = document.querySelector("#detalhe .detalhe__corpo .botao--whats");
        if (botao) {
          let brilho = botao.querySelector(".anim-brilho");
          if (!brilho) { brilho = document.createElement("span"); brilho.className = "anim-brilho"; botao.append(brilho); }
          gsap.timeline({ delay: 2 })
            .to(botao, { scale: 1.04, duration: 0.2, ease: "power1.out" })
            .to(botao, { scale: 1, duration: 0.5, ease: "elastic.out(1, 0.4)", clearProps: "transform" })
            .fromTo(brilho, { xPercent: -150 }, { xPercent: 450, duration: 0.9, ease: "power2.inOut" }, 0);
        }
      }).observe(detalhe, { attributes: true, attributeFilter: ["open"] });
    }

    /* 9) Foto em tela cheia: abre com zoom e, ao trocar, a nova foto desliza do lado certo */
    const visorEl = document.getElementById("visor");
    const visorFoto = document.getElementById("visor-foto");
    const contadorVisor = document.getElementById("visor-contador");
    if (visorEl && visorFoto && contadorVisor) {
      let ultimo = null;
      new MutationObserver(() => {
        if (visorEl.open) gsap.fromTo(visorFoto, { autoAlpha: 0, scale: 0.9 }, { autoAlpha: 1, scale: 1, duration: 0.4, ease: "power3.out", clearProps: "transform,opacity,visibility" });
        ultimo = null;
      }).observe(visorEl, { attributes: true, attributeFilter: ["open"] });
      new MutationObserver(() => {
        const [n, total] = contadorVisor.textContent.split("/").map((x) => parseInt(x, 10));
        if (ultimo !== null && n !== ultimo && visorEl.open) {
          let dir = n > ultimo ? 1 : -1;
          if (ultimo === total && n === 1) dir = 1;   // da última para a primeira
          if (ultimo === 1 && n === total) dir = -1;  // da primeira para a última
          gsap.fromTo(visorFoto, { autoAlpha: 0.2, x: dir * 80 }, { autoAlpha: 1, x: 0, duration: 0.35, ease: "power2.out", overwrite: true, clearProps: "transform,opacity,visibility" });
        }
        ultimo = n;
      }).observe(contadorVisor, { childList: true, characterData: true, subtree: true });
    }

    /* 5) Seção de contato e rodapé */
    gsap.from(".contato h2, .contato p, .contato .botao", {
      autoAlpha: 0, y: 30, duration: 0.7, stagger: 0.12, ease: "power3.out",
      scrollTrigger: { trigger: ".contato", start: "top 85%", once: true },
    });

    // fotos e fontes mudam a altura da página depois de carregar
    window.addEventListener("load", () => ScrollTrigger.refresh());

    return () => obs.disconnect();
  });

  /* 10) Janela do imóvel: sempre que o botão "Tenho interesse" não está na tela,
          aparece embaixo uma barra fixa com o preço e o botão do WhatsApp */
  const detalheEl = document.getElementById("detalhe");
  if (detalheEl) {
    let io = null;
    new MutationObserver(() => {
      if (!detalheEl.open) { if (io) io.disconnect(); return; }
      const conteudo = document.getElementById("detalhe-conteudo");
      const botao = conteudo && conteudo.querySelector(".detalhe__corpo .botao--whats");
      if (!botao) return;
      let barra = conteudo.querySelector(".detalhe-barra");
      if (!barra) {
        const preco = conteudo.querySelector(".detalhe__corpo .preco");
        barra = document.createElement("div");
        barra.className = "detalhe-barra";
        barra.innerHTML = `<span class="detalhe-barra__preco"></span><a class="botao botao--whats" target="_blank" rel="noopener">Tenho interesse</a>`;
        barra.querySelector(".detalhe-barra__preco").textContent = preco ? preco.textContent.trim() : "";
        barra.querySelector("a").href = botao.href;
        conteudo.append(barra);
      }
      const reduzir = matchMedia("(prefers-reduced-motion: reduce)").matches;
      gsap.set(barra, { yPercent: 120, autoAlpha: 0 });
      if (io) io.disconnect();
      io = new IntersectionObserver(([e]) => {
        const mostrar = !e.isIntersecting; // o botão principal não está na tela: mostra a barra
        gsap.to(barra, { yPercent: mostrar ? 0 : 120, autoAlpha: mostrar ? 1 : 0, duration: reduzir ? 0 : 0.35, ease: "power3.out", overwrite: true });
      }, { root: detalheEl, threshold: 0 });
      io.observe(botao);
    }).observe(detalheEl, { attributes: true, attributeFilter: ["open"] });
  }

  /* 8) Só no computador (mouse): card inclina em 3D seguindo o mouse e a foto aproxima */
  mm.add("(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)", () => {
    let atual = null;
    const mover = (e) => {
      const card = e.target.closest && e.target.closest("#lista .card");
      if (card !== atual) {
        if (atual) soltar(atual);
        atual = card;
        if (card) gsap.to(card.querySelector(".foto img"), { scale: 1.06, duration: 0.6, ease: "power2.out" });
      }
      if (!card) return;
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      gsap.to(card, { rotationY: px * 6, rotationX: -py * 6, y: -4, transformPerspective: 900, duration: 0.4, ease: "power2.out", overwrite: "auto" });
    };
    const soltar = (card) => {
      gsap.to(card, { rotationY: 0, rotationX: 0, y: 0, duration: 0.6, ease: "power3.out", overwrite: "auto", clearProps: "transform" });
      gsap.to(card.querySelector(".foto img"), { scale: 1, duration: 0.6, ease: "power2.out", clearProps: "transform" });
    };
    const sair = () => { if (atual) { soltar(atual); atual = null; } };
    document.addEventListener("mousemove", mover, { passive: true });
    document.addEventListener("mouseleave", sair);
    return () => { document.removeEventListener("mousemove", mover); document.removeEventListener("mouseleave", sair); };
  });
})();
