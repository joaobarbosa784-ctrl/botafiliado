import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOfferMessage, extractUrlsFromText } from './index.ts';

const SOURCE = '5511990001001-1700000001@g.us';

test('extractUrlsFromText limpa pontuação final e remove duplicatas', () => {
  const urls = extractUrlsFromText(
    'Confira https://www.mercadolivre.com.br/p/MLB123456! Mesmo link: https://www.mercadolivre.com.br/p/MLB123456.',
  );
  assert.deepEqual(urls, ['https://www.mercadolivre.com.br/p/MLB123456']);
});

test('evaluateOfferMessage aceita oferta válida do Mercado Livre no grupo de origem', () => {
  const res = evaluateOfferMessage({
    messageId: 'm-1',
    groupJid: SOURCE,
    sourceGroupJid: SOURCE,
    fromMe: false,
    text: 'Smart TV 50" 4K por R$ 1.899 com cupom! https://mercadolivre.com/sec/2AbCdEf',
    hasMedia: true,
  });

  assert.equal(res.accepted, true);
  assert.equal(res.status, 'accepted');
  assert.deepEqual(res.mercadoLivreUrls, ['https://mercadolivre.com/sec/2AbCdEf']);
});

test('evaluateOfferMessage descarta outras lojas, mensagens sem oferta e mensagens do próprio bot', () => {
  const selfRes = evaluateOfferMessage({
    messageId: 'm-self',
    groupJid: SOURCE,
    sourceGroupJid: SOURCE,
    fromMe: true,
    text: 'Oferta R$ 99 https://mercadolivre.com/sec/abc',
    hasMedia: false,
  });
  assert.equal(selfRes.accepted, false);
  assert.equal(selfRes.status, 'rejected_self');

  const shopeeRes = evaluateOfferMessage({
    messageId: 'm-shopee',
    groupJid: SOURCE,
    sourceGroupJid: SOURCE,
    fromMe: false,
    text: 'Promoção imperdível R$ 49 https://shope.ee/xyz123',
    hasMedia: false,
  });
  assert.equal(shopeeRes.accepted, false);
  assert.equal(shopeeRes.status, 'rejected_other_store');

  const chatRes = evaluateOfferMessage({
    messageId: 'm-chat',
    groupJid: SOURCE,
    sourceGroupJid: SOURCE,
    fromMe: false,
    text: 'Bom dia pessoal, alguém sabe se o cupom ainda funciona?',
    hasMedia: false,
  });
  assert.equal(chatRes.accepted, false);
  assert.equal(chatRes.status, 'rejected_no_urls');
});

test('evaluateOfferMessage aceita links sem protocolo e ofertas sem palavras-chave rígidas', () => {
  const bareRes = evaluateOfferMessage({
    messageId: 'm-bare',
    groupJid: SOURCE,
    sourceGroupJid: SOURCE,
    fromMe: false,
    text: 'Olhem esse achado 👉 meli.la/2xs4LAu',
    hasMedia: true,
  });
  assert.equal(bareRes.accepted, true);
  assert.equal(bareRes.status, 'accepted');
  assert.deepEqual(bareRes.mercadoLivreUrls, ['https://meli.la/2xs4LAu']);

  const markdownRes = evaluateOfferMessage({
    messageId: 'm-md',
    groupJid: SOURCE,
    sourceGroupJid: SOURCE,
    fromMe: false,
    text: 'Super oferta *https://meli.la/1c6tLBE*',
    hasMedia: false,
  });
  assert.equal(markdownRes.accepted, true);
  assert.deepEqual(markdownRes.mercadoLivreUrls, ['https://meli.la/1c6tLBE']);
});

test('evaluateOfferMessage aceita múltiplos grupos de origem configurados via sourceGroupJids', () => {
  const SOURCE_2 = '5511990003003-1700000003@g.us';
  const OTHER = '5511990009999-1700009999@g.us';

  const fromSecondSource = evaluateOfferMessage({
    messageId: 'm-multi-2',
    groupJid: SOURCE_2,
    sourceGroupJid: SOURCE,
    sourceGroupJids: [SOURCE, SOURCE_2],
    fromMe: false,
    text: 'Oferta relâmpago https://mercadolivre.com/sec/Multi1',
    hasMedia: false,
  });
  assert.equal(fromSecondSource.accepted, true);
  assert.equal(fromSecondSource.status, 'accepted');

  const fromUnconfigured = evaluateOfferMessage({
    messageId: 'm-multi-other',
    groupJid: OTHER,
    sourceGroupJid: SOURCE,
    sourceGroupJids: [SOURCE, SOURCE_2],
    fromMe: false,
    text: 'Oferta fora https://mercadolivre.com/sec/Multi2',
    hasMedia: false,
  });
  assert.equal(fromUnconfigured.accepted, false);
  assert.equal(fromUnconfigured.status, 'rejected_non_source');
});


