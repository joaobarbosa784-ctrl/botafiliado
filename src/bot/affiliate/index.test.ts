import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeExternalUrl,
  buildDedupKey,
  convertToAffiliateLink,
  extractMercadoLivreItemId,
  extractTrackingCredentialsFromSampleUrl,
  fetchMercadoLivreWithCookie,
  injectMercadoLivreCookieHeaders,
  normalizeLinkBuilderCookie,
  parseLinkBuilderTagsFromHtml,
  resolveEffectiveAffiliateCookie,
  resolveMercadoLivreUrl,
  validateMercadoLivreSession,
  verifyAffiliateUrl,
} from './index.ts';

test('assertSafeExternalUrl bloqueia IPs privados e domínios fora do Mercado Livre', () => {
  assert.throws(() => assertSafeExternalUrl('http://127.0.0.1/admin', false));
  assert.throws(() => assertSafeExternalUrl('http://169.254.169.254/latest', false));
  assert.throws(() => assertSafeExternalUrl('https://evil.example.com/item', true));
  const ok = assertSafeExternalUrl('https://www.mercadolivre.com.br/p/MLB123456', true);
  assert.equal(ok.hostname, 'www.mercadolivre.com.br');
});

test('resolveMercadoLivreUrl segue redirecionamento seguro de link encurtado e bloqueia desvio externo', async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://meli.la/')) {
      return new Response(null, {
        status: 302,
        headers: {
          location:
            'https://produto.mercadolivre.com.br/MLB-3344556677-fone-bluetooth-_JM?matt_tool=11111&matt_word=antigo',
        },
      });
    }
    return new Response('', { status: 200 });
  };

  const resolved = await resolveMercadoLivreUrl('https://meli.la/2xYz', mockFetch);
  assert.ok(resolved.includes('produto.mercadolivre.com.br/MLB-3344556677'));
  assert.equal(extractMercadoLivreItemId(resolved), 'MLB3344556677');
});

test('convertToAffiliateLink substitui parâmetros de terceiros pelos parâmetros oficiais e valida antes de retornar', async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('api.mercadolibre.com/items/MLB3344556677')) {
      return new Response(
        JSON.stringify({
          id: 'MLB3344556677',
          title: 'Fone Bluetooth TWS Pro',
          price: 149.9,
          currency_id: 'BRL',
          permalink: 'https://produto.mercadolivre.com.br/MLB-3344556677-fone-bluetooth-_JM',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  };

  const result = await convertToAffiliateLink(
    'https://produto.mercadolivre.com.br/MLB-3344556677-fone-bluetooth-_JM?matt_tool=999999&matt_word=terceiro&utm_source=ig',
    {
      mode: 'tracking_params',
      mattTool: '778899',
      mattWord: 'meucanal',
      webhookUrl: null,
    },
    { fetchFn: mockFetch },
  );

  assert.equal(result.verified, true);
  assert.equal(result.product.itemId, 'MLB3344556677');
  assert.equal(result.product.title, 'Fone Bluetooth TWS Pro');
  assert.ok(result.convertedUrl);

  const parsed = new URL(result.convertedUrl);
  assert.equal(parsed.searchParams.get('matt_tool'), '778899');
  assert.equal(parsed.searchParams.get('matt_word'), 'meucanal');
  assert.equal(parsed.searchParams.get('utm_source'), null);

  assert.equal(
    verifyAffiliateUrl(result.convertedUrl, {
      mode: 'tracking_params',
      mattTool: '778899',
      mattWord: 'meucanal',
      webhookUrl: null,
    }).valid,
    true,
  );
  assert.equal(buildDedupKey(result.product.itemId, result.resolvedUrl, result.originalUrl), 'ml:MLB3344556677');
});

test('convertToAffiliateLink recusa conversão quando modo está desativado', async () => {
  const result = await convertToAffiliateLink(
    'https://www.mercadolivre.com.br/p/MLB123456789',
    {
      mode: 'disabled',
      mattTool: null,
      mattWord: null,
      webhookUrl: null,
    },
    { fetchFn: async () => new Response('', { status: 404 }) },
  );

  assert.equal(result.verified, false);
  assert.equal(result.convertedUrl, null);
});

test('convertToAffiliateLink em modo linkbuilder chama createLink do ML com etiqueta e cookie e trata sessão expirada', async () => {
  let capturedHeaders: Headers | undefined;
  let capturedBody: { urls?: string[]; tag?: string } | undefined;

  const okFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('api.mercadolibre.com/items/MLB123456789')) {
      return new Response('', { status: 404 });
    }
    if (url.includes('/affiliate-program/api/v2/affiliates/createLink')) {
      capturedHeaders = new Headers(init?.headers);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as {
        urls?: string[];
        tag?: string;
      };
      return new Response(
        JSON.stringify({
          short_url: 'https://mercadolivre.com/sec/2XyZ987',
          long_url: 'https://www.mercadolivre.com.br/p/MLB123456789?matt_word=jone&matt_tool=555',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  };

  const success = await convertToAffiliateLink(
    'https://www.mercadolivre.com.br/p/MLB123456789?matt_tool=999&matt_word=terceiro',
    {
      mode: 'linkbuilder',
      affiliateTag: 'jone',
      linkBuilderCookie: 'ssid=abc; _csrf=csrfval123',
      mattTool: null,
      mattWord: null,
      webhookUrl: null,
    },
    { fetchFn: okFetch },
  );

  assert.equal(success.verified, true);
  assert.equal(success.convertedUrl, 'https://mercadolivre.com/sec/2XyZ987');
  assert.equal(capturedBody?.tag, 'jone');
  assert.equal(
    capturedBody?.urls?.[0],
    'https://www.mercadolivre.com.br/p/MLB123456789',
  );
  assert.equal(capturedHeaders?.get('x-csrf-token'), 'csrfval123');

  const expiredFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/affiliate-program/api/v2/affiliates/createLink')) {
      return new Response('Unauthorized', { status: 401 });
    }
    return new Response('', { status: 404 });
  };

  const expired = await convertToAffiliateLink(
    'https://www.mercadolivre.com.br/p/MLB123456789',
    {
      mode: 'linkbuilder',
      affiliateTag: 'jone',
      linkBuilderCookie: 'ssid=expired',
      mattTool: null,
      mattWord: null,
      webhookUrl: null,
    },
    { fetchFn: expiredFetch },
  );

  assert.equal(expired.verified, false);
  assert.equal(expired.convertedUrl, null);
  assert.ok(expired.error?.includes('expirada'));
});

test('extractTrackingCredentialsFromSampleUrl extrai matt_tool e matt_word inclusive após redirecionamento /sec/', async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/sec/2MinhaOferta')) {
      return new Response(
        '<html><head><link rel="canonical" href="https://www.mercadolivre.com.br/p/MLB556677?matt_word=meucanal&matt_tool=88776655" /></head></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }
    return new Response('', { status: 404 });
  };

  const extracted = await extractTrackingCredentialsFromSampleUrl(
    'https://mercadolivre.com/sec/2MinhaOferta',
    mockFetch,
  );
  assert.equal(extracted.found, true);
  assert.equal(extracted.mattTool, '88776655');
  assert.equal(extracted.mattWord, 'meucanal');
  assert.equal(normalizeLinkBuilderCookie('usr-123456'), 'ssid=usr-123456');
  assert.equal(normalizeLinkBuilderCookie('ssid=usr-123456; _csrf=abc'), 'ssid=usr-123456; _csrf=abc');
});

test('convertToAffiliateLink realiza handshake automático de _csrf e x-csrf-token informando apenas o ssid bruto', async () => {
  let postHeaders: Headers | undefined;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://www.mercadolivre.com.br/afiliados/linkbuilder') {
      return new Response(
        '<html><head><meta name="csrf-token" content="meta-csrf-999"></head></html>',
        {
          status: 200,
          headers: {
            'content-type': 'text/html',
            'set-cookie': '_csrf=cookie-csrf-111; Path=/; HttpOnly',
          },
        },
      );
    }
    if (url.includes('/affiliate-program/api/v2/affiliates/createLink')) {
      postHeaders = new Headers(init?.headers);
      return new Response(
        JSON.stringify({
          status: 200,
          urls: [
            {
              short_url: 'https://meli.la/2pir269',
              long_url: 'https://www.mercadolivre.com.br/social/canal?matt_word=joneachados&matt_tool=94065867',
            },
          ],
          total_items: 1,
          total_success: 1,
          total_error: 0,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  };

  const res = await convertToAffiliateLink(
    'https://produto.mercadolivre.com.br/MLB-4926445173',
    {
      mode: 'linkbuilder',
      affiliateTag: 'joneachados',
      linkBuilderCookie: 'ghy-bare-ssid-token',
      mattTool: null,
      mattWord: null,
      webhookUrl: null,
    },
    { fetchFn: mockFetch },
  );

  assert.equal(res.verified, true);
  assert.equal(res.convertedUrl, 'https://meli.la/2pir269');
  assert.equal(postHeaders?.get('x-csrf-token'), 'meta-csrf-999');
  assert.ok(postHeaders?.get('cookie')?.includes('ssid=ghy-bare-ssid-token'));
  assert.ok(postHeaders?.get('cookie')?.includes('_csrf=cookie-csrf-111'));
});

test('injectMercadoLivreCookieHeaders e resolveMercadoLivreUrl injetam cookie em requisições ML e bloqueiam domínios externos', async () => {
  const mlHeaders = injectMercadoLivreCookieHeaders(
    'https://www.mercadolivre.com.br/p/MLB123456',
    { Accept: 'text/html' },
    'test-ssid-value',
  );
  assert.equal(mlHeaders.get('cookie'), 'ssid=test-ssid-value');
  assert.equal(mlHeaders.get('accept'), 'text/html');

  assert.throws(() =>
    injectMercadoLivreCookieHeaders('https://evil.example.com/steal', undefined, 'test-ssid-value'),
  );

  assert.equal(
    resolveEffectiveAffiliateCookie({ dbCookie: 'db-ssid', envCookie: 'env-ssid' }),
    'ssid=db-ssid',
  );
  assert.equal(
    resolveEffectiveAffiliateCookie({ dbCookie: null, envCookie: 'env-ssid' }),
    'ssid=env-ssid',
  );

  let seenCookieOnRedirect: string | null = null;
  const mockFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    if (String(input).startsWith('https://meli.la/')) {
      seenCookieOnRedirect = headers.get('cookie');
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.mercadolivre.com.br/p/MLB777888999' },
      });
    }
    return new Response('', { status: 200 });
  };

  const resolved = await resolveMercadoLivreUrl('https://meli.la/testeCookie', {
    fetchFn: mockFetch,
    cookie: 'test-ssid-value',
  });
  assert.equal(seenCookieOnRedirect, 'ssid=test-ssid-value');
  assert.equal(resolved, 'https://www.mercadolivre.com.br/p/MLB777888999');

  const directFetchRes = await fetchMercadoLivreWithCookie(
    'https://www.mercadolivre.com.br/afiliados/linkbuilder',
    { method: 'GET' },
    {
      cookie: 'test-ssid-value',
      fetchFn: async (_url, init) => {
        const hdrs = new Headers(init?.headers);
        return new Response(hdrs.get('cookie') ?? '', { status: 200 });
      },
    },
  );
  assert.equal(await directFetchRes.text(), 'ssid=test-ssid-value');
});

test('validateMercadoLivreSession descobre etiquetas da conta e rejeita SSID expirado', async () => {
  const htmlSample =
    '<html><head><meta name="csrf-token" content="csrf-live-01"></head><body><script>window.__PRELOADED__={"tags":[{"tag":"meucanal"},{"tag":"joneachados","in_use":true}]};</script></body></html>';

  const parsedTags = parseLinkBuilderTagsFromHtml(htmlSample);
  assert.deepEqual(parsedTags.tags, ['meucanal', 'joneachados']);
  assert.equal(parsedTags.defaultTag, 'joneachados');

  const validSession = await validateMercadoLivreSession('valid-ssid', null, {
    fetchFn: async () =>
      new Response(htmlSample, {
        status: 200,
        headers: {
          'content-type': 'text/html',
          'set-cookie': '_csrf=ck-123; Path=/; HttpOnly',
        },
      }),
  });
  assert.equal(validSession.valid, true);
  assert.equal(validSession.activeTag, 'joneachados');
  assert.equal(validSession.csrfTokenDetected, true);
  assert.deepEqual(validSession.discoveredTags, ['meucanal', 'joneachados']);

  const expiredSession = await validateMercadoLivreSession('expired-ssid', null, {
    fetchFn: async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://www.mercadolivre.com/jms/mlb/lgz/login' },
      }),
  });
  assert.equal(expiredSession.valid, false);
  assert.ok(expiredSession.error?.includes('expirado'));
});

test('resolveMercadoLivreUrl e convertToAffiliateLink extraem produto em destaque de páginas /social/ e convertem MLBU', async () => {
  const socialHtml = `
    <html>
      <body>
        <a href="https://www.mercadolivre.com.br/tenis-fila-spry/up/MLBU4243922607?matt_event_ts=123#polycard_client=recommendations_home_affiliate-profile&amp;c_id=/home/card-featured/element">Destaque</a>
        <a href="https://www.mercadolivre.com.br/outro-item/p/MLB99999999?c_id=/home/affiliate-profile-recommendations/element#polycard_client=recommendations_home_affiliate_profile_v2p-recommendations">Relacionado</a>
      </body>
    </html>
  `;

  let sentToCreateLink: string | undefined;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://meli.la/2ofertaSocial') {
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://www.mercadolivre.com.br/social/achadosoriginais?matt_word=terceiro&ref=ABC',
        },
      });
    }
    if (url.startsWith('https://www.mercadolivre.com.br/social/achadosoriginais')) {
      return new Response(socialHtml, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    if (url === 'https://www.mercadolivre.com.br/afiliados/linkbuilder') {
      return new Response(
        '<html><head><meta name="csrf-token" content="csrf-tok"></head></html>',
        { status: 200, headers: { 'content-type': 'text/html', 'set-cookie': '_csrf=cs1' } },
      );
    }
    if (url.includes('/affiliate-program/api/v2/affiliates/createLink')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { urls?: string[] };
      sentToCreateLink = body.urls?.[0];
      return new Response(
        JSON.stringify({ urls: [{ short_url: 'https://meli.la/meuNovoLink' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  };

  const conv = await convertToAffiliateLink(
    'https://meli.la/2ofertaSocial',
    {
      mode: 'linkbuilder',
      affiliateTag: 'joneachados',
      linkBuilderCookie: 'ssid-valido',
      mattTool: null,
      mattWord: null,
      webhookUrl: null,
    },
    { fetchFn: mockFetch },
  );

  assert.equal(conv.verified, true);
  assert.equal(conv.convertedUrl, 'https://meli.la/meuNovoLink');
  assert.equal(conv.product.itemId, 'MLBU4243922607');
  assert.equal(sentToCreateLink, 'https://www.mercadolivre.com.br/tenis-fila-spry/up/MLBU4243922607');
});

test('convertToAffiliateLink reconecta sessão do Link Builder automaticamente quando recebe HTTP 401 na primeira tentativa', async () => {
  let bootstrapCalls = 0;
  let createLinkCalls = 0;

  const reconnectFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://www.mercadolivre.com.br/afiliados/linkbuilder') {
      bootstrapCalls += 1;
      return new Response(
        `<html><head><meta name="csrf-token" content="csrf-fresh-${bootstrapCalls}"></head></html>`,
        {
          status: 200,
          headers: {
            'content-type': 'text/html',
            'set-cookie': `_csrf=csrf-cookie-${bootstrapCalls}; Path=/`,
          },
        },
      );
    }
    if (url.includes('/affiliate-program/api/v2/affiliates/createLink')) {
      createLinkCalls += 1;
      const headers = new Headers(init?.headers);
      if (createLinkCalls === 1) {
        return new Response('Token expirado', { status: 401 });
      }
      assert.equal(headers.get('x-csrf-token'), `csrf-fresh-${bootstrapCalls}`);
      return new Response(
        JSON.stringify({ urls: [{ short_url: 'https://meli.la/2Reconectado' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  };

  const conv = await convertToAffiliateLink(
    'https://www.mercadolivre.com.br/p/MLB123456789',
    {
      mode: 'linkbuilder',
      affiliateTag: 'joneachados',
      linkBuilderCookie: 'ssid-valido',
      mattTool: null,
      mattWord: null,
      webhookUrl: null,
    },
    { fetchFn: reconnectFetch },
  );

  assert.equal(conv.verified, true);
  assert.equal(conv.convertedUrl, 'https://meli.la/2Reconectado');
  assert.equal(bootstrapCalls, 2);
  assert.equal(createLinkCalls, 2);
});

