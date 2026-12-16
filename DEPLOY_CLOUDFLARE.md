# Deploy na Cloudflare (Workers + KV + R2)

Este guia mostra como hospedar o **Livia Influencer Studio** na sua outra conta da Cloudflare com zero custo de servidor dedicado.

---

## Opção A — Direto pelo Painel da Cloudflare + GitHub (Mais fácil, sem precisar instalar Node no Mac)

### 1. Suba o código para o GitHub
Faça `git add .`, `git commit` e `git push` para o repositório `petersilvahs/Livia`.

### 2. Crie o KV e o R2 na sua outra conta Cloudflare
Faça login na conta Cloudflare desejada em https://dash.cloudflare.com:
1. **KV Namespace**: vá em **Storage & Databases → Workers KV → Create** e crie um namespace chamado `STUDIO_KV`. Copie o **ID** gerado.
2. **R2 Bucket**: vá em **Storage & Databases → R2 Object Storage → Create bucket** e crie o bucket chamado `livia-studio-media`.

### 3. Atualize o ID do KV no `wrangler.jsonc`
Abra [wrangler.jsonc](./wrangler.jsonc) e troque `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` pelo ID do passo anterior, depois faça `git commit` e `git push`.

### 4. Conecte o GitHub ao Cloudflare Workers
1. No painel da Cloudflare, vá em **Compute (Workers) → Workers & Pages → Create → Continue with GitHub**.
2. Selecione o repositório `petersilvahs/Livia`.
3. Em **Deploy command**, deixe `npx wrangler deploy` (sem precisar de build command).
4. Clique em **Save and Deploy**.

### 5. Configure os Secrets (Segurança obrigatória!)
No Worker recém-criado, vá em **Settings → Variables and Secrets → Add**:
- `GEMINI_API_KEY` *(Secret)*: sua chave `AIza...` do Google AI Studio.
- `DASHBOARD_PASSWORD` *(Secret)*: uma senha forte para proteger o painel (qualquer usuário + essa senha na telinha de login do navegador).

### 6. Suba as 10 fotos de referência da Lívia
1. Abra a URL do seu Worker (ex: `https://livia-influencer-studio.<seu-subdominio>.workers.dev`).
2. Vá em **🧬 Bíblia da Personagem** (a identidade e o Master Identity Prompt da Lívia já vêm pré-carregados!).
3. Arraste as fotos da pasta local `media/refs/` (começando pelas `01` a `06`) para a área de upload — elas serão salvas automaticamente no **Cloudflare R2**.

---

## Opção B — Deploy pelo Terminal (CLI)

Se você instalar o Node.js 22+ no Mac:

```bash
npm install
npx wrangler login                        # Faça login na conta Cloudflare desejada
npx wrangler kv namespace create STUDIO_KV
npx wrangler r2 bucket create livia-studio-media
# Cole o id do KV retornado em wrangler.jsonc
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put DASHBOARD_PASSWORD
npm run deploy
```
