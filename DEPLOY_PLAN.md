# Plano de deploy — Achou Barato com busca de verdade e link público

Data: 2026-12-06. Investigação feita sem criar contas, sem publicar nada e
sem pedir senhas ao Gabriel.

## 1. Diagnóstico (por que o site atual não consegue)

- O site público atual (`achou-barato`, estático) só conhece 12 produtos:
  a busca é dentro do catálogo. Nenhum ajuste de CSS/JS muda isso.
- O comparador fullstack (`comparador-de-precos`) já busca ao vivo, mas a
  busca dele depende de ferramentas internas do Muse que não existem fora:
  `ctx.tool.web_search` (busca na web) + `ctx.inference.complete` (LLM que
  extrai preço/nome das ofertas) + SQLite/Drizzle + blobs. Não dá para
  "exportar" o comparador e publicar igual: o código-fonte existe em
  `~/workspace/ts-spaces/comparador-de-precos/` (React + `server/src/actions.ts`,
  2.625 linhas), mas ele só roda no runtime do Muse. Reaproveitar o front
  exigiria reescrever o servidor — foi o que já foi preparado (abaixo).
- Tentativa anterior numa página estática falhou por motivo real: a API
  pública do Mercado Livre (`api.mercadolibre.com/sites/MLB/search`) devolve
  **403** sem token de aplicativo autenticado — confirmado de novo nesta
  investigação, do servidor (curl, 2026-12-06), não só do navegador. As
  lojas não oferecem busca pública chamável pelo navegador.

## 2. A arquitetura que funciona fora do Muse

```
Visitante (qualquer navegador, sem login)
   → Render (servidor Node gratuito, link público)
   → /api/search?q=esmalte
   → Serper Search API (4 consultas: genérica + lojas nomeadas)
   → extração de preço por regex (só preço explícito em R$)
   → agrupamento por produto + menor preço em destaque
   → reescrita de afiliado em TODOS os botões de compra
```

- **Hospedagem recomendada: Render, plano Free.** Motivos: aceita servidor
  Node de verdade (não só site estático), sem cartão de crédito, deploy
  automático a partir do GitHub, HTTPS e endereço público incluídos.
  Limites: dorme após 15 min sem visita (primeira visita depois demora
  ~1 min); 750h/mês; banco Postgres gratuito expira em 30 dias — por isso
  o projeto usa cache em arquivo, não banco.
- **Por que não Vercel grátis:** o plano Hobby da Vercel é só para uso
  pessoal não comercial, e o guia de uso justo da Vercel classifica site
  de afiliados como uso comercial. Usar o Hobby aqui arrisca o site ser
  pausado. Vercel Pro (US$ 20/mês) resolveria, mas não é o caminho grátis.
- **Alternativa: Cloudflare Workers (Free).** Também sem cartão, 100 mil
  requisições/dia, ativos estáticos ilimitados e permite uso comercial.
  Exige reescrever o servidor no formato Worker (o código atual é Node
  puro e precisaria de adaptação). É o plano B se o Render der problema.
- **Busca: Serper API, plano Free (grátis).** 2.500 créditos na criação,
  sem cartão de crédito, 1 crédito por consulta. O projeto gasta 4
  créditos por termo novo (4 consultas por busca), com cache de 6h: cobre
  ~625 buscas novas. Quando acabar, a busca para até comprar mais créditos.
  Alternativas sem cartão: Tavily (1.000 créditos/mês) — o cadastro dela
  travou na verificação humana Cloudflare em 2026-12-06, inclusive com o
  próprio Gabriel tentando — e Exa (US$ 10 de crédito/mês). Brave exige
  cartão (US$ 5 de crédito/mês).
- **Extração de preço:** por regex nesta primeira versão (sem LLM). Custo
  zero, mas pode devolver menos ofertas que o comparador do Muse em alguns
  termos. Evolução futura: chamar um LLM barato só para extrair ofertas.

## 3. O que já está preparado (pronto para subir)

Diretório `~/workspace/achou-barato-deploy/`:

| Arquivo | O que é |
|---|---|
| `server.js` | Servidor Node 20+, zero dependências. `/api/search`, `/api/health`, `/api/affiliate-links`, serve o frontend. Regras de afiliado e de agrupamento copiadas do comparador. |
| `public/index.html` | Frontend novo (verde escuro + dourado, como o premium): busca, grade de resultados, menor preço em destaque, botões Comprar, fallback com links de busca nas lojas quando não há oferta. |
| `data/affiliate-links.json` | Os 38 links de afiliado por produto gerados nos portais em 2026-12-06 (16 Shopee, 7 Magalu, 6 Mercado Livre, 9 Amazon), extraídos dos arquivos `links-*.md`. |
| `package.json` | Sem dependências; `npm start` roda o servidor. |
| `render.yaml` | Configuração do serviço no Render (plano Free, health check). |
| `.env.example` | Modelo da variável `SERPER_API_KEY` (sem valor real). |
| `README.md` | Como rodar e como publicar, passo a passo. |

Testado localmente em 2026-12-06: servidor sobe, `/api/health` responde
`{"ok":true,"affiliateLinks":38}`, `/api/search` sem chave responde 503
explicativo, frontend serve 200. **A busca ao vivo ainda NÃO foi testada
de ponta a ponta** — falta a chave da Serper (conta criada e verificada
em 2026-12-06, plano Free com 2.500 créditos; a chave existe no painel
da Serper e deve ser colada direto no Render, sem passar pelo chat).

## 4. O que falta do Gabriel (só ele pode fazer)

1. **Conta no GitHub** (e-mail + senha, no celular, pelo navegador ou app
   GitHub). É onde o código vai morar; Render e Cloudflare deployam a
   partir dela. ~5 min.
2. **Conta na Serper** (e-mail, sem cartão) em serper.dev → copiar a
   chave da API. ~3 min. Sem isso a busca ao vivo não liga.
3. **Conta no Render** (e-mail ou "entrar com GitHub", sem cartão) →
   New → Web Service → conectar o repositório `achou-barato` → plano Free
   → colar a `SERPER_API_KEY` em Environment. ~10 min.
4. **Testar o link público** que o Render gerar
   (`https://achou-barato.onrender.com`): buscar "esmalte", "iPhone 15",
   "air fryer" e confirmar que aparecem produtos com preço e botão Comprar
   com os links dele.

Nada disso pede senha de banco, cartão de crédito ou documento. As três
contas são gratuitas e o Gabriel faz tudo pelo celular, no navegador.

## 5. Passo a passo (ordem)

1. Gabriel cria as contas (GitHub → Serper → Render) e me passa só a
   chave da Serper (ou cola ele mesmo no Render — melhor ainda, a chave
   nunca precisa passar pelo chat).
2. Eu subo o código do diretório `achou-barato-deploy` para o repositório
   dele no GitHub.
3. Conecto o Render ao repositório (com ele, no navegador dele, ou com
   as credenciais dele via fluxo seguro — a confirmar na hora).
4. Testo o link público com 3 buscas reais e corrijo o que falhar.
5. Aviso: o link público do Muse (`muse.ai/s/achou-barato-...`) continua
   sendo o site estático antigo; o link novo do Render passa a ser o
   oficial do Achou Barato. O QR Code precisará ser refeito para o novo
   endereço.

## 6. Custos (para o Gabriel saber)

| Item | Custo |
|---|---|
| GitHub | Grátis |
| Render (Free) | Grátis (dorme após 15 min sem visita) |
| Serper (Free) | Grátis, 2.500 créditos na criação (~625 buscas novas com cache) |
| **Total para lançar** | **R$ 0** |
| Se o site crescer | Render US$ 7/mês (não dorme) + créditos Serper avulsos ou outro provedor |

## 7. Riscos e limites honestos

- A busca ao vivo depende de um serviço pago por fora (Serper). No plano
  grátis ela tem teto mensal; se o site viralizar, a busca para no fim do
  mês até pagar ou trocar de provedor.
- A extração por regex pode errar em páginas com preço mal formatado no
  trecho da busca; o comparador do Muse usava LLM e era mais tolerante.
- O plano gratuito do Render dorme: a primeira visita após um tempo sem
  acesso demora ~1 min. Isso pode parecer "site lento" no começo.
- A Monetização continua dependendo das contas de afiliado dele (Shopee
  com fiscal "em avaliação", Magalu 70%, Mercado Livre via Mercado Pago,
  Amazon sem dados de pagamento verificados) — o site novo não muda isso.
