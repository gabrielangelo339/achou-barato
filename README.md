# Achou Barato — deploy fora do Muse

Comparador de preços com **busca ao vivo** nas lojas brasileiras e botões de
compra só pelos links de afiliado do Gabriel. Site público: qualquer pessoa
abre pelo link, sem Muse e sem login.

## Como funciona

- `src/index.js` — Cloudflare Worker, **zero dependências**. Serve o frontend
  (Static Assets, `public/`) e `GET /api/search?q=...`.
- Busca ao vivo: **Serper Search API** (4 consultas por busca, como as rodadas
  do comparador do Muse) → extração de preço por regex (só entra oferta com
  preço explícito em R$, nunca inventado) → agrupamento por produto →
  reescrita de afiliado em todos os botões.
- Afiliados (embutidos no código): Amazon `tag=achadosgab89-20`, Shopee
  `utm_source=an_gabrieltaty`, Magalu loja `achadosdogab89`, Mercado Livre
  perfil `gabrielangelo339`. Os 38 links de afiliado por produto gerados nos
  portais em 2026-12-06 estão em `data/affiliate-links.json` e embutidos no
  Worker (`src/index.js`) e têm prioridade.
- Cache de 6h em memória por isolate do Worker (KV opcional, ver
  `wrangler.toml`) para não gastar crédito da API.

## Rodar local

```bash
npx wrangler dev   # http://localhost:8787 (usa .dev.vars para a chave)
```

Sem a chave, `/api/search` responde 503 explicando o que falta.

## Publicar (caminho atual: Cloudflare Workers, grátis, sem cartão)

1. Criar conta na **Cloudflare** (e-mail, sem cartão) em dash.cloudflare.com
   e instalar o Wrangler: `npx wrangler login`.
2. Criar conta na **Serper** (e-mail, sem cartão) em serper.dev e copiar
   a chave da API (plano gratuito: 2.500 créditos).
3. No diretório do projeto: `npx wrangler secret put SERPER_API_KEY`
   (cola a chave quando pedir — ela nunca vai para o repositório).
4. `npx wrangler deploy` — a Cloudflare dá um endereço
   `https://achou-barato.<seu-subdomínio>.workers.dev`: é o link público.
5. Testar buscando "esmalte", "iPhone 15" e "air fryer".

Limites do plano gratuito da Cloudflare: 100 mil requisições/dia, sem
cartão, permite uso comercial. O Worker não "dorme" como o plano grátis
do Render. KV (cache compartilhado) é opcional — ver `wrangler.toml`.

## Caminho alternativo: Render (Node) — BLOQUEADO EM 2026-12-06

`server.js` + `render.yaml` mantêm a versão Node do mesmo servidor, mas o
Render passou a exigir **cartão cadastrado para implantar, mesmo no plano
Free** (modal "Add a card" ao clicar em Deploy). Sem cartão não há deploy
lá. Se o Gabriel cadastrar um cartão no Render, o caminho volta a valer
(ver `DEPLOY_PLAN.md`).

## Por que não Vercel (grátis)?

O plano gratuito da Vercel (Hobby) é só para uso pessoal **não comercial** —
e o próprio guia de uso justo da Vercel conta site de afiliados como uso
comercial. Por isso o caminho é Cloudflare Workers (ou Render, com cartão).

## Limites conhecidos

- A API pública do Mercado Livre devolve 403 sem token (testado em
  2026-12-06, inclusive do servidor). Ofertas do ML chegam via Serper.
- A busca ao vivo gasta 4 créditos Serper por termo novo (1 por consulta);
  com cache de 6h, 2.500 créditos cobrem ~625 buscas novas. Depois disso a
  busca para até comprar mais créditos, a menos que se troque de provedor
  (Tavily: 1.000 créditos/mês, sem cartão — mas o cadastro dela travou na
  verificação humana Cloudflare em 2026-12-06; Exa: US$ 10/mês de crédito,
  sem cartão).
- A extração de preço aqui é por regex, não por LLM como no comparador do
  Muse: pode trazer menos ofertas por busca no começo. Melhorar depois com
  um modelo barato é possível, mas não é necessário para lançar.
- Cache em memória é por isolate do Worker: um isolate novo começa vazio.
  Com KV ativado o cache passa a ser compartilhado.
