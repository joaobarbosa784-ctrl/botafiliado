import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isMercadoLivreAntiBotChallenge,
  parseMercadoLivreHtmlProducts,
  parseMercadoLivreSearchApiResponse,
  pullMercadoLivreProductsBySearch,
  pullMercadoLivreProductsFromBulkText,
  pullMercadoLivreProductsFromUrl,
} from './catalog-puller.ts';

test('parseMercadoLivreSearchApiResponse parses discounts and upgrades thumbnails', () => {
  const products = parseMercadoLivreSearchApiResponse(
    {
      results: [
        {
          id: 'MLB123456789',
          title: 'Fone Bluetooth TWS Cancelamento de Ruído',
          price: 149.9,
          original_price: 299.8,
          currency_id: 'BRL',
          thumbnail: 'http://http2.mlstatic.com/D_NQ_NP_123456-I.jpg',
          permalink:
            'https://www.mercadolivre.com.br/fone-bluetooth-tws/p/MLB123456789?matt_tool=999&position=1',
          shipping: { free_shipping: true },
        },
        {
          id: 'MLB987654321',
          title: 'Cabo USB-C Genérico Sem Desconto',
          price: 29.9,
          original_price: null,
          currency_id: 'BRL',
          thumbnail: 'https://http2.mlstatic.com/D_NQ_NP_987654-I.jpg',
          permalink: 'https://produto.mercadolivre.com.br/MLB-987654321-cabo-usbc-_JM',
          shipping: { free_shipping: false },
        },
      ],
    },
    { discountOnly: true, limit: 10 },
  );

  assert.equal(products.length, 1);
  const p0 = products[0]!;
  assert.equal(p0.itemId, 'MLB123456789');
  assert.equal(p0.discountPercent, 50);
  assert.equal(
    p0.imageUrl,
    'https://http2.mlstatic.com/D_NQ_NP_123456-O.jpg',
  );
  assert.equal(p0.freeShipping, true);
  assert.ok(!p0.permalink.includes('matt_tool=999'));
});

test('parseMercadoLivreHtmlProducts extracts JSON-LD and __PRELOADED_STATE__ products', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            "itemListElement": [
              {
                "@type": "ListItem",
                "position": 1,
                "item": {
                  "@type": "Product",
                  "name": "Air Fryer Mondial 5L Family",
                  "image": "http://http2.mlstatic.com/D_NQ_NP_555555-I.jpg",
                  "url": "https://www.mercadolivre.com.br/air-fryer-mondial/p/MLB555555555",
                  "offers": { "@type": "Offer", "price": "349.90", "priceCurrency": "BRL" }
                }
              }
            ]
          }
        </script>
      </head>
      <body>
        <script>
          window.__PRELOADED_STATE__ = {"results":[{"id":"MLB777777777","title":"Smart TV 50 4K LED","permalink":"https://www.mercadolivre.com.br/smart-tv-50/p/MLB777777777","price":{"current_price":{"value":1999},"previous_price":{"value":2499}},"pictures":[{"url":"https://http2.mlstatic.com/D_NQ_NP_777777-I.jpg"}],"shipping":{"free_shipping":true}}]};
        </script>
      </body>
    </html>
  `;

  const products = parseMercadoLivreHtmlProducts(html, 10);
  assert.equal(products.length, 2);
  const p0 = products[0]!;
  const p1 = products[1]!;
  assert.equal(p0.itemId, 'MLB555555555');
  assert.equal(p0.price, 349.9);
  assert.equal(
    p0.imageUrl,
    'https://http2.mlstatic.com/D_NQ_NP_555555-O.jpg',
  );
  assert.equal(p1.itemId, 'MLB777777777');
  assert.equal(p1.discountPercent, 20);
  assert.equal(p1.freeShipping, true);
});

test('pullMercadoLivreProductsBySearch falls back to HTML and detects anti-bot challenge honestly', async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('api.mercadolibre.com')) {
      return new Response(JSON.stringify({ message: 'forbidden', status: 403 }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      '<!DOCTYPE html><html data-assets-prefix="https://http2.mlstatic.com/frontend-assets/suspicious-traffic-frontend/"></html>',
      { status: 200, headers: { 'Content-Type': 'text/html' } },
    );
  }) as typeof fetch;

  const result = await pullMercadoLivreProductsBySearch({
    query: 'fone bluetooth',
    limit: 10,
    fetchFn: mockFetch,
  });

  assert.equal(isMercadoLivreAntiBotChallenge('suspicious-traffic-frontend'), true);
  assert.equal(result.blockedByAntiBot, true);
  assert.equal(result.products.length, 0);
  assert.ok(result.warning?.includes('Extensão Chrome'));
});

test('pullMercadoLivreProductsFromUrl rejects non-Mercado Livre domains (SSRF protection)', async () => {
  await assert.rejects(
    () =>
      pullMercadoLivreProductsFromUrl({
        url: 'http://127.0.0.1:8080/internal-admin',
      }),
    /SSRF|Domínio fora da lista oficial/,
  );

  await assert.rejects(
    () =>
      pullMercadoLivreProductsFromUrl({
        url: 'https://evil-example.com/ofertas',
      }),
    /Domínio fora da lista oficial/,
  );
});

test('pullMercadoLivreProductsFromBulkText resolves multiple ML links and ignores external domains', async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('meli.la/short1')) {
      return new Response('', {
        status: 302,
        headers: {
          location: 'https://www.mercadolivre.com.br/cafeteira-expresso/p/MLB111222333?matt_tool=123',
        },
      });
    }
    if (url.includes('api.mercadolibre.com/items/MLB111222333')) {
      return new Response(
        JSON.stringify({
          id: 'MLB111222333',
          title: 'Cafeteira Expresso Automática',
          price: 499.9,
          currency_id: 'BRL',
          permalink: 'https://www.mercadolivre.com.br/cafeteira-expresso/p/MLB111222333',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('api.mercadolibre.com/items/MLB444555666')) {
      return new Response('forbidden', { status: 403 });
    }
    if (url.includes('mercadolivre.com.br')) {
      return new Response(
        '<html><head><meta property="og:title" content="Mouse Gamer RGB Sem Fio | Mercado Livre" /><meta property="og:image" content="https://http2.mlstatic.com/D_NQ_NP_999888-F.jpg" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const result = await pullMercadoLivreProductsFromBulkText({
    text: `
      Oferta 1: https://meli.la/short1
      Oferta 2: https://www.mercadolivre.com.br/mouse-gamer-rgb/p/MLB444555666
      Link ignorado: https://amazon.com.br/dp/B00000
    `,
    fetchFn: mockFetch,
  });

  assert.equal(result.products.length, 2);
  const r0 = result.products[0]!;
  const r1 = result.products[1]!;
  assert.equal(r0.itemId, 'MLB111222333');
  assert.equal(r0.title, 'Cafeteira Expresso Automática');
  assert.equal(r0.price, 499.9);
  assert.equal(r1.itemId, 'MLB444555666');
  assert.equal(
    r1.imageUrl,
    'https://http2.mlstatic.com/D_NQ_NP_999888-F.jpg',
  );
});
