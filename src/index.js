// Achou Barato — Cloudflare Worker (plano gratuito, sem cartão).
//
// Mesmo servidor do server.js (Node/Render), reescrito para o formato
// Worker: um único fetch handler, fetch nativo, zero dependências de Node
// (sem fs/http/path). O frontend é servido via Static Assets (public/,
// binding ASSETS no wrangler.toml); este Worker só atende /api/*.
//
// Como a busca funciona (igual ao comparador do Muse, sem as ferramentas
// internas dele):
//   1. Serper Shopping API (https://google.serper.dev/shopping) — FONTE
//      PRIMÁRIA, 1 consulta por busca: devolve resultados estruturados
//      (título, preço, loja, link e FOTO REAL do produto). É ela que
//      permite comparar o mesmo produto entre lojas e mostrar foto em
//      quase todos os produtos. Se ela falhar ou voltar vazia, o orgânico
//      abaixo assume sozinho. O endpoint existe: sem chave devolve 403,
//      igual ao /search (testado em 2026-12-07; um caminho inexistente
//      devolveria 404).
//   1a. Serper Search API (https://google.serper.dev/search) — 8 rodadas
//      site: por loja afiliada (amazon.com.br, magazineluiza.com.br,
//      mercadolivre.com.br, shopee.com.br — duas por loja, "preço" e
//      "menor preço"), como complemento do shopping. Lojas sem afiliado
//      (Americanas, Casas Bahia etc.) NÃO são tiradas: continuam aparecendo
//      na comparação, mas nenhuma oferta afiliada é descartada por
//      deduplicação ou pelo filtro de preço absurdo em favor de uma
//      não-afiliada. Chave em SERPER_API_KEY (secret do Worker — nunca no
//      código nem no repositório; plano gratuito: 2.500 créditos, sem cartão;
//      1 crédito por consulta; com cache de 6h, ~250 buscas novas/mês
//      (1 shopping + 8 orgânicas + 1 de imagens = 10 créditos por busca nova).
//   1b. Serper Images API (https://google.serper.dev/images) — no máximo
//      1 consulta por busca com a mesma chave, SÓ para os produtos que
//      ficaram sem foto depois do shopping e do orgânico (a foto do
//      resultado de compras/orgânico tem prioridade: é a foto real da
//      loja). Sem correspondência, image fica null e o frontend mostra o
//      placeholder da categoria.
//   2. Preço: estruturado do shopping quando vem dele; senão, extração
//      por regex (R$ ...) a partir de título/conteúdo dos resultados —
//      nunca inventa preço: só entra oferta com preço explícito.
//      Filtros de qualidade: páginas de busca/categoria (ex.: /busca/,
//      /categoria/, /s?k=, lista.mercadolivre.com.br) são SEMPRE descartadas
//      — se a loja só tiver listagem, ela fica de fora daquele produto;
//      preço de parcela é descartado (marcador "12x"/"parcela"/"por mês"
//      perto do preço, antes dele); títulos genéricos ("Loja Oficial", só o
//      nome da loja) são descartados; dentro de um produto, ofertas de lojas
//      SEM afiliado abaixo de 15% da mediana dos preços do grupo (parcela
//      ou erro de extração) são descartadas — oferta afiliada nunca é
//      descartada por esse filtro.
//   3. Agrupamento por produto (mesmo modelo/variante) e menor preço em destaque.
//   4. Reescrita de afiliado em TODOS os botões de compra (regra do Gabriel):
//        Amazon  -> tag=achadosgab89-20
//        Shopee  -> utm_source=an_gabrieltaty&utm_medium=affiliates
//        Magalu  -> magazineluiza.com.br/... vira magazinevoce.com.br/achadosdogab89/...
//        Mercado Livre -> link do produto + perfil gabrielangelo339
//      Links de afiliado por produto (38 links gerados nos portais em
//      2026-12-06) têm prioridade sobre a reescrita.
//   5. Cache de 6h (igual ao comparador): em memória por isolate do Worker.
//      Opcional: KV (binding SEARCH_CACHE no wrangler.toml) — se existir,
//      o cache também é persistido no KV e compartilhado entre isolates.
//
// O que NÃO funciona aqui (limites honestos):
//   - A API pública do Mercado Livre (api.mercadolibre.com) devolve 403
//     sem token de app autenticado — testado em 2026-12-06. Ofertas do ML
//     chegam via Serper (trechos de busca com preço), não pela API oficial.
//   - Sem SERPER_API_KEY, o Worker usa o fallback sem chave (DuckDuckGo
//     HTML): /api/search continua funcionando, com o campo `provider`
//     informando qual provedor respondeu ("serper" ou "duckduckgo").
//     Se a Serper estiver configurada ela é usada primeiro; o DuckDuckGo
//     só entra sem chave ou se a Serper falhar.
//   - Cache em memória é por isolate: cada datacenter/isolate novo começa
//     vazio e a primeira busca do termo gasta créditos de novo. Com KV
//     (opcional) o cache passa a ser compartilhado.

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6h, igual ao comparador
const CACHE_TTL_S = 6 * 60 * 60;

const AFFILIATES = {
  amazonTag: "achadosgab89-20",
  shopeeCode: "gabrieltaty",
  magaluStore: "achadosdogab89",
  mlProfile: "gabrielangelo339",
};

// ---------- dados ----------
// 38 links de afiliado por produto gerados nos portais em 2026-12-06
// (16 Shopee, 6 Mercado Livre, 9 Amazon, 7 Magalu). Copiados exatamente de
// data/affiliate-links.json — este arquivo é a fonte; manter os dois iguais.
const affiliateLinks = [
  { store: 'shopee', name: 'Iphone 13 128gb Original — R$ 2.450,00 — comissão 7%', url: 'https://s.shopee.com.br/907Km2Mi3c' },
  { store: 'shopee', name: 'Iphone 13 pro/13 Pro Max 128gb Original — R$ 3.150,00 — comissão 7%', url: 'https://s.shopee.com.br/9AQkyLmKrj' },
  { store: 'shopee', name: 'IPhone 11 128gb/64gb Original — R$ 1.800,00 — comissão 7%', url: 'https://s.shopee.com.br/2LaQpnYPvG' },
  { store: 'shopee', name: 'Apple iPhone 16e 6,1" 48MP iOS 5G — R$ 3.617,78 — comissão 4%', url: 'https://s.shopee.com.br/5fqsnvhj5F' },
  { store: 'shopee', name: 'Air Fryer Oven Philco 11L PFR2000P — R$ 349,90 — comissão 3%', url: 'https://s.shopee.com.br/1CW3XXgzn' },
  { store: 'shopee', name: 'Fritadeira Air Fryer Itatiaia 3,5L — R$ 179,87 — comissão 7%', url: 'https://s.shopee.com.br/3g5oQHjiev' },
  { store: 'shopee', name: 'Fritadeira Elétrica 4L com Cesto de Vidro 1500W AFV-101 — R$ 374,99 — comissão 12%', url: 'https://s.shopee.com.br/1W1JqJEJLJ' },
  { store: 'shopee', name: 'Console PlayStation 5 Slim Edição Digital 825GB - PS5 — R$ 9.999,00 — comissão 3%', url: 'https://s.shopee.com.br/1Lhte1jTaZ' },
  { store: 'shopee', name: 'Suporte para Ps5 Playstation 5 Base Vertical Slim Fat Pro Mesa Dock — R$ 13,99 — comissão 10%', url: 'https://s.shopee.com.br/2LaQps64IV' },
  { store: 'shopee', name: 'Base Carregador Para 2 Controles PS5 — R$ 41,55 — comissão 3%', url: 'https://s.shopee.com.br/4fyLcAJ7A2' },
  { store: 'shopee', name: 'Senbenbao X55 Fones De Ouvido TWS — R$ 20,37 — comissão 13%', url: 'https://s.shopee.com.br/LpMSDzbdG' },
  { store: 'shopee', name: 'Fone de ouvido Bluetooth Sem Fio Headphone Bluetooth Recarregável P9 Air Top Casual Esportivo — R$ 24,87 — comissão 6%', url: 'https://s.shopee.com.br/6fjPzrt5vi' },
  { store: 'shopee', name: 'Jogo de Panelas 11 Peças Antiaderente Marrom Estampada Premium Panela de Pressão 4,3L — R$ 419,90 — comissão 9%', url: 'https://s.shopee.com.br/8VB4BFyuT5' },
  { store: 'shopee', name: 'Jogo de Panela Antiaderente 10 Pçs Panela de Pressão 2,5L — R$ 359,99 — comissão 11%', url: 'https://s.shopee.com.br/9AQkyUDyFU' },
  { store: 'shopee', name: 'KIT Skin Care ANTI OLEOSIDADE + Skin Care ANTI ACNE - KIT facial RHENUKS c/ 4 itens cada — R$ 60,00 — comissão 7%', url: 'https://s.shopee.com.br/qld3C0tFa' },
  { store: 'shopee', name: 'Beleza e Autocuidado Kit Skincare Mãe Eu Amo Você — R$ 36,73 — comissão 18%', url: 'https://s.shopee.com.br/40iep161N0' },
  { store: 'mercadolivre', name: 'Apple iPhone 15 (128 GB) - Preto - Loja Oficial Apple — R$ 3.615,84 no Pix ou R$ 3.888 em 10x', url: 'https://meli.la/2hHPRfg' },
  { store: 'mercadolivre', name: 'Fritadeira sem óleo air fryer 4L Mondial 1500W AFN-40-BFT — R$ 361,87 no Pix ou R$ 402,08 em 8x', url: 'https://meli.la/2NBfXhz' },
  { store: 'mercadolivre', name: 'Console PlayStation 5 Slim Digital - Pacote Astro Bot e Gran Turismo 7 - Branco — R$ 5.990,03 no Pix ou R$ 6.000,', url: 'https://meli.la/2tm2duo' },
  { store: 'mercadolivre', name: 'Amazon Echo Dot 5ª Geração Smart Speaker com Alexa Preto — R$ 429 no Pix ou R$', url: 'https://meli.la/2frmZPb' },
  { store: 'mercadolivre', name: 'Conjunto Panelas Antiaderente 10 Peças Teflon (Essenza Di Chef) — R$ 178,99 no Pix ou R$ 188,', url: 'https://meli.la/1WQy5Ph' },
  { store: 'mercadolivre', name: 'Protetor Solar Facial Antioleosidade FPS 80 Anthelios La Roche-Posay 40g — R$ 83,', url: 'https://meli.la/2KS2cJV' },
  { store: 'amazon', name: 'Apple iPhone 15 (128 GB) — Preto — R$ 4.195,', url: 'https://www.amazon.com.br/dp/B0CP69NT2N/ref=cm_sw_r_as_gl_apa_gl_i_dl_NFTPBTPPSJX5DXZC0KM5?tag=achadosgab89-20' },
  { store: 'amazon', name: 'Apple iPhone 15 (256 GB) — Preto — R$ 4.535,', url: 'https://www.amazon.com.br/dp/B0CP6CJ8JG/ref=cm_sw_r_as_gl_apa_gl_i_dl_REH7EEGWHSESZQ3ARCW5?tag=achadosgab89-20' },
  { store: 'amazon', name: 'Fritadeira Elétrica sem óleo Air Fryer 3L 1200W Multi GO250 — R$ 177,', url: 'https://www.amazon.com.br/dp/B0FJ8Z6VKB/ref=cm_sw_r_as_gl_apa_gl_i_dl_P8JF3QAYT6SEE22TRK1Z?tag=achadosgab89-20' },
  { store: 'amazon', name: 'Fritadeira Sem Óleo Air Fryer Eos Chef Gourmet 6.2 Litros — R$ 199,', url: 'https://www.amazon.com.br/dp/B0DMPWTG5Z/ref=cm_sw_r_as_gl_apa_gl_i_5NMZ3Q5JQRYYS380YA6H?tag=achadosgab89-20' },
  { store: 'amazon', name: 'Air Fryer Fritadeira Elétrica Digital Touch Lume 5.5L Gaabor — R$ 292,', url: 'https://www.amazon.com.br/dp/B0CK63CDWB/ref=as_li_ss_tl?tag=achadosgab89-20' },
  { store: 'amazon', name: 'Electrolux Fritadeira Elétrica Air fryer 6,5L EAF50 — R$ 313,', url: 'https://www.amazon.com.br/dp/B0BF7GG972/ref=as_li_ss_tl?tag=achadosgab89-20' },
  { store: 'amazon', name: 'PlayStation 5 Slim Digital 825GB – Pacote ASTRO BOT e Gran Turismo 7 — R$ 2.789,07 (preço da busca; conferir na página)', url: 'https://www.amazon.com.br/ps5-Games/s?k=ps5&rh=n%3A20971488011&tag=achadosgab89-20' },
  { store: 'amazon', name: 'Console PlayStation 5 Pro — R$ 5.799,', url: 'https://www.amazon.com.br/stores/PlayStation/page/D23A0F3C-E539-42C9-91BD-C0C4C78897C1?tag=achadosgab89-20' },
  { store: 'amazon', name: 'Echo Dot (Geração mais recente) - Cor Branca — R$ 379,', url: 'https://www.amazon.com.br/dp/B09B8XVSDP/ref=as_li_ss_tl?tag=achadosgab89-20' },
  { store: 'magalu', name: 'Apple iPhone 15 de 128GB - Azul — R$ 4.354,31 ou R$ 3.918,88 no Pix', url: 'https://magazineluiza.onelink.me/589508454/ajn7xel9' },
  { store: 'magalu', name: 'Air Fryer Ultra AF-UT-01 Preta com Timer 3,2L — R$ 199,89 ou R$ 189,90 no Pix', url: 'https://magazineluiza.onelink.me/589508454/34uw6cfq' },
  { store: 'magalu', name: 'Fórmula Infantil Nestogeno 0 a 6 meses - 800g (Nestlé) — R$ 65,99 no Pix', url: 'https://magazineluiza.onelink.me/589508454/1r53fw0e' },
  { store: 'magalu', name: 'Console Sony PlayStation 5, Com Leitor de Discos, SSD 1TB, Controle Sem Fio DualSense + 2 Jogos — R$ 5.881,18 ou R$ 5.86', url: 'https://magazineluiza.onelink.me/589508454/2lpl2lfw' },
  { store: 'magalu', name: 'Smart TV Samsung 43" Full HD LED Tizen LS43F6000 — R$ 1.899,00 ou R$ 1.804,05 no Pix', url: 'https://magazineluiza.onelink.me/589508454/mn6uxnsy' },
  { store: 'magalu', name: 'Sofá Retrátil Reclinável 3 Lugares Suede - Phormatta Evolution SMP, Cinza — R$ 1.299,90 ou R$ 1.234,91 no Pix', url: 'https://magazineluiza.onelink.me/589508454/5txqo573' },
  { store: 'magalu', name: 'Secador de Cabelo Taiff Style Preto 2000W - 2 Velocidades — R$ 210,42 ou R$ 199,90 no Pix', url: 'https://magazineluiza.onelink.me/589508454/s8icbvhh' },
];

// ---------- cache (memória por isolate + KV opcional) ----------
const memCache = new Map(); // key -> { at, products }

async function cacheGet(env, key) {
  const hit = memCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;
  if (env.SEARCH_CACHE) {
    try {
      const raw = await env.SEARCH_CACHE.get(`search:${key}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Date.now() - parsed.at < CACHE_TTL_MS) {
          memCache.set(key, parsed);
          return parsed;
        }
      }
    } catch { /* KV indisponível: segue só com a memória */ }
  }
  return null;
}

async function cachePut(env, key, value) {
  memCache.set(key, value);
  if (env.SEARCH_CACHE) {
    try {
      await env.SEARCH_CACHE.put(`search:${key}`, JSON.stringify(value), { expirationTtl: CACHE_TTL_S });
    } catch { /* KV indisponível: segue só com a memória */ }
  }
}

// ---------- lojas ----------
const RETAILERS = [
  { host: 'amazon.com.br', store: 'Amazon' },
  { host: 'magazineluiza.com.br', store: 'Magazine Luiza' },
  { host: 'mercadolivre.com.br', store: 'Mercado Livre' },
  { host: 'shopee.com.br', store: 'Shopee' },
  { host: 'casasbahia.com.br', store: 'Casas Bahia' },
  { host: 'kabum.com.br', store: 'KaBuM!' },
  { host: 'americanas.com.br', store: 'Americanas' },
  { host: 'fastshop.com.br', store: 'Fast Shop' },
  { host: 'carrefour.com.br', store: 'Carrefour' },
  { host: 'drogasil.com.br', store: 'Drogasil' },
  { host: 'drogaraia.com.br', store: 'Droga Raia' },
  { host: 'paguemenos.com.br', store: 'Pague Menos' },
  { host: 'panvel.com', store: 'Panvel' },
];
function storeFromUrl(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return RETAILERS.find((r) => host === r.host || host.endsWith('.' + r.host))?.store || null;
  } catch { return null; }
}
// O shopping devolve o nome da loja em `source` ("Amazon.com.br"): usa
// ele quando o link não permite identificar a loja pela URL.
function storeFromSource(source) {
  if (!source) return null;
  const s = source.toLowerCase();
  for (const r of RETAILERS) if (s.includes(r.host) || s.includes(r.store.toLowerCase())) return r.store;
  return null;
}
// Foto: shopping (3) > orgânico (2) > API de imagens (1). A foto do
// resultado de compras é a foto real da loja e sempre ganha.
function setGroupImage(g, image, rank) {
  if (image && rank > (g.imageRank || 0)) { g.image = image; g.imageRank = rank; }
}
// ---------- filtros de qualidade da busca ----------
// Página de busca/categoria (não é página de produto): /busca/, /search,
// /pesquisa/, /categoria/, /category/, /departamento/, /s?k= (Amazon),
// ?k=, lista.mercadolivre.com.br. Listagem é SEMPRE descartada — sem
// exceção de "única oferta da loja": se a loja só tiver listagem, ela
// fica de fora daquele produto.
function isListingPage(url) {
  try {
    const u = new URL(url);
    if (u.hostname.startsWith('lista.')) return true;
    const path = u.pathname.toLowerCase();
    if (/(^|\/)(busca|search|pesquisa|categoria|category|departamento|ofertas)(\/|$)/.test(path)) return true;
    if (u.searchParams.has('k')) return true; // Amazon /s?k=, /s?k=...
    return false;
  } catch { return false; }
}

// Título genérico: só o nome da loja, "Loja Oficial", "em Promoção" sozinho
// etc. — não diz qual é o produto, então o resultado é descartado.
const GENERIC_WORDS = new Set(['loja', 'oficial', 'promocao', 'promoção', 'oferta', 'ofertas', 'em', 'desconto', 'descontos', 'comprar', 'online', 'brasil', 'melhor', 'preco', 'preço', 'menor', 'site', 'lojas', 'vendedor', 'seller']);
// Cores não distinguem o produto na comparação (iPhone 15 Preto na
// Amazon e Azul na Magalu são o mesmo modelo): saem da assinatura de
// agrupamento, para não separar o mesmo produto por cor.
const COLOR_WORDS = new Set(['preto', 'preta', 'branco', 'branca', 'azul', 'rosa', 'vermelho', 'vermelha', 'verde', 'amarelo', 'amarela', 'cinza', 'dourado', 'dourada', 'prateado', 'prateada', 'roxo', 'roxa', 'laranja', 'marrom', 'bege', 'lilas', 'lilás', 'nude', 'transparente', 'incolor', 'grafite', 'prata', 'ouro', 'chumbo', 'coral', 'vinho', 'bordo', 'turquesa', 'salmão', 'salmao', 'creme', 'offwhite', 'multicolor', 'colorido', 'colorida']);
function isGenericTitle(name, store, query = '') {
  const tokens = normalize(name).split(' ').filter(Boolean);
  if (!tokens.length) return true;
  const storeTokens = new Set(normalize(store).split(' ').filter(Boolean));
  const meaningful = tokens.filter((t) => !GENERIC_WORDS.has(t) && !storeTokens.has(t));
  if (!meaningful.length) return true;
  // Título que só repete o termo buscado ("Esmalte: Promoção" para a
  // busca "esmalte") não diz qual é o produto: é genérico.
  const qTokens = new Set(normalize(query).split(' ').filter(Boolean));
  if (qTokens.size && meaningful.every((t) => qTokens.has(t))) return true;
  // Título de vendedor ("Lojas Baratrix, Loja Online"): só resta um
  // token significativo e o título menciona loja — não diz o produto.
  if (meaningful.length === 1 && /loja/i.test(name)) return true;
  return false;
}


// A imagem da API de imagens bate com o produto quando o título/link dela
// compartilha os tokens do produto (com os tokens de especificação, ex.:
// 128gb, 4l, ou pelo menos metade das palavras do nome do produto).
function imageMatchesProduct(img, productName) {
  const pTokens = new Set(normalize(productName).split(' ').filter((t) => t.length > 1));
  if (!pTokens.size) return false;
  const spec = specTokens(productName);
  const hay = new Set(normalize(`${img.title || ''} ${img.link || ''}`).split(' ').filter(Boolean));
  let inter = 0;
  for (const t of pTokens) if (hay.has(t)) inter++;
  const specHit = [...spec].some((t) => hay.has(t));
  const sim = inter / pTokens.size;
  return (spec.size > 0 && specHit && sim >= 0.3) || sim >= 0.5;
}

// ---------- reescrita de afiliado (TODO botão de compra passa por aqui) ----------
function affiliateUrl(url, store) {
  try {
    const u = new URL(url);
    if (store === 'Amazon') {
      u.searchParams.set('tag', AFFILIATES.amazonTag);
      return u.toString();
    }
    if (store === 'Shopee') {
      u.searchParams.set('utm_source', `an_${AFFILIATES.shopeeCode}`);
      u.searchParams.set('utm_medium', 'affiliates');
      return u.toString();
    }
    if (store === 'Magazine Luiza') {
      // Oferta da Magalu sai pela loja do Gabriel no Magazine Você.
      return `https://www.magazinevoce.com.br/${AFFILIATES.magaluStore}${u.pathname}${u.search}`;
    }
    return u.toString(); // Mercado Livre: URL do produto; perfil no campo profileUrl
  } catch { return url; }
}
function productAffiliateLink(productName, store) {
  // Casa pelo produto inteiro (mesma regra de sameProduct), não por prefixo:
  // o prefixo de 18 caracteres casava "Fritadeira Elétrica..." com qualquer
  // air fryer da loja e o botão ia para o produto errado. O nome cadastrado
  // traz preço/comissão no fim (" — R$ ... — comissão ..."), tirado antes
  // de comparar para os dígitos do preço não virarem "especificação".
  const cleanLinkName = (name) => name.split(' — R$')[0].split(' - R$')[0].trim();
  const hit = affiliateLinks.find(
    (l) => l.store === storeKey(store) && sameProduct(cleanLinkName(l.name), productName),
  );
  return hit?.url || null;
}
function storeKey(store) {
  return { 'Amazon': 'amazon', 'Shopee': 'shopee', 'Magazine Luiza': 'magalu', 'Mercado Livre': 'mercadolivre' }[store] || store.toLowerCase();
}

// ---------- normalização / agrupamento (mesma regra do comparador) ----------
function normalize(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/(\d+)\s*(gb|tb|mb|kg|ml|l|pol|hz|w|v)\b/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
function specTokens(name) {
  return new Set(normalize(name).split(' ').filter((t) => /\d/.test(t)));
}
function sameProduct(a, b) {
  if (normalize(a) === normalize(b)) return true;
  const sa = specTokens(a), sb = specTokens(b);
  if (sa.size !== sb.size || ![...sa].every((t) => sb.has(t))) return false;
  const ta = new Set(normalize(a).split(' ').filter(Boolean));
  const tb = new Set(normalize(b).split(' ').filter(Boolean));
  let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
  const union = new Set([...ta, ...tb]).size;
  return union > 0 && inter / union >= 0.5;
}

// Agrupamento da busca: junta o MESMO produto entre lojas. Além da regra
// do comparador (mesmos tokens de especificação + similaridade ≥ 0,5),
// ignora cor e exige marca/modelo compatível: se os dois lados têm
// tokens distintivos (fora do termo buscado) e não compartilham nenhum,
// são produtos diferentes ("Esmalte Impala" ≠ "Esmalte Risqué") e não
// se juntam. Se um lado não tem token distintivo, a similaridade decide.
function groupTokens(name) {
  return new Set(normalize(name).split(' ').filter((t) => t && !COLOR_WORDS.has(t)));
}
function sameSearchProduct(a, b, query = '') {
  if (normalize(a) === normalize(b)) return true;
  const sa = specTokens(a), sb = specTokens(b);
  // Especificação compatível quando um conjunto está contido no outro:
  // "Philco 11L" e "Philco 11L 127V" são o mesmo produto (a tensão é
  // variante de voltagem, não outro modelo). Mas "128GB" e "256GB" não
  // se contêm — continuam separados.
  if (sa.size && sb.size) {
    const [small, big] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
    if (![...small].every((t) => big.has(t))) return false;
  }
  const ta = groupTokens(a), tb = groupTokens(b);
  let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
  const union = new Set([...ta, ...tb]).size;
  if (!union || inter / union < 0.5) return false;
  const qTokens = new Set(normalize(query).split(' ').filter(Boolean));
  const distinct = (tokens) => [...tokens].filter((t) => !qTokens.has(t) && !GENERIC_WORDS.has(t));
  const da = distinct(ta), db = distinct(tb);
  if (da.length && db.length && !da.some((t) => db.includes(t))) return false;
  return true;
}

// ---------- extração de preço (regex, sem LLM) ----------
const PRICE_RE = /R\$\s?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d+(?:\.\d{3})+)/g;
// Menor preço citado no texto, com a posição onde ele aparece e todos os
// preços citados (a posição é usada para detectar preço de parcela).
function findPrice(text) {
  const m = [...(text || '').matchAll(PRICE_RE)];
  if (!m.length) return null;
  const values = m.map((x) => parseFloat(x[1].replace(/\./g, '').replace(',', '.'))).filter((v) => v > 0);
  if (!values.length) return null;
  let best = null;
  for (const x of m) {
    const v = parseFloat(x[1].replace(/\./g, '').replace(',', '.'));
    if (v > 0 && (!best || v < best.value)) best = { value: v, index: x.index, length: x[0].length };
  }
  return { ...best, values };
}

// Preço de parcela: o valor citado é a parcela, não o preço cheio —
// "12x de R$ 388,80", "parcela de R$ 388,80", "R$ 388,80 por mês".
// O marcador ANTES do preço (até 60 caracteres) denuncia a parcela;
// "por mês"/"mensal" perto do preço (antes ou depois) também. Já
// "R$ 3.799,00 em até 10x" é preço cheio pago em parcelas: o marcador vem
// DEPOIS do preço, com "em" — esse é mantido, exceto quando o texto traz
// outro preço bem maior (o total à vista), caso em que o valor pequeno é
// a parcela ("R$ 388,80 em 12x ou R$ 4.665,60 à vista"). Nunca multiplica
// nem inventa preço: a oferta de parcela é só descartada.
function isInstallmentPrice(text, found) {
  const { value, index, length, values } = found;
  const before = text.slice(Math.max(0, index - 60), index);
  const after = text.slice(index + length, index + length + 80);
  if (/por\s+m[eê]s|mensal|\/m[eê]s/i.test(before) || /por\s+m[eê]s|mensal|\/m[eê]s/i.test(after)) return true;
  if (/(?:\b\d{1,2}\s*x\b|parcela(?:s)?)\s*(?:de\s+)?\s*$/.test(before)) return true;
  if (/a\s+partir\s+de\s*$/.test(before)) return true;
  if (/^\s*em\s+(?:at[eé]\s+)?\d{1,2}\s*x\b/i.test(after) && values.some((v) => v > value * 1.5)) return true;
  return false;
}
function cleanName(title) {
  return title.replace(/\s*[-|–]\s*(Amazon|Magazine Luiza|Mercado Livre|Shopee|Casas Bahia|KaBuM!).*$/i, '')
    .replace(/R\$\s?[\d.,]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

// ---------- busca ao vivo (Serper) ----------
// Serper: POST https://google.serper.dev/search, header X-API-KEY,
// body { q, gl: "br", hl: "pt-br", num: 10 }.
// Resposta: { organic: [{ title, link, snippet, ... }], ... }.
// Serper não tem include_domains como a Tavily: as rodadas usam o termo
// + nome da loja, e o filtro por loja é feito depois, pela URL.
// ---------- compras (Serper Shopping API — fonte primária) ----------
// POST https://google.serper.dev/shopping, mesma chave, body
// { q, gl: "br", hl: "pt-br", num: 10 }. Resposta:
// { shopping: [{ title, link, price, source, imageUrl, ... }] }.
// O preço vem estruturado (número, ou texto "R$ ..." — os dois são
// aceitos); imageUrl é a foto real do produto na loja. Sem chave, o
// endpoint devolve 403 (testado em 2026-12-07), igual ao /search —
// existe, só exige autenticação.
function parseShoppingPrice(raw) {
  if (typeof raw === 'number' && raw > 0) return raw;
  if (typeof raw === 'string') {
    const found = findPrice(raw);
    return found ? found.value : null;
  }
  return null;
}
async function serperShopping(query, key) {
  const res = await fetch('https://google.serper.dev/shopping', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
    body: JSON.stringify({ q: query, gl: 'br', hl: 'pt-br', num: 10 }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Serper Shopping HTTP ${res.status}`);
  const data = await res.json();
  return (data.shopping || []).map((r) => ({
    title: r.title || '',
    url: r.link || r.url || '',
    content: r.snippet || r.description || '',
    image: r.imageUrl || r.thumbnail || r.image || null,
    price: parseShoppingPrice(r.price ?? r.extractedPrice ?? r.priceValue),
    source: r.source || '',
  }));
}

async function serperSearch(query, key) {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
    body: JSON.stringify({ q: query, gl: 'br', hl: 'pt-br', num: 10 }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
  const data = await res.json();
  return (data.organic || []).map((r) => ({
    title: r.title || '',
    url: r.link || '',
    content: r.snippet || '',
    image: r.imageUrl || r.thumbnail || r.image || null,
  }));
}

// ---------- imagens (Serper Images API) ----------
// A busca orgânica da Serper não devolve imagem (image sempre null), por
// isso as fotos vêm daqui: POST https://google.serper.dev/images, mesma
// chave, 1 consulta extra por busca. Resposta: { images: [{ title,
// imageUrl, link, ... }] }. O casamento com o produto é feito depois,
// em imageMatchesProduct.
async function serperImages(query, key) {
  const res = await fetch('https://google.serper.dev/images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
    body: JSON.stringify({ q: query, gl: 'br', hl: 'pt-br', num: 10 }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Serper Images HTTP ${res.status}`);
  const data = await res.json();
  return (data.images || []).map((r) => ({
    title: r.title || '',
    imageUrl: r.imageUrl || '',
    link: r.link || '',
  })).filter((r) => r.imageUrl);
}

// ---------- busca sem chave (fallback DuckDuckGo HTML) ----------
// GET https://html.duckduckgo.com/html/?q=<termo> — sem chave, sem conta.
// Devolve HTML com os resultados em <a class="result__a" href="..."> e
// <a class="result__snippet">. Os links passam por um redirecionador
// (//duckduckgo.com/l/?uddg=<url codificada>), resolvido aqui.
const DDG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
function decodeEntities(s) {
  return (s || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}
function stripTags(s) {
  return decodeEntities((s || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}
function unwrapDdgUrl(href) {
  try {
    if (href.startsWith('//')) href = 'https:' + href;
    const u = new URL(href);
    if (u.hostname === 'duckduckgo.com' && u.pathname === '/l/') {
      const target = u.searchParams.get('uddg');
      if (target) return decodeURIComponent(target);
    }
    return href;
  } catch { return href; }
}
async function duckduckgoSearch(query) {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': DDG_UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'pt-BR,pt;q=0.9' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();
  const rows = [];
  // Cada resultado: <a rel="nofollow" class="result__a" href="URL">TÍTULO</a>
  // seguido de <a class="result__snippet" ...>SNIPPET</a>.
  const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>(?:[\s\S]*?)<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) && rows.length < 10) {
    const url = unwrapDdgUrl(decodeEntities(m[1]));
    const title = stripTags(m[2]);
    const content = stripTags(m[3]);
    if (url.startsWith('http') && title) rows.push({ title, url, content });
  }
  return rows;
}

async function liveSearch(query, key) {
  // Provedor: Serper quando há chave; DuckDuckGo HTML quando não há.
  const searchRound = key
    ? (q) => serperSearch(q, key)
    : (q) => duckduckgoSearch(q);
  // Busca intensa com ênfase nas lojas afiliadas: 1 shopping + 8 rodadas
  // site: orgânicas + 1 de imagens (só se faltar foto) = até 10 créditos
  // por busca nova (com cache de 6h, ~250 buscas novas/mês no plano
  // gratuito). Lojas sem afiliado continuam aparecendo — só não empurram
  // as afiliadas para fora.
  const AFFILIATE_SITES = ['amazon.com.br', 'magazineluiza.com.br', 'mercadolivre.com.br', 'shopee.com.br'];
  // Fonte primária: 1 chamada de shopping (título, preço, loja, link e
  // foto estruturados). Complemento: 8 rodadas site: orgânicas das lojas
  // afiliadas. Sem chave, só as rodadas do fallback DuckDuckGo.
  const rounds = key ? [
    ...AFFILIATE_SITES.map((s) => `${query} site:${s} preço`),
    ...AFFILIATE_SITES.map((s) => `${query} menor preço site:${s}`),
  ] : [
    `${query} preço comprar`,
    `${query} oferta Amazon Magazine Luiza Mercado Livre Shopee preço`,
    `${query} R$ comprar site:amazon.com.br OR site:magazineluiza.com.br OR site:mercadolivre.com.br OR site:shopee.com.br`,
  ];
  const seen = new Map(); const rows = [];
  // Mesma URL em rodadas diferentes pode vir com trechos diferentes: a
  // rodada genérica mostra "12x de R$ 388,80" e a rodada site: mostra o
  // preço cheio. Na duplicata, fica o trecho sem preço de parcela (ou com
  // preço, se o anterior não tinha) — o outro é descartado.
  function addRow(r) {
    if (!r.url) return;
    const prev = seen.get(r.url);
    if (prev) {
      // Linha com preço estruturado (shopping) sempre ganha da linha
      // que só tem preço no texto — e vice-versa, a estruturada fica.
      if (r.price != null && prev.price == null) {
        seen.set(r.url, r);
        rows[rows.indexOf(prev)] = r;
        return;
      }
      if (prev.price != null && r.price == null) return;
      const prevText = `${prev.title} ${prev.content || ''}`;
      const newText = `${r.title} ${r.content || ''}`;
      const prevFound = findPrice(prevText);
      const newFound = findPrice(newText);
      const prevBad = prevFound ? isInstallmentPrice(prevText, prevFound) : true;
      const newBad = newFound ? isInstallmentPrice(newText, newFound) : true;
      if (prevBad && !newBad) {
        seen.set(r.url, r);
        rows[rows.indexOf(prev)] = r;
      }
      return;
    }
    seen.set(r.url, r);
    rows.push(r);
  }
  // Shopping primeiro (fonte primária): preço e foto estruturados. Se
  // falhar ou voltar vazio, o orgânico abaixo assume sozinho.
  if (key) {
    const shop = await serperShopping(query, key).catch(() => []);
    for (const r of shop) addRow(r);
  }
  for (const q of rounds) {
    const results = await searchRound(q).catch(() => []);
    for (const r of results) addRow(r);
    if (rows.length >= 80) break; // já tem material suficiente
  }
  // Se a Serper falhou e não trouxe nada, tenta o fallback sem chave.
  let usedFallback = false;
  if (key && rows.length === 0) {
    usedFallback = true;
    for (const q of [`${query} preço comprar`, `${query} oferta Amazon Magazine Luiza Mercado Livre Shopee preço`]) {
      const results = await duckduckgoSearch(q).catch(() => []);
      for (const r of results) addRow(r);
      if (rows.length >= 80) break;
    }
  }
  // Extrai ofertas: só entra o que tem preço explícito no título/conteúdo.
  // Páginas de busca/categoria são SEMPRE descartadas, preço de parcela
  // também, e títulos genéricos são filtrados aqui.
  const groups = [];
  const genericRows = []; // títulos genéricos: só entram se completarem um produto identificado
  for (const r of rows) {
    const store = storeFromUrl(r.url) || storeFromSource(r.source);
    if (!store) continue;
    if (isListingPage(r.url)) continue; // listagem nunca vira oferta
    const text = `${r.title} ${r.content || ''}`;
    // Preço estruturado do shopping tem prioridade; sem ele, extrai do texto.
    let price = r.price || null;
    if (price == null) {
      const found = findPrice(text);
      if (!found) continue;
      if (isInstallmentPrice(text, found)) continue; // preço de parcela
      price = found.value;
    } else {
      // Mesmo com preço estruturado, descarta se o texto denuncia parcela.
      const found = findPrice(text);
      if (found && found.value === price && isInstallmentPrice(text, found)) continue;
    }
    const name = cleanName(r.title);
    if (!name || name.length < 4) continue;
    if (isGenericTitle(name, store, query)) { genericRows.push({ name, store, price, url: r.url, image: r.image || null }); continue; }
    let g = groups.find((x) => sameSearchProduct(x.name, name, query));
    if (!g) { g = { name, offers: [], image: null, imageRank: 0 }; groups.push(g); }
    setGroupImage(g, r.image, r.price ? 3 : 2);
    const buyUrl = productAffiliateLink(name, store) || affiliateUrl(r.url, store);
    g.offers.push({ store, price, url: buyUrl, sourceUrl: r.url,
      affiliate: ['Amazon', 'Magazine Luiza', 'Mercado Livre', 'Shopee'].includes(store),
      mlProfile: store === 'Mercado Livre' ? `https://www.mercadolivre.com.br/social/${AFFILIATES.mlProfile}` : null });
  }
  // Títulos genéricos ("Esmalte: Promoção"): não viram produto sozinhos.
  // Completam o produto identificado cujo preço mediano está mais perto
  // (até 2x de diferença) — a oferta entra no grupo certo em vez de
  // criar um produto fantasma de 1 loja. Sem produto identificado, o
  // genérico é descartado (melhor sem resultado do que com um falso).
  for (const gr of genericRows) {
    let best = null, bestRatio = Infinity;
    for (const g of groups) {
      if (!g.offers.length) continue;
      const sorted = g.offers.map((o) => o.price).sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      const ratio = Math.max(gr.price, median) / Math.min(gr.price, median);
      if (ratio < bestRatio) { bestRatio = ratio; best = g; }
    }
    if (best && bestRatio <= 2) {
      const buyUrl = productAffiliateLink(best.name, gr.store) || affiliateUrl(gr.url, gr.store);
      best.offers.push({ store: gr.store, price: gr.price, url: buyUrl, sourceUrl: gr.url,
        affiliate: ['Amazon', 'Magazine Luiza', 'Mercado Livre', 'Shopee'].includes(gr.store),
        mlProfile: gr.store === 'Mercado Livre' ? `https://www.mercadolivre.com.br/social/${AFFILIATES.mlProfile}` : null });
      setGroupImage(best, gr.image, 2);
    }
  }
  for (const g of groups) {
    // Uma oferta por loja: a de menor preço válido.
    const byStore = new Map();
    for (const o of g.offers) {
      const cur = byStore.get(o.store);
      if (!cur || o.price < cur.price) byStore.set(o.store, o);
    }
    g.offers = [...byStore.values()];
    // Preço absurdo (parcela ou erro de extração): dentro do grupo,
    // descarta a oferta abaixo de 15% da mediana dos preços do grupo.
    // Oferta de loja AFILIADA nunca é descartada aqui: ela já passou
    // pelos filtros de parcela e de listagem, e não pode sumir em favor
    // de uma loja sem afiliado.
    if (g.offers.length >= 2) {
      const sorted = g.offers.map((o) => o.price).sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      g.offers = g.offers.filter((o) => o.affiliate || o.price >= 0.15 * median);
    }
  }
  // Imagens: 1 consulta extra na API de imagens da Serper SÓ para os
  // produtos que ficaram sem foto (shopping/orgânico já trazem a foto
  // real da loja). Casa-se a primeira imagem cujo título/link bata com
  // o produto; sem correspondência, image fica null.
  if (key && groups.some((g) => g.offers.length > 0 && !g.image)) {
    const images = await serperImages(query, key).catch(() => []);
    for (const g of groups) {
      if (!g.image) {
        const hit = images.find((img) => imageMatchesProduct(img, g.name));
        if (hit) setGroupImage(g, hit.imageUrl, 1);
      }
    }
  }
  // Melhor opção do momento: produtos ordenados por economia real (maior
  // saving primeiro) e, em cada produto, a menor oferta válida marcada
  // com bestDeal: true (o frontend pode destacar o botão dela).
  const products = groups
    .filter((g) => g.offers.length > 0)
    .map((g) => {
      const offers = g.offers.sort((a, b) => a.price - b.price);
      const lowest = offers[0].price, highest = offers[offers.length - 1].price;
      offers.forEach((o, i) => { o.bestDeal = i === 0; });
      return { name: g.name, image: g.image || null, offers, lowestPrice: lowest, highestPrice: highest,
        saving: Math.round((highest - lowest) * 100) / 100, offerCount: offers.length };
    })
    .sort((a, b) => b.saving - a.saving || b.offerCount - a.offerCount || a.lowestPrice - b.lowestPrice)
    .slice(0, 10);
  // provider: "serper" quando a chave foi usada; "duckduckgo" quando o
  // fallback sem chave respondeu (sem chave, ou após falha da Serper).
  const provider = (!key || usedFallback) ? 'duckduckgo' : 'serper';
  return { products, provider };
}

// ---------- respostas ----------
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
  });
}

// ---------- Worker ----------
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return json({ ok: true, runtime: 'cloudflare-worker', serperConfigured: Boolean(env.SERPER_API_KEY), fallback: 'duckduckgo-html', affiliateLinks: affiliateLinks.length });
    }

    if (url.pathname === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return json({ error: 'Informe q=' }, 400);
      const key = q.toLowerCase();
      const hit = await cacheGet(env, key);
      if (hit) return json({ query: q, cached: true, provider: hit.provider || 'serper', products: hit.products });
      try {
        const { products, provider } = await liveSearch(q, env.SERPER_API_KEY);
        // Grava o cache sem bloquear a resposta.
        ctx.waitUntil(cachePut(env, key, { at: Date.now(), provider, products }));
        return json({ query: q, cached: false, provider, products });
      } catch (e) {
        return json({ error: `Falha na busca ao vivo: ${e.message}`, products: [] }, 502);
      }
    }

    if (url.pathname === '/api/affiliate-links') {
      return json(affiliateLinks);
    }

    // Frontend estático (public/) via Static Assets.
    if (env.ASSETS) {
      const asset = await env.ASSETS.fetch(request);
      // O binding de assets responde 404 para o que não existe; devolve
      // o index para rotas sem arquivo (o site é de página única).
      if (asset.status === 404 && !url.pathname.startsWith('/api/')) {
        return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
      }
      return asset;
    }

    return new Response('Não encontrado', { status: 404 });
  },
};
