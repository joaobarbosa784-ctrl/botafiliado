import { extractUrlsFromText } from '../filters/index.ts';
import {
  assertSafeExternalUrl,
  extractMercadoLivreItemId,
  extractOpenGraphImageUrlsFromHtml,
  extractProductSlugFromUrl,
  fetchMercadoLivreWithCookie,
  identifyMercadoLivreProduct,
  isPlaceholderOrLogoImageUrl,
  resolveMercadoLivreUrl,
  stripForeignTrackingParams,
  type FetchLike,
} from './index.ts';

export type PulledProductSource =
  | 'ml_api'
  | 'ml_html'
  | 'bulk_links'
  | 'chrome_extension';

export interface PulledMercadoLivreProduct {
  id: string;
  itemId: string | null;
  title: string;
  price: number | null;
  originalPrice: number | null;
  discountPercent: number | null;
  currencyId: string;
  imageUrl: string | null;
  permalink: string;
  freeShipping: boolean;
  source: PulledProductSource;
}

export interface CatalogPullResult {
  products: PulledMercadoLivreProduct[];
  source: Exclude<PulledProductSource, 'chrome_extension'>;
  blockedByAntiBot?: boolean;
  warning?: string;
}

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WHATSAPP_PREVIEW_UA = 'WhatsApp/2.24.6.78 A';

export function isMercadoLivreAntiBotChallenge(html: string): boolean {
  if (!html) return false;
  return (
    html.includes('suspicious-traffic-frontend') ||
    html.includes('/gz/account-verification') ||
    html.includes('bm-verify') ||
    html.includes('cf-chl-bypass')
  );
}

export function upgradeMercadoLivreThumbnailUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let cleaned = rawUrl
    .replace(/&amp;/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .trim();
  if (!cleaned || isPlaceholderOrLogoImageUrl(cleaned)) return null;
  if (cleaned.startsWith('//')) {
    cleaned = `https:${cleaned}`;
  } else if (cleaned.startsWith('http://')) {
    cleaned = `https://${cleaned.slice(7)}`;
  }
  try {
    const parsed = assertSafeExternalUrl(cleaned, false);
    if (parsed.protocol !== 'https:') return null;
    return parsed
      .toString()
      .replace(/-[ITV]\.(jpg|jpeg|webp)$/i, '-O.$1');
  } catch {
    return null;
  }
}

function normalizeCleanMlPermalink(rawUrl: string): string | null {
  try {
    const cleaned = stripForeignTrackingParams(rawUrl);
    return cleaned.toString();
  } catch {
    return null;
  }
}

function buildProductDedupKey(itemId: string | null, permalink: string): string {
  if (itemId) {
    return itemId.toUpperCase();
  }
  try {
    const u = new URL(permalink);
    return `${u.origin}${u.pathname}`.toLowerCase();
  } catch {
    return permalink.toLowerCase();
  }
}

function computeDiscountPercent(
  price: number | null,
  originalPrice: number | null,
): number | null {
  if (
    typeof price === 'number' &&
    typeof originalPrice === 'number' &&
    price > 0 &&
    originalPrice > price
  ) {
    const pct = Math.round(((originalPrice - price) / originalPrice) * 100);
    return pct > 0 && pct < 100 ? pct : null;
  }
  return null;
}

export function parseMercadoLivreSearchApiResponse(
  payload: unknown,
  options: { discountOnly?: boolean; limit?: number } = {},
): PulledMercadoLivreProduct[] {
  if (!payload || typeof payload !== 'object') return [];
  const rawResults = (payload as { results?: unknown }).results;
  if (!Array.isArray(rawResults)) return [];

  const limit = Math.max(1, Math.min(40, options.limit ?? 20));
  const seen = new Set<string>();
  const products: PulledMercadoLivreProduct[] = [];

  for (const row of rawResults) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const rawPermalink =
      typeof item.permalink === 'string' ? item.permalink.trim() : '';
    const permalink = rawPermalink ? normalizeCleanMlPermalink(rawPermalink) : null;
    if (!permalink) continue;

    const rawId = typeof item.id === 'string' ? item.id.trim().toUpperCase() : null;
    const itemId = rawId ?? extractMercadoLivreItemId(permalink);
    const dedupKey = buildProductDedupKey(itemId, permalink);
    if (seen.has(dedupKey)) continue;

    const price =
      typeof item.price === 'number' && Number.isFinite(item.price)
        ? item.price
        : null;
    const originalPrice =
      typeof item.original_price === 'number' && Number.isFinite(item.original_price)
        ? item.original_price
        : null;
    const discountPercent = computeDiscountPercent(price, originalPrice);

    if (options.discountOnly && !discountPercent) {
      continue;
    }

    const title =
      typeof item.title === 'string' && item.title.trim()
        ? item.title.trim()
        : extractProductSlugFromUrl(permalink) ?? 'Produto Mercado Livre';

    const rawThumb =
      typeof item.thumbnail === 'string'
        ? item.thumbnail
        : typeof item.secure_thumbnail === 'string'
          ? item.secure_thumbnail
          : null;

    const shippingObj =
      item.shipping && typeof item.shipping === 'object'
        ? (item.shipping as { free_shipping?: unknown })
        : null;

    seen.add(dedupKey);
    products.push({
      id: dedupKey,
      itemId,
      title,
      price,
      originalPrice,
      discountPercent,
      currencyId:
        typeof item.currency_id === 'string' && item.currency_id.trim()
          ? item.currency_id.trim()
          : 'BRL',
      imageUrl: upgradeMercadoLivreThumbnailUrl(rawThumb),
      permalink,
      freeShipping: Boolean(shippingObj?.free_shipping),
      source: 'ml_api',
    });

    if (products.length >= limit) break;
  }

  return products;
}

function collectJsonLdProducts(
  node: unknown,
  out: PulledMercadoLivreProduct[],
  seen: Set<string>,
  limit: number,
): void {
  if (!node || out.length >= limit) return;
  if (Array.isArray(node)) {
    for (const child of node) {
      collectJsonLdProducts(child, out, seen, limit);
      if (out.length >= limit) break;
    }
    return;
  }
  if (typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;

  if (Array.isArray(obj['@graph'])) {
    collectJsonLdProducts(obj['@graph'], out, seen, limit);
  }
  if (Array.isArray(obj.itemListElement)) {
    collectJsonLdProducts(obj.itemListElement, out, seen, limit);
  }
  if (obj.item && typeof obj.item === 'object') {
    collectJsonLdProducts(obj.item, out, seen, limit);
  }

  const offers =
    obj.offers && typeof obj.offers === 'object'
      ? (obj.offers as Record<string, unknown>)
      : null;

  const rawUrl =
    typeof obj.url === 'string'
      ? obj.url
      : typeof offers?.url === 'string'
        ? offers.url
        : null;

  const title =
    typeof obj.name === 'string'
      ? obj.name.trim()
      : typeof obj.title === 'string'
        ? obj.title.trim()
        : null;

  if (rawUrl && title) {
    const cleanUrl = normalizeCleanMlPermalink(rawUrl);
    if (cleanUrl) {
      const itemId = extractMercadoLivreItemId(cleanUrl);
      const dedupKey = buildProductDedupKey(itemId, cleanUrl);
      if (!seen.has(dedupKey)) {
        const rawPrice = offers?.price ?? obj.price;
        const parsedPrice =
          typeof rawPrice === 'number'
            ? rawPrice
            : typeof rawPrice === 'string'
              ? Number.parseFloat(rawPrice.replace(',', '.'))
              : NaN;
        const price = Number.isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : null;

        let rawImg: string | null = null;
        if (typeof obj.image === 'string') {
          rawImg = obj.image;
        } else if (Array.isArray(obj.image) && typeof obj.image[0] === 'string') {
          rawImg = obj.image[0];
        }

        seen.add(dedupKey);
        out.push({
          id: dedupKey,
          itemId,
          title,
          price,
          originalPrice: null,
          discountPercent: null,
          currencyId:
            typeof offers?.priceCurrency === 'string' ? offers.priceCurrency : 'BRL',
          imageUrl: upgradeMercadoLivreThumbnailUrl(rawImg),
          permalink: cleanUrl,
          freeShipping: false,
          source: 'ml_html',
        });
      }
    }
  }
}

export function parseMercadoLivreHtmlProducts(
  html: string,
  limit = 30,
): PulledMercadoLivreProduct[] {
  const safeLimit = Math.max(1, Math.min(40, limit));
  const out: PulledMercadoLivreProduct[] = [];
  const seen = new Set<string>();

  // 1. JSON-LD extraction
  const ldRegex =
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch: RegExpExecArray | null;
  while ((ldMatch = ldRegex.exec(html)) !== null && out.length < safeLimit) {
    const ldRaw = ldMatch[1];
    if (!ldRaw) continue;
    try {
      const parsed = JSON.parse(ldRaw.trim());
      collectJsonLdProducts(parsed, out, seen, safeLimit);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // 2. __PRELOADED_STATE__ / SSR JSON cards
  const stateMatches = [
    ...html.matchAll(
      /__PRELOADED_STATE__\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/gi,
    ),
    ...html.matchAll(
      /<script[^>]+id=["']__PRELOADED_STATE__["'][^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ];
  for (const m of stateMatches) {
    if (out.length >= safeLimit) break;
    const rawState = m[1];
    if (!rawState) continue;
    try {
      const stateObj = JSON.parse(rawState.trim()) as Record<string, unknown>;
      const stack: unknown[] = [stateObj];
      let steps = 0;
      while (stack.length > 0 && out.length < safeLimit && steps < 4000) {
        steps += 1;
        const curr = stack.pop();
        if (!curr || typeof curr !== 'object') continue;
        if (Array.isArray(curr)) {
          for (const el of curr) stack.push(el);
          continue;
        }
        const rec = curr as Record<string, unknown>;
        const rawUrl =
          typeof rec.permalink === 'string'
            ? rec.permalink
            : typeof rec.url === 'string' &&
                /mercadoli(?:vre|bre)\.com/i.test(rec.url) &&
                extractMercadoLivreItemId(rec.url)
              ? rec.url
              : null;
        const rawTitle =
          typeof rec.title === 'string'
            ? rec.title.trim()
            : typeof (rec.title as { text?: unknown } | undefined)?.text === 'string'
              ? ((rec.title as { text: string }).text ?? '').trim()
              : null;

        if (rawUrl && rawTitle && rawTitle.length >= 4) {
          const cleanUrl = normalizeCleanMlPermalink(rawUrl);
          if (cleanUrl) {
            const itemId =
              typeof rec.id === 'string' && /^MLBU?\d+$/i.test(rec.id)
                ? rec.id.toUpperCase()
                : extractMercadoLivreItemId(cleanUrl);
            const dedupKey = buildProductDedupKey(itemId, cleanUrl);
            if (!seen.has(dedupKey)) {
              const priceObj =
                rec.price && typeof rec.price === 'object'
                  ? (rec.price as Record<string, unknown>)
                  : null;
              const currentPriceObj =
                priceObj?.current_price && typeof priceObj.current_price === 'object'
                  ? (priceObj.current_price as Record<string, unknown>)
                  : null;
              const prevPriceObj =
                priceObj?.previous_price && typeof priceObj.previous_price === 'object'
                  ? (priceObj.previous_price as Record<string, unknown>)
                  : null;

              const rawPrice =
                typeof rec.price === 'number'
                  ? rec.price
                  : typeof currentPriceObj?.value === 'number'
                    ? currentPriceObj.value
                    : typeof priceObj?.value === 'number'
                      ? priceObj.value
                      : null;
              const rawOriginal =
                typeof rec.original_price === 'number'
                  ? rec.original_price
                  : typeof prevPriceObj?.value === 'number'
                    ? prevPriceObj.value
                    : null;

              const rawThumb =
                typeof rec.thumbnail === 'string'
                  ? rec.thumbnail
                  : typeof rec.picture === 'string'
                    ? rec.picture
                    : Array.isArray(rec.pictures) &&
                        typeof (rec.pictures[0] as { url?: unknown } | undefined)?.url ===
                          'string'
                      ? ((rec.pictures[0] as { url: string }).url ?? null)
                      : null;

              seen.add(dedupKey);
              out.push({
                id: dedupKey,
                itemId,
                title: rawTitle,
                price: rawPrice,
                originalPrice: rawOriginal,
                discountPercent: computeDiscountPercent(rawPrice, rawOriginal),
                currencyId: 'BRL',
                imageUrl: upgradeMercadoLivreThumbnailUrl(rawThumb),
                permalink: cleanUrl,
                freeShipping: Boolean(
                  (rec.shipping as { free_shipping?: unknown } | undefined)
                    ?.free_shipping,
                ),
                source: 'ml_html',
              });
            }
          }
        }

        for (const val of Object.values(rec)) {
          if (val && typeof val === 'object') {
            stack.push(val);
          }
        }
      }
    } catch {
      // Ignore unparseable preloaded state
    }
  }

  // 3. Fallback anchor/card scan on raw HTML
  if (out.length < safeLimit) {
    const anchorRegex =
      /<a[^>]+href=["'](https?:\/\/(?:www|produto)\.mercadoli(?:vre|bre)\.com(?:\.br)?\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let anchorMatch: RegExpExecArray | null;
    while ((anchorMatch = anchorRegex.exec(html)) !== null && out.length < safeLimit) {
      const href = anchorMatch[1];
      const inner = anchorMatch[2] ?? '';
      if (!href) continue;
      const cleanUrl = normalizeCleanMlPermalink(href);
      if (!cleanUrl) continue;
      const itemId = extractMercadoLivreItemId(cleanUrl);
      if (!itemId) continue;

      const dedupKey = buildProductDedupKey(itemId, cleanUrl);
      if (seen.has(dedupKey)) continue;

      const strippedTitle = inner
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const title =
        strippedTitle.length >= 6
          ? strippedTitle
          : extractProductSlugFromUrl(cleanUrl) ?? `Produto ${itemId}`;

      const windowStart = Math.max(0, anchorMatch.index - 400);
      const windowEnd = Math.min(html.length, anchorMatch.index + anchorMatch[0].length + 600);
      const nearby = html.slice(windowStart, windowEnd);
      const nearbyImgs = extractOpenGraphImageUrlsFromHtml(nearby);

      seen.add(dedupKey);
      out.push({
        id: dedupKey,
        itemId,
        title: title.slice(0, 180),
        price: null,
        originalPrice: null,
        discountPercent: null,
        currencyId: 'BRL',
        imageUrl: upgradeMercadoLivreThumbnailUrl(nearbyImgs[0]),
        permalink: cleanUrl,
        freeShipping: /frete gr[aá]tis/i.test(nearby),
        source: 'ml_html',
      });
    }
  }

  return out.slice(0, safeLimit);
}

function buildSearchSlugUrl(query: string): string {
  const normalized = query
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!normalized || normalized === 'ofertas' || normalized === 'ofertas-do-dia') {
    return 'https://www.mercadolivre.com.br/ofertas';
  }
  return `https://lista.mercadolivre.com.br/${encodeURIComponent(normalized)}`;
}

export async function pullMercadoLivreProductsBySearch(options: {
  query: string;
  discountOnly?: boolean;
  limit?: number;
  cookie?: string | null;
  fetchFn?: FetchLike;
}): Promise<CatalogPullResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const limit = Math.max(1, Math.min(30, options.limit ?? 20));
  const query = options.query.trim();

  // 1. Try Official Search API first (works when caller/proxy IP is permitted)
  const searchParams = new URLSearchParams({
    q: query || 'ofertas',
    limit: String(Math.min(50, limit + 10)),
  });
  if (options.discountOnly) {
    searchParams.set('discount', '10-100');
  }
  const apiUrl = `https://api.mercadolibre.com/sites/MLB/search?${searchParams.toString()}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetchFn(apiUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': DEFAULT_BROWSER_UA,
      },
    }).finally(() => clearTimeout(timer));

    if (res.ok) {
      const json = (await res.json()) as unknown;
      const products = parseMercadoLivreSearchApiResponse(json, {
        discountOnly: options.discountOnly,
        limit,
      });
      if (products.length > 0) {
        return {
          products,
          source: 'ml_api',
        };
      }
    }
  } catch {
    // Fall through to HTML listing parser
  }

  // 2. Fallback to Mercado Livre listing / ofertas HTML
  const targetUrl = buildSearchSlugUrl(query || 'ofertas');
  return pullMercadoLivreProductsFromUrl({
    url: targetUrl,
    limit,
    cookie: options.cookie,
    fetchFn,
  });
}

export async function pullMercadoLivreProductsFromUrl(options: {
  url: string;
  limit?: number;
  cookie?: string | null;
  fetchFn?: FetchLike;
}): Promise<CatalogPullResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const limit = Math.max(1, Math.min(30, options.limit ?? 20));
  const safeUrl = assertSafeExternalUrl(options.url.trim(), true);
  if (safeUrl.protocol === 'http:') {
    safeUrl.protocol = 'https:';
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const res = await fetchMercadoLivreWithCookie(
      safeUrl.toString(),
      {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
          'User-Agent': DEFAULT_BROWSER_UA,
        },
      },
      { fetchFn, cookie: options.cookie ?? null },
    ).finally(() => clearTimeout(timer));

    if (!res.ok) {
      return {
        products: [],
        source: 'ml_html',
        blockedByAntiBot: res.status === 403 || res.status === 429,
        warning:
          res.status === 403 || res.status === 429
            ? 'O Mercado Livre bloqueou a coleta automática a partir deste IP de servidor. Instale a Extensão Chrome abaixo para puxar dezenas de produtos direto do seu navegador em 1 clique, ou cole vários links no modo "Colar Links em Lote".'
            : `O Mercado Livre respondeu com HTTP ${res.status} para esta página.`,
      };
    }

    const html = await res.text();
    if (isMercadoLivreAntiBotChallenge(html)) {
      return {
        products: [],
        source: 'ml_html',
        blockedByAntiBot: true,
        warning:
          'O Mercado Livre solicitou verificação anti-robô para o IP do servidor na nuvem. Use a Extensão Chrome (na aba ao lado) para capturar os produtos direto do seu navegador logado, ou cole vários links no modo "Colar Links em Lote".',
      };
    }

    const products = parseMercadoLivreHtmlProducts(html, limit);
    if (products.length > 0) {
      return {
        products,
        source: 'ml_html',
      };
    }

    // Check if the user pasted a single product URL
    const itemId = extractMercadoLivreItemId(safeUrl.toString());
    if (itemId) {
      const resolved = await resolveMercadoLivreUrl(safeUrl.toString(), {
        fetchFn,
        cookie: options.cookie ?? null,
      });
      const info = await identifyMercadoLivreProduct(resolved, fetchFn);
      const imgs = extractOpenGraphImageUrlsFromHtml(html);
      const clean = normalizeCleanMlPermalink(info.permalink ?? resolved) ?? resolved;
      return {
        products: [
          {
            id: buildProductDedupKey(info.itemId ?? itemId, clean),
            itemId: info.itemId ?? itemId,
            title:
              info.title ??
              extractProductSlugFromUrl(clean) ??
              `Produto ${itemId}`,
            price: info.price,
            originalPrice: null,
            discountPercent: null,
            currencyId: info.currencyId ?? 'BRL',
            imageUrl: upgradeMercadoLivreThumbnailUrl(imgs[0]),
            permalink: clean,
            freeShipping: false,
            source: 'ml_html',
          },
        ],
        source: 'ml_html',
      };
    }

    return {
      products: [],
      source: 'ml_html',
      warning:
        'Nenhum card de produto foi identificado nesta página. Experimente usar a Extensão Chrome diretamente na aba do Mercado Livre.',
    };
  } catch (err) {
    return {
      products: [],
      source: 'ml_html',
      warning:
        err instanceof Error
          ? `Falha ao consultar página do Mercado Livre: ${err.message}`
          : 'Falha ao consultar página do Mercado Livre.',
    };
  }
}

function extractTitleFromHtml(html: string): string | null {
  const ogTitle =
    html.match(
      /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
    )?.[1] ??
    html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  if (!ogTitle) return null;
  const cleaned = ogTitle
    .replace(/\s*[-|]\s*Mercado\s*Livre.*$/i, '')
    .replace(/&amp;/gi, '&')
    .replace(/&#x27;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .trim();
  return cleaned.length >= 3 ? cleaned : null;
}

async function resolveSingleBulkLink(
  rawUrl: string,
  options: { cookie?: string | null; fetchFn: FetchLike },
): Promise<PulledMercadoLivreProduct | null> {
  try {
    const safeInitial = assertSafeExternalUrl(rawUrl, true);
    const resolved = await resolveMercadoLivreUrl(safeInitial.toString(), {
      fetchFn: options.fetchFn,
      cookie: options.cookie ?? null,
    });
    const cleanPermalink =
      normalizeCleanMlPermalink(resolved) ?? safeInitial.toString();
    const itemInfo = await identifyMercadoLivreProduct(
      cleanPermalink,
      options.fetchFn,
    );

    let imageUrl: string | null = null;
    let htmlTitle: string | null = null;

    // WhatsApp preview UA gets clean og:image + og:title on ML / meli.la links without JS challenge
    for (const candidateUrl of Array.from(
      new Set([safeInitial.toString(), cleanPermalink]),
    )) {
      if (imageUrl && htmlTitle) break;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetchMercadoLivreWithCookie(
          candidateUrl,
          {
            method: 'GET',
            signal: controller.signal,
            headers: {
              'User-Agent': WHATSAPP_PREVIEW_UA,
              Accept: 'text/html,application/xhtml+xml',
            },
          },
          { fetchFn: options.fetchFn, cookie: null },
        ).finally(() => clearTimeout(timer));
        if (!res.ok) continue;
        const html = await res.text();
        if (!htmlTitle) {
          htmlTitle = extractTitleFromHtml(html);
        }
        if (!imageUrl) {
          const imgs = extractOpenGraphImageUrlsFromHtml(html);
          imageUrl = upgradeMercadoLivreThumbnailUrl(imgs[0]);
        }
      } catch {
        // Non-fatal metadata enrichment
      }
    }

    const itemId =
      itemInfo.itemId ?? extractMercadoLivreItemId(cleanPermalink);
    const title =
      itemInfo.title ??
      htmlTitle ??
      extractProductSlugFromUrl(cleanPermalink) ??
      (itemId ? `Produto Mercado Livre ${itemId}` : 'Produto Mercado Livre');

    const dedupKey = buildProductDedupKey(itemId, cleanPermalink);

    return {
      id: dedupKey,
      itemId,
      title,
      price: itemInfo.price,
      originalPrice: null,
      discountPercent: null,
      currencyId: itemInfo.currencyId ?? 'BRL',
      imageUrl,
      permalink: cleanPermalink,
      freeShipping: false,
      source: 'bulk_links',
    };
  } catch {
    return null;
  }
}

export async function pullMercadoLivreProductsFromBulkText(options: {
  text: string;
  limit?: number;
  cookie?: string | null;
  fetchFn?: FetchLike;
}): Promise<CatalogPullResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const limit = Math.max(1, Math.min(30, options.limit ?? 30));
  const rawUrls = extractUrlsFromText(options.text);

  const validMlUrls: string[] = [];
  const seenInputs = new Set<string>();
  for (const url of rawUrls) {
    try {
      const parsed = assertSafeExternalUrl(url, true);
      if (parsed.protocol === 'http:') parsed.protocol = 'https:';
      const normalized = parsed.toString();
      if (!seenInputs.has(normalized)) {
        seenInputs.add(normalized);
        validMlUrls.push(normalized);
      }
    } catch {
      // Skip non-Mercado Livre URLs cleanly
    }
    if (validMlUrls.length >= limit) break;
  }

  if (validMlUrls.length === 0) {
    return {
      products: [],
      source: 'bulk_links',
      warning:
        'Nenhum link oficial do Mercado Livre (mercadolivre.com.br ou meli.la) encontrado no texto colado.',
    };
  }

  const results: PulledMercadoLivreProduct[] = [];
  const dedupOut = new Set<string>();
  const concurrency = 4;

  for (let i = 0; i < validMlUrls.length; i += concurrency) {
    const chunk = validMlUrls.slice(i, i + concurrency);
    const resolvedChunk = await Promise.all(
      chunk.map((url) =>
        resolveSingleBulkLink(url, {
          cookie: options.cookie,
          fetchFn,
        }),
      ),
    );
    for (const item of resolvedChunk) {
      if (!item) continue;
      if (dedupOut.has(item.id)) continue;
      dedupOut.add(item.id);
      results.push(item);
    }
  }

  return {
    products: results,
    source: 'bulk_links',
  };
}
