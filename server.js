// Achou Barato — servidor standalone (fora do Muse).
// Zero dependências: só Node 20+ (fetch global). Serve o frontend em public/
// e expõe GET /api/search?q=... com busca AO VIVO nas lojas.
//
// Como a busca funciona (espelha o comparador do Muse, sem as ferramentas
// internas dele):
//   1. Serper Search API (https://google.serper.dev/search) — 4 consultas por
//      busca, como as rodadas do comparador: genérica + lojas nomeadas.
//      Chave em SERPER_API_KEY (plano gratuito: 2.500 créditos, sem cartão;
//      1 crédito por consulta; com cache de 6h, ~625 buscas novas/mês).
//   2. Extração de preço por regex (R$ ...) a partir de título/conteúdo dos
//      resultados — nunca inventa preço: só entra oferta com preço explícito.
//   3. Agrupamento por produto (mesmo modelo/variante) e menor preço em destaque.
//   4. Reescrita de afiliado em TODOS os botões de compra (regra do Gabriel):
//        Amazon  -> tag=achadosgab89-20
//        Shopee  -> utm_source=an_gabrieltaty&utm_medium=affiliates
//        Magalu  -> magazineluiza.com.br/... vira magazinevoce.com.br/achadosdogab89/...
//        Mercado Livre -> link do produto + perfil gabrielangelo339
//      Links de afiliado por produto (data/affiliate-links.json, 38 links
//      gerados nos portais em 2026-12-06) têm prioridade sobre a reescrita.
//   5. Cache em disco (data/search-cache.json, 6h) para não gastar crédito
//      da API de busca com o mesmo termo.
//
// O que NÃO funciona aqui (limites honestos):
//   - A API pública do Mercado Livre (api.mercadolibre.com) devolve 403
//     sem token de app autenticado — testado em 2026-12-06. Ofertas do ML
//     chegam via Serper (trechos de busca com preço), não pela API oficial.
//   - Sem SERPER_API_KEY, /api/search responde 503 explicando o que falta;
//     o frontend então mostra os links de afiliado por produto do catálogo.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const SERPER_KEY = process.env.SERPER_API_KEY || "";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6h, igual ao comparador
const CACHE_FILE = path.join(__dirname, "data", "search-cache.json");

const AFFILIATES = {
  amazonTag: "achadosgab89-20",
  shopeeCode: "gabrieltaty",
  magaluStore: "achadosdogab89",
  mlProfile: "gabrielangelo339",
};

// ---------- dados ----------
const affiliateLinks = JSON.parse(
  fs.readFileSync(path.join(__dirname, "data", "affiliate-links.json"), "utf8"),
);

function loadCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); } catch { return {}; }
}
function saveCache(cache) {
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); } catch {}
}

// ---------- lojas ----------
const RETAILERS = [
  { host: "amazon.com.br", store: "Amazon" },
  { host: "magazineluiza.com.br", store: "Magazine Luiza" },
  { host: "mercadolivre.com.br", store: "Mercado Livre" },
  { host: "shopee.com.br", store: "Shopee" },
  { host: "casasbahia.com.br", store: "Casas Bahia" },
  { host: "kabum.com.br", store: "KaBuM!" },
  { host: "americanas.com.br", store: "Americanas" },
  { host: "fastshop.com.br", store: "Fast Shop" },
  { host: "carrefour.com.br", store: "Carrefour" },
  { host: "drogasil.com.br", store: "Drogasil" },
  { host: "drogaraia.com.br", store: "Droga Raia" },
  { host: "paguemenos.com.br", store: "Pague Menos" },
  { host: "panvel.com", store: "Panvel" },
];
function storeFromUrl(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return RETAILERS.find((r) => host === r.host || host.endsWith("." + r.host))?.store || null;
  } catch { return null; }
}
function isProductPage(url) {
  // Página de busca/categoria de loja não é página de produto.
  try {
    const u = new URL(url);
    if (u.hostname.startsWith("lista.")) return false;
    if (/^\/(s|busca|search|pesquisa)\/?$/.test(u.pathname)) return false;
    if (u.searchParams.has("k") && !u.pathname.includes("/dp/")) return false;
    return true;
  } catch { return false; }
}

// ---------- reescrita de afiliado (TODO botão de compra passa por aqui) ----------
function affiliateUrl(url, store) {
  try {
    const u = new URL(url);
    if (store === "Amazon") {
      u.searchParams.set("tag", AFFILIATES.amazonTag);
      return u.toString();
    }
    if (store === "Shopee") {
      u.searchParams.set("utm_source", `an_${AFFILIATES.shopeeCode}`);
      u.searchParams.set("utm_medium", "affiliates");
      return u.toString();
    }
    if (store === "Magazine Luiza") {
      // Oferta da Magalu sai pela loja do Gabriel no Magazine Você.
      return `https://www.magazinevoce.com.br/${AFFILIATES.magaluStore}${u.pathname}${u.search}`;
    }
    return u.toString(); // Mercado Livre: URL do produto; perfil no campo profileUrl
  } catch { return url; }
}
function productAffiliateLink(productName, store) {
  const key = normalize(productName);
  const hit = affiliateLinks.find(
    (l) => l.store === storeKey(store) && normalize(l.name).includes(key.slice(0, 18)),
  );
  return hit?.url || null;
}
function storeKey(store) {
  return { "Amazon": "amazon", "Shopee": "shopee", "Magazine Luiza": "magalu", "Mercado Livre": "mercadolivre" }[store] || store.toLowerCase();
}

// ---------- normalização / agrupamento (mesma regra do comparador) ----------
function normalize(s) {
  return (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/(\d+)\s*(gb|tb|mb|kg|ml|l|pol|hz|w|v)\b/g, "$1$2")
    .replace(/[^a-z0-9]+/g, " ").trim();
}
function specTokens(name) {
  return new Set(normalize(name).split(" ").filter((t) => /\d/.test(t)));
}
function sameProduct(a, b) {
  if (normalize(a) === normalize(b)) return true;
  const sa = specTokens(a), sb = specTokens(b);
  if (sa.size !== sb.size || ![...sa].every((t) => sb.has(t))) return false;
  const ta = new Set(normalize(a).split(" ").filter(Boolean));
  const tb = new Set(normalize(b).split(" ").filter(Boolean));
  let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
  const union = new Set([...ta, ...tb]).size;
  return union > 0 && inter / union >= 0.5;
}

// ---------- extração de preço (regex, sem LLM) ----------
const PRICE_RE = /R\$\s?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d+(?:\.\d{3})+)/g;
function parsePrice(text) {
  const m = [...(text || "").matchAll(PRICE_RE)];
  if (!m.length) return null;
  const prices = m.map((x) => parseFloat(x[1].replace(/\./g, "").replace(",", "."))).filter((v) => v > 0);
  return prices.length ? Math.min(...prices) : null; // menor preço citado
}
function cleanName(title) {
  return title.replace(/\s*[-|–]\s*(Amazon|Magazine Luiza|Mercado Livre|Shopee|Casas Bahia|KaBuM!).*$/i, "")
    .replace(/R\$\s?[\d.,]+/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
}

// ---------- busca ao vivo (Serper) ----------
// Serper: POST https://google.serper.dev/search, header X-API-KEY,
// body { q, gl: "br", hl: "pt-br", num: 10 }.
// Resposta: { organic: [{ title, link, snippet, ... }], ... }.
// Serper não tem include_domains como a Tavily: as rodadas usam o termo
// + nome da loja, e o filtro por loja é feito depois, pela URL.
async function serperSearch(query) {
  const res = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": SERPER_KEY },
    body: JSON.stringify({ q: query, gl: "br", hl: "pt-br", num: 10 }),
  });
  if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
  const data = await res.json();
  return (data.organic || []).map((r) => ({
    title: r.title || "",
    url: r.link || "",
    content: r.snippet || "",
  }));
}

async function liveSearch(query) {
  const rounds = [
    `${query} preço comprar Brasil menor preço`,
    `${query} oferta loja online preço reais`,
    `${query} Amazon Magazine Luiza Mercado Livre Shopee preço comprar`,
    `${query} site:magazineluiza.com.br OR site:mercadolivre.com.br ${query} preço`,
  ];
  const seen = new Set(); const rows = [];
  for (const q of rounds) {
    const results = await serperSearch(q).catch(() => []);
    for (const r of results) {
      if (r.url && !seen.has(r.url)) { seen.add(r.url); rows.push(r); }
    }
    if (rows.length >= 25) break; // já tem material suficiente
  }
  // Extrai ofertas: só entra o que tem preço explícito no título/conteúdo.
  const groups = [];
  for (const r of rows) {
    const store = storeFromUrl(r.url);
    if (!store || !isProductPage(r.url)) continue;
    const price = parsePrice(`${r.title} ${r.content || ""}`);
    if (!price) continue;
    const name = cleanName(r.title);
    if (!name || name.length < 4) continue;
    let g = groups.find((x) => sameProduct(x.name, name));
    if (!g) { g = { name, offers: [] }; groups.push(g); }
    if (!g.offers.some((o) => o.store === store)) {
      const buyUrl = productAffiliateLink(name, store) || affiliateUrl(r.url, store);
      g.offers.push({ store, price, url: buyUrl, sourceUrl: r.url,
        mlProfile: store === "Mercado Livre" ? `https://www.mercadolivre.com.br/social/${AFFILIATES.mlProfile}` : null });
    } else {
      const prev = g.offers.find((o) => o.store === store);
      if (price < prev.price) prev.price = price;
    }
  }
  return groups
    .filter((g) => g.offers.length > 0)
    .map((g) => {
      const offers = g.offers.sort((a, b) => a.price - b.price);
      const lowest = offers[0].price, highest = offers[offers.length - 1].price;
      return { ...g, offers, lowestPrice: lowest, highestPrice: highest,
        saving: Math.round((highest - lowest) * 100) / 100, offerCount: offers.length };
    })
    .sort((a, b) => b.saving - a.saving || b.offerCount - a.offerCount || a.lowestPrice - b.lowestPrice)
    .slice(0, 10);
}

// ---------- servidor HTTP ----------
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };
const PUBLIC = path.join(__dirname, "public");

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (url.pathname === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, serperConfigured: Boolean(SERPER_KEY), affiliateLinks: affiliateLinks.length }));
  }

  if (url.pathname === "/api/search") {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) { res.writeHead(400, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: "Informe q=" })); }
    if (!SERPER_KEY) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "Busca ao vivo indisponível: falta a chave SERPER_API_KEY no servidor.", products: [] }));
    }
    const cache = loadCache();
    const hit = cache[q.toLowerCase()];
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ query: q, cached: true, products: hit.products }));
    }
    try {
      const products = await liveSearch(q);
      cache[q.toLowerCase()] = { at: Date.now(), products };
      saveCache(cache);
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ query: q, cached: false, products }));
    } catch (e) {
      res.writeHead(502, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: `Falha na busca ao vivo: ${e.message}`, products: [] }));
    }
  }

  if (url.pathname === "/api/affiliate-links") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(affiliateLinks));
  }

  // Arquivos estáticos
  let file = url.pathname === "/" ? "/index.html" : url.pathname;
  const fp = path.join(PUBLIC, decodeURIComponent(file));
  if (!fp.startsWith(PUBLIC) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Não encontrado");
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(fp)] || "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});

server.listen(PORT, () => console.log(`Achou Barato em http://localhost:${PORT} (Serper: ${SERPER_KEY ? "configurado" : "FALTA SERPER_API_KEY"})`));
