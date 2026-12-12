# Tour3D — tours virtuais de imóveis a partir de fotos e vídeos de celular

Sistema local, gratuito e de código aberto. Ele recebe fotos, panoramas 360° ou vídeos, **escolhe sozinho a modalidade viável** e gera uma pasta pronta para colocar em qualquer site com um `<iframe>`.

| Modalidade | Quando é escolhida | O que entrega |
|---|---|---|
| **1 · Tour fotográfico** | Poucas fotos comuns (as de anúncio) | Navegação entre as fotos originais, transições suaves e leve paralaxe. Aparece um selo: *"fotos reais, não é reconstrução 3D"* |
| **2 · Tour 360°** | Fotos equiretangulares (2:1) | Panoramas navegáveis com pontos de ligação entre ambientes |
| **3 · Tour 3D real** | Vídeo de percurso ou 30 ou mais fotos com sobreposição | Fotogrametria (COLMAP/GLOMAP) e Gaussian Splatting. Caminhada em primeira pessoa e visão geral sem teto (estilo *dollhouse*) |

**Nada é inventado:**
- O Modo 1 mostra as fotos originais, sem retoque. O mapa de profundidade só desloca a imagem levemente enquanto o mouse se move; em repouso, a foto é exibida exatamente como é.
- O Modo 3 só aceita o resultado se a fotogrametria posicionar pelo menos 60% das imagens. Ele remove tudo que está fora da área capturada e só deixa caminhar até 1,6 m de onde houve captura.
- Quando o material é insuficiente, o sistema **recusa o 3D**, explica o motivo, gera o tour fotográfico como alternativa e mostra **instruções de nova captura**.

## Arquitetura

```
uploads ─► análise de qualidade (OpenCV) ─► escolha da modalidade
             nitidez, exposição, textura,          │
             sobreposição (SIFT + RANSAC)          ├─ 1: fotos + profundidade (Depth Anything V2 Small) + ligações por correspondência
                                                   ├─ 2: panoramas (prévia leve + alta) + ligações automáticas
                                                   └─ 3: quadros nítidos do vídeo (ffmpeg) ─► COLMAP/GLOMAP (pycolmap)
                                                          ─► Gaussian Splatting (PyTorch) ─► limpeza/alinhamento ─► .splat
pacote web: index.html + tour.json + mídia + Three.js + Spark (splats) + GSAP  ─►  iframe em qualquer site
```

- `tour3d/hardware.py` detecta o hardware:
  - **NVIDIA + gsplat**: rasterizador CUDA, o mais rápido.
  - **Qualquer GPU do PyTorch** (CUDA, Apple MPS, AMD ROCm) ou **CPU**: rasterizador próprio em PyTorch puro (`tour3d/splat/raster.py`), validado pixel a pixel contra uma referência (`tests/test_raster.py`).
- O treino (`tour3d/splat/train.py`) segue o 3DGS original: inicializa nos pontos SfM, usa L1+SSIM, densificação adaptativa, poda e reset de opacidade. **Uma em cada 8 imagens fica fora do treino** para medir a fidelidade (PSNR) com honestidade. O painel mostra a comparação "foto real × reconstrução".
- O servidor (`tour3d/server.py`, FastAPI) tem uma fila e processa cada geração em um processo separado. `TOUR3D_WORKERS` define quantas rodam em paralelo.

## Requisitos de hardware

| Configuração | Modo 1 / Modo 2 | Modo 3 (cerca de 50 a 200 imagens) |
|---|---|---|
| Só CPU (4 núcleos, 16 GB) | segundos | **45 a 60 min** em resolução baixa (320 px), qualidade de prévia |
| Apple Silicon (MPS) | segundos | mais rápido que a CPU, mesmo código (não testado aqui) |
| NVIDIA RTX com 8 GB ou mais + `gsplat` | segundos | cerca de 10 a 30 min em 1280 px, qualidade alta (não testado aqui) |

## Instalação (Windows, macOS ou Linux)

Requer Python 3.10 ou mais recente e o **ffmpeg** no PATH (necessário só para vídeos).

```bash
cd tour3d
```

```bash
python -m venv .venv
```

Ative o ambiente: no Windows, `.venv\Scripts\activate`; no macOS/Linux, `source .venv/bin/activate`.

```bash
pip install -r requirements.txt
```

Com placa NVIDIA, instale também o acelerador opcional:

```bash
pip install gsplat
```

## Uso

**Painel (recomendado):**

```bash
python -m tour3d.cli serve
```

Abra http://127.0.0.1:8765 e siga os passos:
1. Crie um tour com o nome ou código do imóvel.
2. Arraste as fotos, panoramas ou vídeo. A análise aparece na hora.
3. Clique em **Gerar tour**. Depois, revise e edite os pontos ("Modo edição").
4. Copie o código `<iframe>` e baixe o `.zip`, ou use **Publicar no site**, que copia para `../tours/<slug>/`.

**Linha de comando (automação):**

```bash
python -m tour3d.cli analyze fotos/*.jpg
```

```bash
python -m tour3d.cli new "Laje comercial Pompeia" video.mp4 --mode auto
```

```bash
python -m tour3d.cli hardware
```

**Incorporar no anúncio** (depois de publicar a pasta em `tours/<slug>/`):

```html
<iframe src="/tours/<slug>/index.html" title="Tour virtual"
  style="width:100%;aspect-ratio:16/9;border:0;border-radius:12px"
  allow="fullscreen; gyroscope; accelerometer" allowfullscreen loading="lazy"></iframe>
```

## Guia de captura (celular comum)

**Tour 3D:**
- Grave um vídeo de 1 a 3 min por pavimento, andando devagar e sem cortes, com o celular na altura do peito.
- Use sempre a mesma lente e trave a exposição; acenda todas as luzes.
- Passe duas vezes por cada porta.
- Enquadre cantos, batentes, janelas e rodapés. Paredes lisas sozinhas não dão referência.

**Tour fotográfico:**
- Fotografe cada ambiente a partir da porta e de um canto.
- Para que o sistema ligue as fotos automaticamente, cada foto deve mostrar parte da seguinte.

**360°:** use uma câmera 360° ou o modo panorama 360° de um app e exporte em equiretangular (2:1).

## Navegação

| | Computador | Celular |
|---|---|---|
| Olhar em volta | arrastar com o mouse | arrastar com o dedo |
| Andar (3D) | WASD ou setas; clicar no piso ou nos círculos | tocar no piso ou nos círculos |
| Zoom | roda do mouse | pinça |
| Ambientes / tela cheia / visão geral | botões inferiores | botões inferiores |

## Licenças das dependências

- Three.js: MIT.
- Spark: MIT.
- GSAP: licença gratuita (*no-charge*).
- COLMAP/pycolmap: BSD.
- PyTorch: BSD.
- OpenCV: Apache-2.0.
- Depth Anything V2 Small: Apache-2.0.
- FastAPI: MIT.
- gsplat: Apache-2.0, opcional.

Todas são gratuitas e não exigem conta, API paga ou assinatura. Na primeira vez em que gera profundidade, o modelo é baixado do Hugging Face (cerca de 100 MB); depois tudo funciona offline.
