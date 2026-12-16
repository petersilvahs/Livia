# AI Influencer Studio (Gemini API)

Painel web local para centralizar a produção em escala de uma influenciadora de IA para **Instagram (Reels, Feed, Carrossel), TikTok e YouTube Shorts** usando 100% a **Gemini API**.

## Como iniciar

### macOS / Linux
1. Execute `./start.sh` (ou `python3 server.py`).
2. O painel abrirá em `http://localhost:3847`.

### Windows
1. Dê um duplo clique em `start.bat` (ou execute `pwsh -File server.ps1`, ou `python3 server.py`).
2. O painel abrirá em `http://localhost:3847`.

### Primeira configuração
- Clique em **Configurar Gemini API** no topo e cole sua `GEMINI_API_KEY` (obtida no [Google AI Studio](https://aistudio.google.com/apikey)).

## Fluxo Otimizado da Equipe

1. **Bíblia da Personagem**: Cadastre a identidade, estilo fotográfico, voz e envie de 3 a 6 fotos de referência da personagem.
2. **Fábrica de Pautas**: Gere lotes semanais (3 a 10 posts) com roteiro de fala, prompt de imagem, prompt de vídeo e legendas prontas para Instagram e TikTok/Shorts (`gemini-4-hydrogen`).
3. **Estúdio Visual (Imagem → Vídeo)**:
   - Gere imagens mantendo o rosto consistente usando as fotos de referência (`gemini-nano-banana-2.1` ou `gemini-3-pro-image`).
   - Aprove a melhor foto com 1 clique e anime direto em vídeo vertical 9:16 com fala nativa (`gemini-omni-1.2-flash`).
4. **Fila de Publicação**: Copie legendas/hashtags com 1 clique e acesse todas as mídias salvas localmente em `media/images/` e `media/videos/`.
