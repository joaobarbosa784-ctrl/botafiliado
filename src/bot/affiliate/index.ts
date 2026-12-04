import type { AffiliateProviderMode } from '../database/index.ts';
import { isMercadoLivreHostname } from '../filters/index.ts';

const TRACKING_PARAMS_TO_STRIP = [
  'matt_tool',
  'matt_word',
  'matt_source',
  'matt_campaign',
  'matt_ad_id',
  'matt_match_type',
  'matt_network',
  'matt_device',
  'matt_creative',
  'matt_keyword',
  'ref',
  'fbclid',
  'gclid',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'pdp_filters',
  'position',
  'search_layout',
  'type',
  'tracking_id',
  'is_advertising',
  'ad_domain',
  'ad_position',
  'ad_click_id',
  'matt_event_ts',
  'matt_d2id',
  'matt_tracing_id',
  'forceInApp',
  'c_id',
  'c_uid',
  'sid',
];

const MLB_ID_PATTERNS = [
  /\/p\/(MLBU?\d{6,14})/i,
  /\/up\/(MLBU?\d{6,14})/i,
  /(MLBU?-?\d{6,14})/i,
  /[?&](?:wid|item_id)=(MLBU?\d{6,14})/i,
];

const ML_LINKBUILDER_PAGE_URL =
  'https://www.mercadolivre.com.br/afiliados/linkbuilder';
const ML_LINKBUILDER_API_URL =
  'https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/createLink';
const DEFAULT_ML_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface AffiliateConversionConfig {
  mode: AffiliateProviderMode;
  affiliateTag?: string | null;
  linkBuilderCookie?: string | null;
  linkBuilderCsrfToken?: string | null;
  mattTool: string | null;
  mattWord: string | null;
  webhookUrl: string | null;
  webhookToken?: string | null;
}

export interface ExtractedTrackingCredentials {
  sampleUrl: string;
  resolvedUrl: string;
  mattTool: string | null;
  mattWord: string | null;
  found: boolean;
  hint?: string;
}

export interface MercadoLivreProductInfo {
  itemId: string | null;
  title: string | null;
  price: number | null;
  currencyId: string | null;
  permalink: string | null;
}

export interface AffiliateConversionResult {
  originalUrl: string;
  resolvedUrl: string | null;
  convertedUrl: string | null;
  verified: boolean;
  providerMode: AffiliateProviderMode;
  product: MercadoLivreProductInfo;
  error?: string;
}

export interface MercadoLivreSessionValidation {
  valid: boolean;
  discoveredTags: string[];
  activeTag: string | null;
  csrfTokenDetected: boolean;
  error?: string;
}

export type FetchLike = typeof fetch;

export interface MercadoLivreHttpOptions {
  fetchFn?: FetchLike;
  cookie?: string | null;
}

export interface ResolveUrlOptions extends MercadoLivreHttpOptions {
  maxRedirects?: number;
}

export function normalizeLinkBuilderCookie(rawCookie: string): string {
  const trimmed = rawCookie.trim();
  if (!trimmed) return '';
  // If user provided bare ssid value without "name=value", wrap it as ssid=<value>
  if (!trimmed.includes('=') && !trimmed.includes(';')) {
    return `ssid=${trimmed}`;
  }
  return trimmed;
}

export function resolveEffectiveAffiliateCookie(options: {
  dbCookie?: string | null;
  envCookie?: string | null;
}): string | null {
  const fromDb = options.dbCookie?.trim();
  if (fromDb) {
    return normalizeLinkBuilderCookie(fromDb);
  }
  const fromEnv = options.envCookie?.trim();
  if (fromEnv) {
    return normalizeLinkBuilderCookie(fromEnv);
  }
  return null;
}

export function injectMercadoLivreCookieHeaders(
  targetUrl: string,
  baseHeaders?: HeadersInit,
  cookieOrSsid?: string | null,
): Headers {
  // Security boundary: never leak the Mercado Livre SSID/Cookie to external domains
  assertSafeExternalUrl(targetUrl, true);
  const headers = new Headers(baseHeaders);
  if (!headers.has('User-Agent')) {
    headers.set('User-Agent', DEFAULT_ML_USER_AGENT);
  }
  const normalizedCookie = cookieOrSsid ? normalizeLinkBuilderCookie(cookieOrSsid) : '';
  if (normalizedCookie && !headers.has('Cookie')) {
    headers.set('Cookie', normalizedCookie);
  }
  return headers;
}

export async function fetchMercadoLivreWithCookie(
  targetUrl: string,
  init: RequestInit = {},
  options: MercadoLivreHttpOptions = {},
): Promise<Response> {
  const fetchFn = options.fetchFn ?? fetch;
  const headers = injectMercadoLivreCookieHeaders(
    targetUrl,
    init.headers,
    options.cookie,
  );
  return fetchFn(targetUrl, {
    ...init,
    headers,
  });
}

export function isBlockedIpOrHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 private / loopback / link-local / metadata ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }

  // IPv6 unique local / link-local
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }

  return false;
}

export function assertSafeExternalUrl(rawUrl: string, requireMlHost: boolean): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Protocolo não permitido: ${parsed.protocol}`);
  }
  if (isBlockedIpOrHost(parsed.hostname)) {
    throw new Error(`Host bloqueado por segurança (SSRF): ${parsed.hostname}`);
  }
  if (requireMlHost && !isMercadoLivreHostname(parsed.hostname)) {
    throw new Error(`Domínio fora da lista oficial do Mercado Livre: ${parsed.hostname}`);
  }
  return parsed;
}

function decodeHtmlUrl(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .trim();
}

function isRedirectorUrl(parsed: URL): boolean {
  const lowerPath = parsed.pathname.toLowerCase();
  return (
    parsed.hostname === 'meli.la' ||
    parsed.hostname === 'mlb.sh' ||
    lowerPath.startsWith('/sec/') ||
    lowerPath.startsWith('/social/')
  );
}

function isProductListingUrl(parsed: URL): boolean {
  const lowerPath = parsed.pathname.toLowerCase();
  if (lowerPath.startsWith('/social/') || lowerPath.startsWith('/sec/')) {
    return false;
  }
  return (
    /\/p\/MLBU?\d+/i.test(lowerPath) ||
    /\/up\/MLBU?\d+/i.test(lowerPath) ||
    /^produto\.mercadoli(?:vre|bre)\.com/i.test(parsed.hostname) ||
    /\/MLBU?-?\d+/i.test(lowerPath)
  );
}

export function extractProductUrlFromSocialHtml(html: string): string | null {
  const rawMatches = html.match(/https?:\/\/[^"'<>\s\\]+/gi) ?? [];
  const featuredCandidates: string[] = [];
  const generalCandidates: string[] = [];
  const seen = new Set<string>();

  for (const match of rawMatches) {
    const decoded = decodeHtmlUrl(match);
    if (seen.has(decoded)) continue;
    seen.add(decoded);

    let parsed: URL;
    try {
      parsed = assertSafeExternalUrl(decoded, true);
    } catch {
      continue;
    }

    if (!isProductListingUrl(parsed)) {
      continue;
    }

    if (
      decoded.includes('card-featured') ||
      (decoded.includes('recommendations_home_affiliate-profile') &&
        !decoded.includes('v2p-recommendations') &&
        !decoded.includes('affiliate-profile-recommendations'))
    ) {
      featuredCandidates.push(decoded);
    } else if (
      !decoded.includes('v2p-recommendations') &&
      !decoded.includes('affiliate-profile-recommendations')
    ) {
      generalCandidates.push(decoded);
    }
  }

  const chosen = featuredCandidates[0] ?? generalCandidates[0];
  if (!chosen) {
    return null;
  }

  try {
    return stripForeignTrackingParams(chosen).toString();
  } catch {
    return chosen;
  }
}

export async function resolveMercadoLivreUrl(
  rawUrl: string,
  fetchOrOptions: FetchLike | ResolveUrlOptions = fetch,
  maxRedirectsArg = 5,
): Promise<string> {
  const options: ResolveUrlOptions =
    typeof fetchOrOptions === 'function'
      ? { fetchFn: fetchOrOptions, maxRedirects: maxRedirectsArg }
      : fetchOrOptions;
  const fetchFn = options.fetchFn ?? fetch;
  const cookie = options.cookie ?? null;
  const maxRedirects = options.maxRedirects ?? maxRedirectsArg;

  let current = assertSafeExternalUrl(rawUrl, true);
  if (current.protocol === 'http:') {
    current.protocol = 'https:';
  }

  // Only perform HTTP redirect resolution for shorteners or redirectors
  if (!isRedirectorUrl(current)) {
    return current.toString();
  }

  for (let hop = 0; hop < maxRedirects; hop += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetchMercadoLivreWithCookie(
        current.toString(),
        {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'text/html,application/xhtml+xml',
          },
        },
        { fetchFn, cookie },
      );

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          break;
        }
        const nextUrl = new URL(location, current);
        current = assertSafeExternalUrl(nextUrl.toString(), true);
        if (current.protocol === 'http:') {
          current.protocol = 'https:';
        }
        if (!isRedirectorUrl(current)) {
          return current.toString();
        }
        continue;
      }

      // Some Mercado Livre /sec/ or /social/ pages return HTML with featured product cards, meta refresh, JS location, or canonical
      if (response.ok) {
        const contentType = response.headers.get('content-type') ?? '';
        const lowerPath = current.pathname.toLowerCase();
        if (
          contentType.includes('text/html') &&
          (lowerPath.startsWith('/sec/') || lowerPath.startsWith('/social/'))
        ) {
          const html = await response.text();

          if (lowerPath.startsWith('/social/')) {
            const socialProductUrl = extractProductUrlFromSocialHtml(html);
            if (socialProductUrl) {
              return socialProductUrl;
            }
          }

          const candidatePatterns = [
            /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"';\s]+)/i,
            /window\.location(?:\.href)?\s*=\s*["'](https?:\/\/[^"']+)["']/i,
            /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i,
            /"(?:long_url|url|redirect_url)"\s*:\s*"(https?:\/\/[^"]+)"/i,
          ];
          for (const pattern of candidatePatterns) {
            const match = html.match(pattern);
            if (match?.[1]) {
              try {
                const candidate = assertSafeExternalUrl(decodeHtmlUrl(match[1]), true);
                if (candidate.protocol === 'http:') candidate.protocol = 'https:';
                if (
                  candidate.pathname.toLowerCase() === lowerPath &&
                  lowerPath.startsWith('/social/')
                ) {
                  continue;
                }
                // Follow once more if it points to another ML shortener/social route
                if (
                  candidate.toString() !== current.toString() &&
                  (candidate.pathname.toLowerCase().startsWith('/sec/') ||
                    candidate.pathname.toLowerCase().startsWith('/social/'))
                ) {
                  current = candidate;
                  break;
                }
                return candidate.toString();
              } catch {
                // Keep searching other patterns if candidate was outside ML
              }
            }
          }
        }
      }
      break;
    } finally {
      clearTimeout(timeout);
    }
  }

  return current.toString();
}

export async function extractTrackingCredentialsFromSampleUrl(
  sampleUrl: string,
  fetchOrOptions: FetchLike | MercadoLivreHttpOptions = fetch,
): Promise<ExtractedTrackingCredentials> {
  const options: MercadoLivreHttpOptions =
    typeof fetchOrOptions === 'function'
      ? { fetchFn: fetchOrOptions }
      : fetchOrOptions;
  const safeInput = assertSafeExternalUrl(sampleUrl.trim(), true);
  const resolvedUrl = await resolveMercadoLivreUrl(safeInput.toString(), {
    fetchFn: options.fetchFn,
    cookie: options.cookie,
  });

  const resolvedParsed = new URL(resolvedUrl);
  const mattTool =
    resolvedParsed.searchParams.get('matt_tool') ??
    safeInput.searchParams.get('matt_tool');
  const mattWord =
    resolvedParsed.searchParams.get('matt_word') ??
    safeInput.searchParams.get('matt_word');

  if (mattTool && mattWord) {
    return {
      sampleUrl: safeInput.toString(),
      resolvedUrl,
      mattTool: mattTool.trim(),
      mattWord: mattWord.trim(),
      found: true,
    };
  }

  return {
    sampleUrl: safeInput.toString(),
    resolvedUrl,
    mattTool: mattTool?.trim() || null,
    mattWord: mattWord?.trim() || null,
    found: false,
    hint:
      'Este link curto não expôs matt_tool/matt_word no HTML inicial. Abra o link gerado por você em uma aba do navegador e cole aqui a URL longa da barra de endereços (contendo ?matt_word=...&matt_tool=...), ou utilize o modo Link Builder com cookie.',
  };
}

export function extractMercadoLivreItemId(urlString: string): string | null {
  for (const pattern of MLB_ID_PATTERNS) {
    const match = urlString.match(pattern);
    if (match?.[1]) {
      return match[1].replace('-', '').toUpperCase();
    }
  }
  return null;
}

export function extractProductSlugFromUrl(urlString: string): string | null {
  try {
    const parsed = new URL(urlString);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const candidate = segments.find(
      (seg) =>
        seg.length > 6 &&
        !seg.startsWith('MLB') &&
        seg !== 'p' &&
        seg !== 'sec' &&
        seg !== 'up',
    );
    if (!candidate) return null;
    return candidate
      .replace(/-_JM$/i, '')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
  } catch {
    return null;
  }
}

export async function identifyMercadoLivreProduct(
  resolvedUrl: string,
  fetchFn: FetchLike = fetch,
): Promise<MercadoLivreProductInfo> {
  const itemId = extractMercadoLivreItemId(resolvedUrl);
  const slugTitle = extractProductSlugFromUrl(resolvedUrl);

  if (!itemId) {
    return {
      itemId: null,
      title: slugTitle,
      price: null,
      currencyId: null,
      permalink: resolvedUrl,
    };
  }

  // Official public Mercado Libre Items REST endpoint (read-only metadata)
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetchFn(
      `https://api.mercadolibre.com/items/${encodeURIComponent(itemId)}`,
      {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      },
    );

    if (res.ok) {
      const data = (await res.json()) as {
        id?: string;
        title?: string;
        price?: number;
        currency_id?: string;
        permalink?: string;
      };
      return {
        itemId: data.id ?? itemId,
        title: data.title ?? slugTitle,
        price: typeof data.price === 'number' ? data.price : null,
        currencyId: data.currency_id ?? null,
        permalink: data.permalink ?? resolvedUrl,
      };
    }
  } catch {
    // Graceful fallback to URL-parsed product ID & slug when item is catalog-only (/p/MLB) or offline
  } finally {
    clearTimeout(timeout);
  }

  return {
    itemId,
    title: slugTitle,
    price: null,
    currencyId: null,
    permalink: resolvedUrl,
  };
}

export function stripForeignTrackingParams(urlString: string): URL {
  const parsed = assertSafeExternalUrl(urlString, true);
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'https:';
  }
  for (const param of TRACKING_PARAMS_TO_STRIP) {
    parsed.searchParams.delete(param);
  }
  parsed.hash = '';
  return parsed;
}

export function verifyAffiliateUrl(
  convertedUrl: string,
  config: AffiliateConversionConfig,
): { valid: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = assertSafeExternalUrl(convertedUrl, true);
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : 'URL convertida inválida.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'O link afiliado deve usar HTTPS.' };
  }

  if (config.mode === 'tracking_params') {
    if (!config.mattTool || !config.mattWord) {
      return {
        valid: false,
        reason: 'matt_tool e matt_word são obrigatórios para validação.',
      };
    }
    const tool = parsed.searchParams.get('matt_tool');
    const word = parsed.searchParams.get('matt_word');
    if (tool !== config.mattTool || word !== config.mattWord) {
      return {
        valid: false,
        reason: 'Parâmetros matt_tool/matt_word não conferem com a conta configurada.',
      };
    }
    return { valid: true };
  }

  if (config.mode === 'linkbuilder') {
    const hasSecPath = parsed.pathname.toLowerCase().startsWith('/sec/');
    const hasMeliShort =
      parsed.hostname === 'meli.la' || parsed.hostname === 'mlb.sh';
    const hasMattParams =
      Boolean(parsed.searchParams.get('matt_tool')) ||
      Boolean(parsed.searchParams.get('matt_word'));

    if (!hasSecPath && !hasMeliShort && !hasMattParams) {
      return {
        valid: false,
        reason:
          'Link retornado pelo Link Builder não possui caminho /sec/, encurtador ML ou parâmetros de afiliado válidos.',
      };
    }
    return { valid: true };
  }

  if (config.mode === 'webhook') {
    // Webhook can return either a /sec/ short link or a URL with matt_tool/matt_word
    const hasSecPath = parsed.pathname.toLowerCase().startsWith('/sec/');
    const hasMeliShort = parsed.hostname === 'meli.la';
    const hasMattParams =
      Boolean(parsed.searchParams.get('matt_tool')) ||
      Boolean(parsed.searchParams.get('matt_word'));

    if (!hasSecPath && !hasMeliShort && !hasMattParams) {
      return {
        valid: false,
        reason:
          'Link retornado pelo webhook não contém /sec/, meli.la ou parâmetros de afiliado reconhecidos.',
      };
    }
    return { valid: true };
  }

  return { valid: false, reason: 'Modo de afiliado desativado.' };
}

function extractCsrfFromCookie(cookieHeader: string): string | null {
  const match = cookieHeader.match(/(?:^|;\s*)(?:_csrf|csrf_token|x-csrf-token)=([^;]+)/i);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : null;
}

export function parseLinkBuilderTagsFromHtml(html: string): {
  tags: string[];
  defaultTag: string | null;
} {
  const discovered: string[] = [];
  let defaultTag: string | null = null;

  const arrayMatch = html.match(/"tags"\s*:\s*(\[[\s\S]*?\])/i);
  if (arrayMatch?.[1]) {
    try {
      const parsed = JSON.parse(arrayMatch[1]) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) {
            discovered.push(item.trim());
          } else if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            const tagName =
              typeof obj.tag === 'string'
                ? obj.tag.trim()
                : typeof obj.name === 'string'
                  ? obj.name.trim()
                  : '';
            if (tagName) {
              discovered.push(tagName);
              if (!defaultTag && (obj.in_use === true || obj.default === true)) {
                defaultTag = tagName;
              }
            }
          }
        }
      }
    } catch {
      const regex = /"tag"\s*:\s*"([^"]+)"/gi;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(arrayMatch[1])) !== null) {
        if (match[1]?.trim()) {
          discovered.push(match[1].trim());
        }
      }
    }
  }

  const uniqueTags = Array.from(new Set(discovered));
  return {
    tags: uniqueTags,
    defaultTag: defaultTag ?? uniqueTags[0] ?? null,
  };
}

const linkBuilderSessionCache = new Map<
  string,
  {
    cookieHeader: string;
    csrfToken: string | null;
    discoveredTags: string[];
    defaultTag: string | null;
    expiresAt: number;
  }
>();

function mergeCookieHeaders(baseCookie: string, setCookieHeaders: string[]): string {
  const cookieMap = new Map<string, string>();
  for (const part of baseCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const name = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (name && val) cookieMap.set(name, val);
    }
  }
  for (const raw of setCookieHeaders) {
    const kv = raw.split(';')[0];
    if (!kv) continue;
    const idx = kv.indexOf('=');
    if (idx > 0) {
      const name = kv.slice(0, idx).trim();
      const val = kv.slice(idx + 1).trim();
      if (name && val) cookieMap.set(name, val);
    }
  }
  return Array.from(cookieMap.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractSetCookiesFromHeaders(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === 'function') {
    return withGetSetCookie.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

async function bootstrapLinkBuilderSession(
  baseCookie: string,
  explicitCsrf: string | null,
  fetchFn: FetchLike,
  useCache: boolean,
  signal: AbortSignal,
): Promise<{
  cookieHeader: string;
  csrfToken: string | null;
  discoveredTags: string[];
  defaultTag: string | null;
  httpStatus: number | null;
  redirectLocation: string | null;
}> {
  const inlineCsrf = explicitCsrf || extractCsrfFromCookie(baseCookie);
  if (inlineCsrf && baseCookie.includes('_csrf=') && useCache) {
    return {
      cookieHeader: baseCookie,
      csrfToken: inlineCsrf,
      discoveredTags: [],
      defaultTag: null,
      httpStatus: 200,
      redirectLocation: null,
    };
  }

  if (useCache) {
    const cached = linkBuilderSessionCache.get(baseCookie);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        cookieHeader: cached.cookieHeader,
        csrfToken: explicitCsrf || cached.csrfToken,
        discoveredTags: cached.discoveredTags,
        defaultTag: cached.defaultTag,
        httpStatus: 200,
        redirectLocation: null,
      };
    }
  }

  try {
    const pageRes = await fetchMercadoLivreWithCookie(
      ML_LINKBUILDER_PAGE_URL,
      {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml',
        },
      },
      { fetchFn, cookie: baseCookie },
    );

    const redirectLocation = pageRes.headers.get('location');
    if (!pageRes.ok) {
      return {
        cookieHeader: baseCookie,
        csrfToken: inlineCsrf,
        discoveredTags: [],
        defaultTag: null,
        httpStatus: pageRes.status,
        redirectLocation,
      };
    }

    const setCookies = extractSetCookiesFromHeaders(pageRes.headers);
    const mergedCookie = mergeCookieHeaders(baseCookie, setCookies);
    const html = await pageRes.text();
    const htmlCsrf =
      html.match(/<meta[^>]+name=["']csrf-token["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
      html.match(/["']csrf(?:Token|_token)["']\s*:\s*["']([^"']+)["']/i)?.[1] ??
      null;
    const resolvedCsrf = explicitCsrf || htmlCsrf || extractCsrfFromCookie(mergedCookie);
    const parsedTags = parseLinkBuilderTagsFromHtml(html);

    if (useCache && (setCookies.length > 0 || resolvedCsrf || parsedTags.tags.length > 0)) {
      linkBuilderSessionCache.set(baseCookie, {
        cookieHeader: mergedCookie,
        csrfToken: resolvedCsrf,
        discoveredTags: parsedTags.tags,
        defaultTag: parsedTags.defaultTag,
        expiresAt: Date.now() + 15 * 60 * 1000,
      });
    }

    return {
      cookieHeader: mergedCookie,
      csrfToken: resolvedCsrf,
      discoveredTags: parsedTags.tags,
      defaultTag: parsedTags.defaultTag,
      httpStatus: pageRes.status,
      redirectLocation,
    };
  } catch {
    return {
      cookieHeader: baseCookie,
      csrfToken: inlineCsrf,
      discoveredTags: [],
      defaultTag: null,
      httpStatus: null,
      redirectLocation: null,
    };
  }
}

export async function validateMercadoLivreSession(
  cookieOrSsid: string,
  preferredTag?: string | null,
  deps?: { fetchFn?: FetchLike },
): Promise<MercadoLivreSessionValidation> {
  const baseCookie = normalizeLinkBuilderCookie(cookieOrSsid);
  if (!baseCookie) {
    return {
      valid: false,
      discoveredTags: [],
      activeTag: null,
      csrfTokenDetected: false,
      error: 'Informe o valor do SSID ou Cookie do Mercado Livre.',
    };
  }

  linkBuilderSessionCache.delete(baseCookie);
  const fetchFn = deps?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const session = await bootstrapLinkBuilderSession(
      baseCookie,
      null,
      fetchFn,
      false,
      controller.signal,
    );

    if (session.httpStatus === null) {
      return {
        valid: false,
        discoveredTags: [],
        activeTag: preferredTag?.trim() || null,
        csrfTokenDetected: false,
        error: 'Não foi possível conectar ao Link Builder do Mercado Livre para validar o SSID.',
      };
    }

    if (session.httpStatus >= 300 && session.httpStatus < 400) {
      return {
        valid: false,
        discoveredTags: [],
        activeTag: null,
        csrfTokenDetected: false,
        error:
          'O Mercado Livre redirecionou para login. O SSID informado está expirado ou inválido.',
      };
    }

    if (session.httpStatus === 401 || session.httpStatus === 403) {
      return {
        valid: false,
        discoveredTags: [],
        activeTag: null,
        csrfTokenDetected: false,
        error: `Sessão recusada pelo Mercado Livre (HTTP ${session.httpStatus}). Obtenha um novo SSID.`,
      };
    }

    if (session.httpStatus < 200 || session.httpStatus >= 300) {
      return {
        valid: false,
        discoveredTags: [],
        activeTag: null,
        csrfTokenDetected: false,
        error: `Link Builder retornou HTTP ${session.httpStatus} durante a validação.`,
      };
    }

    const activeTag =
      preferredTag?.trim() ||
      session.defaultTag ||
      session.discoveredTags[0] ||
      null;

    if (!deps?.fetchFn) {
      linkBuilderSessionCache.set(baseCookie, {
        cookieHeader: session.cookieHeader,
        csrfToken: session.csrfToken,
        discoveredTags: session.discoveredTags,
        defaultTag: session.defaultTag,
        expiresAt: Date.now() + 15 * 60 * 1000,
      });
    }

    return {
      valid: true,
      discoveredTags: session.discoveredTags,
      activeTag,
      csrfTokenDetected: Boolean(session.csrfToken),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function extractUrlFromLinkBuilderPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;

  if (typeof obj.short_url === 'string' && obj.short_url.trim()) {
    return obj.short_url.trim();
  }
  if (typeof obj.long_url === 'string' && obj.long_url.trim()) {
    return obj.long_url.trim();
  }

  if (Array.isArray(obj.urls) && obj.urls.length > 0) {
    const first = obj.urls[0];
    if (typeof first === 'string' && first.trim()) {
      return first.trim();
    }
    if (first && typeof first === 'object') {
      const entry = first as Record<string, unknown>;
      if (typeof entry.short_url === 'string' && entry.short_url.trim()) {
        return entry.short_url.trim();
      }
      if (typeof entry.long_url === 'string' && entry.long_url.trim()) {
        return entry.long_url.trim();
      }
      if (typeof entry.url === 'string' && entry.url.trim()) {
        return entry.url.trim();
      }
    }
  }

  if (obj.data && typeof obj.data === 'object') {
    const dataObj = obj.data as Record<string, unknown>;
    if (dataObj.createLink && typeof dataObj.createLink === 'object') {
      const nested = extractUrlFromLinkBuilderPayload(dataObj.createLink);
      if (nested) return nested;
    }
    const direct = extractUrlFromLinkBuilderPayload(dataObj);
    if (direct) return direct;
  }

  return null;
}

function extractErrorFromLinkBuilderPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;

  if (Array.isArray(obj.urls) && obj.urls.length > 0) {
    const first = obj.urls[0];
    if (first && typeof first === 'object') {
      const entry = first as Record<string, unknown>;
      if (typeof entry.message === 'string' && entry.message.trim()) {
        return `Link Builder ML recusou a URL: ${entry.message.trim()}`;
      }
    }
  }

  if (typeof obj.message === 'string' && obj.message.trim()) {
    return `Link Builder ML: ${obj.message.trim()}`;
  }
  return null;
}

export async function convertToAffiliateLink(
  originalUrl: string,
  config: AffiliateConversionConfig,
  deps?: { fetchFn?: FetchLike },
): Promise<AffiliateConversionResult> {
  const fetchFn = deps?.fetchFn ?? fetch;

  let resolvedUrl: string;
  try {
    resolvedUrl = await resolveMercadoLivreUrl(originalUrl, {
      fetchFn,
      cookie: config.linkBuilderCookie ?? null,
    });
  } catch (err) {
    return {
      originalUrl,
      resolvedUrl: null,
      convertedUrl: null,
      verified: false,
      providerMode: config.mode,
      product: {
        itemId: null,
        title: null,
        price: null,
        currencyId: null,
        permalink: null,
      },
      error:
        err instanceof Error
          ? err.message
          : 'Não foi possível resolver a URL do Mercado Livre.',
    };
  }

  const product = await identifyMercadoLivreProduct(resolvedUrl, fetchFn);

  if (config.mode === 'disabled') {
    return {
      originalUrl,
      resolvedUrl,
      convertedUrl: null,
      verified: false,
      providerMode: config.mode,
      product,
      error:
        'Conversão de afiliado obrigatória não está ativa. Configure e reconecte sua conta de afiliado antes de publicar ofertas.',
    };
  }

  if (config.mode === 'linkbuilder') {
    const tag = (config.affiliateTag ?? config.mattWord ?? '').trim();
    const rawCookie = config.linkBuilderCookie?.trim();
    const baseCookie = rawCookie ? normalizeLinkBuilderCookie(rawCookie) : '';

    if (!tag) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error:
          'Informe a Etiqueta (tag) da sua conta de afiliado no Mercado Livre (ex.: achadosdojone).',
      };
    }

    if (!baseCookie) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error:
          'Cookie de sessão do Mercado Livre (ML_AFFILIATE_COOKIE) não configurado no servidor.',
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const useCache = !deps?.fetchFn;
    try {
      const cleanForBuilder = stripForeignTrackingParams(resolvedUrl).toString();
      const explicitCsrf = config.linkBuilderCsrfToken?.trim() || null;

      let session = await bootstrapLinkBuilderSession(
        baseCookie,
        explicitCsrf,
        fetchFn,
        useCache,
        controller.signal,
      );

      const postCreateLink = (cookieHeader: string, csrfToken: string | null) => {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/plain, */*',
          Origin: 'https://www.mercadolivre.com.br',
          Referer: ML_LINKBUILDER_PAGE_URL,
        };
        if (csrfToken) {
          headers['x-csrf-token'] = csrfToken;
        }
        return fetchMercadoLivreWithCookie(
          ML_LINKBUILDER_API_URL,
          {
            method: 'POST',
            signal: controller.signal,
            headers,
            body: JSON.stringify({
              urls: [cleanForBuilder],
              tag,
            }),
          },
          {
            fetchFn,
            cookie: cookieHeader,
          },
        );
      };

      let res = await postCreateLink(session.cookieHeader, session.csrfToken);

      if (res.status === 401 || res.status === 403 || res.status >= 500) {
        linkBuilderSessionCache.delete(baseCookie);
        session = await bootstrapLinkBuilderSession(
          baseCookie,
          explicitCsrf,
          fetchFn,
          false,
          controller.signal,
        );
        res = await postCreateLink(session.cookieHeader, session.csrfToken);
      }

      if (res.status === 401 || res.status === 403) {
        return {
          originalUrl,
          resolvedUrl,
          convertedUrl: null,
          verified: false,
          providerMode: config.mode,
          product,
          error: `Sessão do Link Builder expirada ou não autorizada (HTTP ${res.status}). Atualize ML_AFFILIATE_COOKIE no servidor.`,
        };
      }

      if (!res.ok) {
        return {
          originalUrl,
          resolvedUrl,
          convertedUrl: null,
          verified: false,
          providerMode: config.mode,
          product,
          error: `Link Builder do Mercado Livre retornou HTTP ${res.status}.`,
        };
      }

      const payload = (await res.json()) as unknown;
      const candidate = extractUrlFromLinkBuilderPayload(payload);
      if (!candidate) {
        return {
          originalUrl,
          resolvedUrl,
          convertedUrl: null,
          verified: false,
          providerMode: config.mode,
          product,
          error:
            extractErrorFromLinkBuilderPayload(payload) ??
            'Resposta do Link Builder não retornou short_url ou long_url válido.',
        };
      }

      const verification = verifyAffiliateUrl(candidate, config);
      if (!verification.valid) {
        return {
          originalUrl,
          resolvedUrl,
          convertedUrl: null,
          verified: false,
          providerMode: config.mode,
          product,
          error: verification.reason,
        };
      }

      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: candidate,
        verified: true,
        providerMode: config.mode,
        product,
      };
    } catch (err) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error:
          err instanceof Error
            ? `Falha ao chamar Link Builder do Mercado Livre: ${err.message}`
            : 'Erro desconhecido ao chamar Link Builder.',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  if (config.mode === 'tracking_params') {
    if (!config.mattTool?.trim() || !config.mattWord?.trim()) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error:
          'Credenciais de rastreamento ausentes: importe 1 link seu ou informe matt_tool e matt_word.',
      };
    }

    const cleanUrl = stripForeignTrackingParams(resolvedUrl);
    cleanUrl.searchParams.set('matt_tool', config.mattTool.trim());
    cleanUrl.searchParams.set('matt_word', config.mattWord.trim());
    const candidate = cleanUrl.toString();

    const verification = verifyAffiliateUrl(candidate, config);
    if (!verification.valid) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error: verification.reason,
      };
    }

    return {
      originalUrl,
      resolvedUrl,
      convertedUrl: candidate,
      verified: true,
      providerMode: config.mode,
      product,
    };
  }

  // Webhook mode (user-authorized external bridge / link generator)
  if (!config.webhookUrl) {
    return {
      originalUrl,
      resolvedUrl,
      convertedUrl: null,
      verified: false,
      providerMode: config.mode,
      product,
      error: 'URL do webhook de afiliado não configurada.',
    };
  }

  let safeWebhook: URL;
  try {
    safeWebhook = assertSafeExternalUrl(config.webhookUrl, false);
    if (safeWebhook.protocol !== 'https:') {
      throw new Error('O webhook de afiliados exige protocolo HTTPS.');
    }
  } catch (err) {
    return {
      originalUrl,
      resolvedUrl,
      convertedUrl: null,
      verified: false,
      providerMode: config.mode,
      product,
      error: err instanceof Error ? err.message : 'Webhook inválido.',
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const cleanForWebhook = stripForeignTrackingParams(resolvedUrl).toString();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (config.webhookToken) {
      headers.Authorization = `Bearer ${config.webhookToken}`;
    }

    const res = await fetchFn(safeWebhook.toString(), {
      method: 'POST',
      signal: controller.signal,
      headers,
      body: JSON.stringify({
        originalUrl,
        resolvedUrl: cleanForWebhook,
        itemId: product.itemId,
      }),
    });

    if (!res.ok) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error: `Webhook retornou HTTP ${res.status}.`,
      };
    }

    const payload = (await res.json()) as { affiliateUrl?: unknown; url?: unknown };
    const candidate =
      typeof payload.affiliateUrl === 'string'
        ? payload.affiliateUrl.trim()
        : typeof payload.url === 'string'
          ? payload.url.trim()
          : '';

    if (!candidate) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error: 'Webhook não retornou o campo affiliateUrl.',
      };
    }

    const verification = verifyAffiliateUrl(candidate, config);
    if (!verification.valid) {
      return {
        originalUrl,
        resolvedUrl,
        convertedUrl: null,
        verified: false,
        providerMode: config.mode,
        product,
        error: verification.reason,
      };
    }

    return {
      originalUrl,
      resolvedUrl,
      convertedUrl: candidate,
      verified: true,
      providerMode: config.mode,
      product,
    };
  } catch (err) {
    return {
      originalUrl,
      resolvedUrl,
      convertedUrl: null,
      verified: false,
      providerMode: config.mode,
      product,
      error:
        err instanceof Error
          ? `Falha ao chamar webhook de afiliado: ${err.message}`
          : 'Erro desconhecido no webhook de afiliado.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

const WHATSAPP_PREVIEW_USER_AGENT = 'WhatsApp/2.23.20.0 A';

export interface PreparedWhatsAppImage {
  buffer: Buffer;
  mimetype: string;
  jpegThumbnail?: Buffer;
  width?: number;
  height?: number;
}

export function detectImageFormat(
  buffer: Buffer,
): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'html_or_text' | 'unknown' {
  if (!buffer || buffer.byteLength < 12) {
    return 'unknown';
  }
  const headText = buffer
    .subarray(0, Math.min(buffer.byteLength, 96))
    .toString('utf8')
    .trimStart()
    .toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<head') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<svg')
  ) {
    return 'html_or_text';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif';
  }
  return 'unknown';
}

export async function prepareWhatsAppImageBuffer(
  rawBuffer: Buffer,
  reportedMime?: string | null,
): Promise<PreparedWhatsAppImage | null> {
  if (!rawBuffer || rawBuffer.byteLength === 0) {
    return null;
  }
  const detected = detectImageFormat(rawBuffer);
  if (detected === 'html_or_text') {
    return null;
  }

  try {
    const sharpMod = await import('sharp');
    const sharpFn = (sharpMod.default ?? sharpMod) as any;

    const baseInstance = sharpFn(rawBuffer);
    const meta = await baseInstance.metadata();
    const isJpeg = meta.format === 'jpeg' || meta.format === 'jpg' as string;
    const outputBuffer = isJpeg
      ? rawBuffer
      : await sharpFn(rawBuffer).jpeg({ quality: 88 }).toBuffer();

    const outMeta = isJpeg ? meta : await sharpFn(outputBuffer).metadata();
    const jpegThumbnail = await sharpFn(outputBuffer)
      .resize(64, 64, { fit: 'inside' })
      .jpeg({ quality: 55 })
      .toBuffer();

    return {
      buffer: outputBuffer,
      mimetype: 'image/jpeg',
      jpegThumbnail,
      width: outMeta.width ?? meta.width,
      height: outMeta.height ?? meta.height,
    };
  } catch {
    const cleanMime = reportedMime?.split(';')[0]?.trim().toLowerCase();
    return {
      buffer: rawBuffer,
      mimetype:
        detected !== 'unknown'
          ? detected
          : cleanMime?.startsWith('image/')
            ? cleanMime
            : 'image/jpeg',
    };
  }
}

export function isPlaceholderOrLogoImageUrl(imgUrl: string): boolean {
  const lower = imgUrl.toLowerCase();
  return (
    lower.includes('frontend-assets') ||
    lower.includes('logo__') ||
    lower.includes('/logos/') ||
    lower.includes('mercadolibre/logo') ||
    lower.includes('mercadolivre/logo') ||
    lower.includes('account-verification') ||
    lower.includes('favicon') ||
    /\.svg(?:$|\?)/i.test(lower)
  );
}

export function extractOpenGraphImageUrlsFromHtml(html: string): string[] {
  const candidates: string[] = [];
  const pushUnique = (raw?: string | null) => {
    if (!raw) return;
    const decoded = decodeHtmlUrl(raw);
    if (!decoded || isPlaceholderOrLogoImageUrl(decoded)) return;
    if (!candidates.includes(decoded)) {
      candidates.push(decoded);
    }
  };

  const metaRegexes = [
    /<meta[^>]+(?:property|name)=["'](?:og:image:secure_url|og:image|twitter:image|image)["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image:secure_url|og:image|twitter:image|image)["']/gi,
    /"image"\s*:\s*\[\s*"(https?:\/\/[^"]+)"/gi,
    /"image"\s*:\s*"(https?:\/\/[^"]+)"/gi,
  ];
  for (const regex of metaRegexes) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      pushUnique(match[1]);
    }
  }

  // Fallback: Mercado Livre product CDN images inside SSR HTML / JSON-LD
  const mlCdnMatches =
    html.match(/https?:\/\/http2\.mlstatic\.com\/D_[^"'\s\\<>]+?\.(?:jpg|jpeg|webp)/gi) ?? [];
  const highResMl = mlCdnMatches.filter((u) => /-[OFVR]\.(?:jpg|jpeg|webp)$/i.test(u));
  for (const u of [...highResMl, ...mlCdnMatches]) {
    pushUnique(u);
  }

  return candidates;
}

function buildHighResImageCandidates(imageUrl: string): string[] {
  const list: string[] = [];
  const add = (u: string) => {
    if (u && !list.includes(u)) list.push(u);
  };
  if (/-[A-Z]\.(webp|jpg|jpeg)$/i.test(imageUrl)) {
    add(imageUrl.replace(/-[A-Z]\.(webp|jpg|jpeg)$/i, '-O.jpg'));
    add(imageUrl.replace(/-[A-Z]\.(webp|jpg|jpeg)$/i, '-F.jpg'));
  }
  add(imageUrl);
  return list;
}

async function downloadAndPrepareImageCandidate(
  rawImgUrl: string,
  fetchFn: FetchLike,
): Promise<PreparedWhatsAppImage | null> {
  if (isPlaceholderOrLogoImageUrl(rawImgUrl)) {
    return null;
  }
  for (const candidateImg of buildHighResImageCandidates(rawImgUrl)) {
    let imgTimeout: NodeJS.Timeout | undefined;
    try {
      const safeImg = assertSafeExternalUrl(candidateImg, true);
      if (safeImg.protocol === 'http:') {
        safeImg.protocol = 'https:';
      }
      const imgController = new AbortController();
      imgTimeout = setTimeout(() => imgController.abort(), 8000);
      const imgRes = await fetchFn(safeImg.toString(), {
        method: 'GET',
        signal: imgController.signal,
        headers: {
          'User-Agent': DEFAULT_ML_USER_AGENT,
          Accept: 'image/jpeg,image/png,image/webp,image/*,*/*;q=0.8',
        },
      });
      if (!imgRes.ok) continue;
      const contentType = (imgRes.headers.get('content-type') ?? '').toLowerCase();
      if (
        contentType.includes('text/html') ||
        contentType.includes('image/svg') ||
        contentType.includes('application/json')
      ) {
        continue;
      }
      const arrayBuffer = await imgRes.arrayBuffer();
      if (arrayBuffer.byteLength <= 500) continue;

      const rawBuffer = Buffer.from(arrayBuffer);
      const magic = detectImageFormat(rawBuffer);
      if (magic === 'html_or_text') continue;
      if (
        magic === 'unknown' &&
        contentType &&
        !contentType.startsWith('image/')
      ) {
        continue;
      }

      const prepared = await prepareWhatsAppImageBuffer(
        rawBuffer,
        contentType || 'image/jpeg',
      );
      if (prepared) {
        return prepared;
      }
    } catch {
      // Try next resolution variant
    } finally {
      if (imgTimeout) clearTimeout(imgTimeout);
    }
  }
  return null;
}

export async function fetchOpenGraphMedia(
  targetUrlOrUrls: string | string[],
  optionsOrFetch: FetchLike | MercadoLivreHttpOptions = fetch,
): Promise<PreparedWhatsAppImage | undefined> {
  const options: MercadoLivreHttpOptions =
    typeof optionsOrFetch === 'function'
      ? { fetchFn: optionsOrFetch }
      : optionsOrFetch;
  const fetchFn = options.fetchFn ?? fetch;
  const cookie = options.cookie ?? null;

  const rawUrls = Array.isArray(targetUrlOrUrls) ? targetUrlOrUrls : [targetUrlOrUrls];
  const uniqueUrls = Array.from(
    new Set(rawUrls.map((u) => u?.trim()).filter((u): u is string => Boolean(u))),
  );

  for (const candidateUrl of uniqueUrls) {
    let safeInput: URL;
    try {
      safeInput = assertSafeExternalUrl(candidateUrl, true);
      if (safeInput.protocol === 'http:') {
        safeInput.protocol = 'https:';
      }
    } catch {
      continue;
    }

    // Try WhatsApp link-preview crawler UA first (meli.la returns direct -F.jpg og:image without account-verification),
    // then retry with desktop Chrome UA (+ optional authenticated ML cookie) for regular product URLs.
    const strategies: Array<{ userAgent: string; useCookie: boolean }> = [
      { userAgent: WHATSAPP_PREVIEW_USER_AGENT, useCookie: false },
      { userAgent: DEFAULT_ML_USER_AGENT, useCookie: Boolean(cookie) },
    ];

    for (const strategy of strategies) {
      let timeout: NodeJS.Timeout | undefined;
      try {
        const controller = new AbortController();
        timeout = setTimeout(() => controller.abort(), 6000);
        const res = await fetchMercadoLivreWithCookie(
          safeInput.toString(),
          {
            method: 'GET',
            signal: controller.signal,
            headers: {
              'User-Agent': strategy.userAgent,
              Accept: 'text/html,application/xhtml+xml',
            },
          },
          {
            fetchFn,
            cookie: strategy.useCookie ? cookie : null,
          },
        );
        if (!res.ok) continue;
        if (res.url && res.url.includes('/account-verification')) {
          continue;
        }
        const html = await res.text();
        if (html.includes('/gz/account-verification') && !html.includes('og:image')) {
          continue;
        }
        const imageUrls = extractOpenGraphImageUrlsFromHtml(html);
        for (const imgUrl of imageUrls) {
          const prepared = await downloadAndPrepareImageCandidate(imgUrl, fetchFn);
          if (prepared) {
            return prepared;
          }
        }
      } catch {
        // Try next strategy / URL
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }
  }

  return undefined;
}

export async function fetchOpenGraphImage(
  targetUrlOrUrls: string | string[],
  optionsOrFetch: FetchLike | MercadoLivreHttpOptions = fetch,
): Promise<Buffer | undefined> {
  const media = await fetchOpenGraphMedia(targetUrlOrUrls, optionsOrFetch);
  return media?.buffer;
}

export function buildDedupKey(
  itemId: string | null,
  resolvedUrl: string | null,
  originalUrl: string,
): string {
  if (itemId) {
    return `ml:${itemId.toUpperCase()}`;
  }
  try {
    const clean = stripForeignTrackingParams(resolvedUrl ?? originalUrl);
    return `url:${clean.origin}${clean.pathname}`.toLowerCase();
  } catch {
    return `raw:${originalUrl.trim().toLowerCase()}`;
  }
}

