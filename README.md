# Achou Barato — deploy fora do Muse

Comparador de preços com **busca ao vivo** nas lojas brasileiras e botões de
compra só pelos links de afiliado do Gabriel. Site público: qualquer pessoa
abre pelo link, sem Muse e sem login.

## Como funciona

- `server.js` — servidor Node 20+, **zero dependências**. Serve o frontend e
  `GET /api/search?q=...`.
- Busca ao vivo: **Serper Search API** (4 consultas por busca, como as rodadas
  do comparador do Muse) → extração de preço por regex (só entra oferta com
  preço explícito em R$, nunca inventado) → agrupamento por produto →
  reescrita de afiliado em todos os botões.
- Afiliados (embutidos no código): Amazon `tag=achadosgab89-20`, Shopee
  `utm_source=an_gabrieltaty`, Magalu loja `achadosdogab89`, Mercado Livre
  perfil `gabrielangelo339`. Os 38 links de afiliado por produto gerados nos
  portais em 2026-12-06 estão em `data/affiliate-links.json` e têm prioridade.
- Cache de 6h em `data/search-cache.json` para não gastar crédito da API.

## Rodar local

```bash
cp .env.example .env   # preencher SERPER_API_KEY
npm start              # http://localhost:3000
```

Sem a chave, `/api/search` responde 503 explicando o que falta.

## Publicar (caminho recomendado: Render, grátis)

1. Criar conta no **GitHub** (e-mail + senha) e um repositório `achou-barato`;
   subir este diretório.
2. Criar conta na **Serper** (e-mail, sem cartão) em serper.dev e copiar
   a chave da API (plano gratuito: 2.500 créditos).
3. Criar conta no **Render** (e-mail ou GitHub, sem cartão) → New → Web
   Service → conectar o repositório → plano **Free** → criar.
4. No Render, em Environment, adicionar `SERPER_API_KEY` com a chave.
5. O Render dá um endereço `https://achou-barato.onrender.com` — é o link
   público. Testar buscando "esmalte", "iPhone 15" e "air fryer".

Limites do plano gratuito do Render: o serviço "dorme" após 15 min sem
visita e a primeira visita depois disso demora ~1 min para acordar; 750h/mês.
Quando o site ganhar tráfego, o plano pago é US$ 7/mês e não dorme.

## Por que não Vercel (grátis)?

O plano gratuito da Vercel (Hobby) é só para uso pessoal **não comercial** —
e o próprio guia de uso justo da Vercel conta site de afiliados como uso
comercial. Por isso o caminho recomendado é o Render (ou Cloudflare Workers).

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
