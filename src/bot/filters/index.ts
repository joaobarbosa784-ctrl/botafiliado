import type { FilterStatus } from '../database/index.ts';

const URL_REGEX = /https?:\/\/[^\s<>()[\]"']+/gi;

const MERCADO_LIVRE_HOSTS = new Set([
  'mercadolivre.com.br',
  'www.mercadolivre.com.br',
  'produto.mercadolivre.com.br',
  'oferta.mercadolivre.com.br',
  'lista.mercadolivre.com.br',
  'mercadolivre.com',
  'www.mercadolivre.com',
  'meli.la',
  'mlb.sh',
  'mercadolibre.com',
  'www.mercadolibre.com',
  'mlstatic.com',
  'http2.mlstatic.com',
]);

const COMPETITOR_HOSTS = new Set([
  'amazon.com.br',
  'www.amazon.com.br',
  'amzn.to',
  'a.co',
  'shopee.com.br',
  'www.shopee.com.br',
  's.shopee.com.br',
  'shope.ee',
  'magazineluiza.com.br',
  'www.magazineluiza.com.br',
  'magalu.vc',
  'divulgador.magalu.com',
  'aliexpress.com',
  'www.aliexpress.com',
  'pt.aliexpress.com',
  's.click.aliexpress.com',
  'kabum.com.br',
  'www.kabum.com.br',
  'casasbahia.com.br',
  'www.casasbahia.com.br',
  'americanas.com.br',
  'www.americanas.com.br',
  'shein.com',
  'br.shein.com',
  'pichau.com.br',
  'www.pichau.com.br',
  'terabyteshop.com.br',
  'www.terabyteshop.com.br',
  'carrefour.com.br',
  'www.carrefour.com.br',
]);

export interface OfferFilterInput {
  messageId: string;
  groupJid: string;
  sourceGroupJid: string | null;
  sourceGroupJids?: string[];
  fromMe: boolean;
  text: string;
  hasMedia: boolean;
}

export interface OfferFilterResult {
  accepted: boolean;
  status: FilterStatus;
  reason: string;
  mercadoLivreUrls: string[];
  otherUrls: string[];
}

export function cleanExtractedUrl(rawUrl: string): string {
  return rawUrl.replace(/[.,;:!?)*_~]+$/, '');
}

export function extractUrlsFromText(text: string): string[] {
  const matched = text.match(URL_REGEX);
  const matches: string[] = matched ? [...matched] : [];
  const rawWords = text.split(/\s+/);
  for (const word of rawWords) {
    const cleanedWord = cleanExtractedUrl(word);
    if (
      (cleanedWord.includes('mercadolivre.com') ||
        cleanedWord.includes('mercadolibre.com') ||
        cleanedWord.includes('meli.la') ||
        cleanedWord.includes('mlb.sh')) &&
      !cleanedWord.startsWith('http://') &&
      !cleanedWord.startsWith('https://')
    ) {
      matches.push(`https://${cleanedWord}`);
    }
  }

  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of matches) {
    const url = cleanExtractedUrl(raw);
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (!seen.has(url)) {
          seen.add(url);
          cleaned.push(url);
        }
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return cleaned;
}

export function isMercadoLivreHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (MERCADO_LIVRE_HOSTS.has(host)) {
    return true;
  }
  return (
    host.endsWith('.mercadolivre.com.br') ||
    host.endsWith('.mercadolivre.com') ||
    host.endsWith('.mercadolibre.com') ||
    host.endsWith('.mlstatic.com')
  );
}

export function isCompetitorHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (COMPETITOR_HOSTS.has(host)) {
    return true;
  }
  for (const competitor of COMPETITOR_HOSTS) {
    if (host.endsWith(`.${competitor}`)) {
      return true;
    }
  }
  return false;
}

export function evaluateOfferMessage(input: OfferFilterInput): OfferFilterResult {
  if (input.fromMe) {
    return {
      accepted: false,
      status: 'rejected_self',
      reason: 'Mensagem enviada pelo próprio bot foi ignorada para evitar loop.',
      mercadoLivreUrls: [],
      otherUrls: [],
    };
  }

  // Permissive source check: if source group(s) configured and message is from a different group, reject.
  // If no source group is configured yet, accept all incoming groups to avoid blocking.
  const configuredSources =
    input.sourceGroupJids && input.sourceGroupJids.length > 0
      ? input.sourceGroupJids
      : input.sourceGroupJid
        ? [input.sourceGroupJid]
        : [];
  if (configuredSources.length > 0 && !configuredSources.includes(input.groupJid)) {
    return {
      accepted: false,
      status: 'rejected_non_source',
      reason: 'Mensagem recebida fora dos grupos de origem configurados.',
      mercadoLivreUrls: [],
      otherUrls: [],
    };
  }

  const urls = extractUrlsFromText(input.text);
  if (urls.length === 0) {
    return {
      accepted: false,
      status: 'rejected_no_urls',
      reason: 'Mensagem sem links de oferta; ignorada pelo filtro.',
      mercadoLivreUrls: [],
      otherUrls: [],
    };
  }

  const mercadoLivreUrls: string[] = [];
  const otherUrls: string[] = [];

  for (const url of urls) {
    try {
      const parsed = new URL(url);
      if (isMercadoLivreHostname(parsed.hostname)) {
        mercadoLivreUrls.push(url);
      } else {
        otherUrls.push(url);
      }
    } catch {
      // ignore
    }
  }

  if (mercadoLivreUrls.length === 0) {
    return {
      accepted: false,
      status: 'rejected_other_store',
      reason: 'Nenhum link válido do Mercado Livre identificado na mensagem.',
      mercadoLivreUrls,
      otherUrls,
    };
  }

  // Accept any message containing a Mercado Livre link (permissive offer rule to prevent over-blocking)
  return {
    accepted: true,
    status: 'accepted',
    reason: 'Oferta válida do Mercado Livre identificada.',
    mercadoLivreUrls,
    otherUrls,
  };
}
