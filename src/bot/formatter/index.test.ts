import test from 'node:test';
import assert from 'node:assert/strict';
import { formatOfferMessage } from './index.ts';

test('formatOfferMessage preserva texto, quebras de linha e mídia substituindo apenas o link original', () => {
  const originalText = [
    '🔥 OFERTA RELÂMPAGO',
    'Air Fryer 5L Digital',
    'De R$ 599 por R$ 349!',
    'Link: https://www.mercadolivre.com.br/p/MLB123456?matt_tool=999',
  ].join('\n');

  const formatted = formatOfferMessage({
    originalText,
    replacements: [
      {
        originalUrl: 'https://www.mercadolivre.com.br/p/MLB123456?matt_tool=999',
        convertedUrl: 'https://www.mercadolivre.com.br/p/MLB123456?matt_tool=7788&matt_word=meu',
      },
    ],
    imageBuffer: Buffer.from('fake-image-bytes'),
    imageMimetype: 'image/jpeg',
  });

  assert.equal(formatted.replacedCount, 1);
  assert.equal(formatted.hasMedia, true);
  assert.ok(formatted.text.includes('🔥 OFERTA RELÂMPAGO\nAir Fryer 5L Digital\nDe R$ 599 por R$ 349!'));
  assert.ok(formatted.text.includes('matt_tool=7788&matt_word=meu'));
  assert.equal(formatted.text.includes('matt_tool=999'), false);
});

test('formatOfferMessage substitui link original mesmo quando o texto original omitiu https://', () => {
  const formatted = formatOfferMessage({
    originalText: 'Perfume Lancôme\n👉 meli.la/1nJYKsU',
    replacements: [
      {
        originalUrl: 'https://meli.la/1nJYKsU',
        convertedUrl: 'https://meli.la/1pndrwJ',
      },
    ],
  });

  assert.equal(formatted.replacedCount, 1);
  assert.equal(formatted.text, 'Perfume Lancôme\n👉 https://meli.la/1pndrwJ');
});

test('formatOfferMessage preserva texto e links originais quando allowUnconverted é true e não há substituições', () => {
  const formatted = formatOfferMessage({
    originalText: 'Perfume 212 VIP\n👉 https://meli.la/341KVxa',
    replacements: [],
    hasMedia: true,
    allowUnconverted: true,
  });

  assert.equal(formatted.replacedCount, 0);
  assert.equal(formatted.hasMedia, true);
  assert.equal(formatted.text, 'Perfume 212 VIP\n👉 https://meli.la/341KVxa');
});

