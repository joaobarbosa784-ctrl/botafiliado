import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractCapturedMessage,
  extractIncomingImageInfo,
  extractMessageText,
  extractMessageTimestampMs,
  formatPhoneFromJid,
  isGroupJid,
  normalizeGroupMetadata,
  normalizeSourceGroupJids,
  validateGroupPairSelection,
} from './group-utils.ts';

test('isGroupJid aceita apenas identificadores de grupo válidos (@g.us)', () => {
  assert.equal(isGroupJid('5511990001001-1700000001@g.us'), true);
  assert.equal(isGroupJid('1203631999888777@g.us'), true);
  assert.equal(isGroupJid('5511999999999@s.whatsapp.net'), false);
  assert.equal(isGroupJid('status@broadcast'), false);
  assert.equal(isGroupJid(''), false);
  assert.equal(isGroupJid(null), false);
});

test('normalizeGroupMetadata identifica permissão de envio em grupo announce quando bot é admin', () => {
  const adminGroup = normalizeGroupMetadata(
    {
      id: '120363111111@g.us',
      subject: 'Canal VIP',
      announce: true,
      restrict: true,
      participants: [
        { id: '5511999990000@s.whatsapp.net', admin: 'admin' },
        { id: '5511888881111@s.whatsapp.net', admin: null },
      ],
    },
    '5511999990000:12@s.whatsapp.net',
  );

  assert.ok(adminGroup);
  assert.equal(adminGroup.subject, 'Canal VIP');
  assert.equal(adminGroup.participantCount, 2);
  assert.equal(adminGroup.isAnnounce, true);
  assert.equal(adminGroup.canBotPostHeuristic, true);

  const lockedGroup = normalizeGroupMetadata(
    {
      id: '120363222222@g.us',
      subject: 'Avisos Gerais',
      announce: true,
      participants: [{ id: '5511999990000@s.whatsapp.net', admin: null }],
    },
    '5511999990000:12@s.whatsapp.net',
  );

  assert.ok(lockedGroup);
  assert.equal(lockedGroup.canBotPostHeuristic, false);
});

test('validateGroupPairSelection impede selecionar o mesmo grupo para origem e destino', () => {
  const same = validateGroupPairSelection({
    sourceGroupJid: '120363111111@g.us',
    targetGroupJid: '120363111111@g.us',
  });
  assert.equal(same.valid, false);

  const valid = validateGroupPairSelection({
    sourceGroupJid: '120363111111@g.us',
    targetGroupJid: '120363222222@g.us',
  });
  assert.equal(valid.valid, true);
});

test('extractCapturedMessage ignora mensagens do próprio bot e chats privados', () => {
  const selfMsg = extractCapturedMessage(
    {
      key: { id: 'm1', remoteJid: '120363111111@g.us', fromMe: true },
      message: { conversation: 'Enviado pelo bot' },
    },
    { sourceGroupJid: '120363111111@g.us' },
  );
  assert.equal(selfMsg, null);

  const privateMsg = extractCapturedMessage(
    {
      key: { id: 'm2', remoteJid: '5511999999999@s.whatsapp.net', fromMe: false },
      message: { conversation: 'Oi no privado' },
    },
    { sourceGroupJid: '120363111111@g.us' },
  );
  assert.equal(privateMsg, null);

  const sourceMsg = extractCapturedMessage(
    {
      key: {
        id: 'm3',
        remoteJid: '120363111111@g.us',
        participant: '5511977776666@s.whatsapp.net',
        fromMe: false,
      },
      message: {
        imageMessage: { caption: 'Notebook em promoção' },
      },
    },
    {
      sourceGroupJid: '120363111111@g.us',
      groupNameResolver: () => 'Achados Tech',
    },
  );

  assert.ok(sourceMsg);
  assert.equal(sourceMsg.isFromSelectedSource, true);
  assert.equal(sourceMsg.hasMedia, true);
  assert.equal(sourceMsg.groupName, 'Achados Tech');
  assert.equal(sourceMsg.textPreview, 'Notebook em promoção');
  assert.equal(formatPhoneFromJid('5511999990000:5@s.whatsapp.net'), '+5511999990000');
});

test('extractCapturedMessage extrai legenda e mídia de mensagens temporárias (ephemeralMessage)', () => {
  const ephemeralMsg = extractCapturedMessage(
    {
      key: {
        id: 'eph-1',
        remoteJid: '120363402974199496@g.us',
        participant: '5551998883564@s.whatsapp.net',
        fromMe: false,
      },
      message: {
        ephemeralMessage: {
          message: {
            imageMessage: {
              caption:
                'Kit 12 Cuecas Boxer\n\nPor R$92\n\n🛒 Achado no Mercado Livre\n👉 https://mercadolivre.com/sec/abc',
            },
          },
        },
      },
    },
    {
      sourceGroupJid: '120363402974199496@g.us',
      groupNameResolver: () => 'Achados Originais [462]',
    },
  );

  assert.ok(ephemeralMsg);
  assert.equal(ephemeralMsg.isFromSelectedSource, true);
  assert.equal(ephemeralMsg.hasMedia, true);
  assert.equal(ephemeralMsg.groupName, 'Achados Originais [462]');
  assert.ok(ephemeralMsg.textPreview?.includes('https://mercadolivre.com/sec/abc'));
});

test('extractIncomingImageInfo extrai imagem de documentMessage com mimetype image/jpeg e miniaturas', () => {
  const info = extractIncomingImageInfo({
    documentMessage: {
      mimetype: 'image/jpeg',
      url: 'https://example.com/img',
      jpegThumbnail: Buffer.from('mock-thumb-bytes'),
    },
  });

  assert.ok(info);
  assert.equal(info.kind, 'document_image');
  assert.equal(info.mimetype, 'image/jpeg');
  assert.equal(info.hasRemoteMedia, true);
  assert.ok(info.embeddedThumbnail);
});

test('extractMessageText e extractCapturedMessage suportam interactiveMessage, listMessage, deviceSentMessage e canonicalUrl', () => {
  const interactiveText = extractMessageText({
    interactiveMessage: {
      header: {
        title: 'Air Fryer 5L',
        imageMessage: { caption: null },
      },
      body: { text: 'De R$ 499 por R$ 249' },
      footer: { text: 'Aproveite' },
      nativeFlowMessage: {
        buttons: [
          {
            name: 'cta_url',
            buttonParamsJson: JSON.stringify({
              display_text: 'Ver oferta',
              url: 'https://meli.la/2xs4LAu',
            }),
          },
        ],
      },
    },
  });

  assert.ok(interactiveText?.includes('Air Fryer 5L'));
  assert.ok(interactiveText?.includes('https://meli.la/2xs4LAu'));

  const listText = extractMessageText({
    deviceSentMessage: {
      message: {
        listMessage: {
          title: 'Seleção ML',
          description: 'Oferta relâmpago https://mercadolivre.com/sec/xyz',
        },
      },
    },
  });
  assert.ok(listText?.includes('https://mercadolivre.com/sec/xyz'));

  const fallbackExt = extractMessageText({
    extendedTextMessage: {
      text: 'Produto com preço imperdível!',
      canonicalUrl: 'https://www.mercadolivre.com.br/p/MLB123456',
    },
  });
  assert.ok(fallbackExt?.includes('https://www.mercadolivre.com.br/p/MLB123456'));
});

test('extractMessageTimestampMs normaliza segundos, milissegundos e objetos Long', () => {
  assert.equal(extractMessageTimestampMs({ messageTimestamp: 1700000000 }), 1700000000000);
  assert.equal(extractMessageTimestampMs({ messageTimestamp: 1700000000123 }), 1700000000123);
  assert.equal(
    extractMessageTimestampMs({ messageTimestamp: { toNumber: () => 1700000500 } }),
    1700000500000,
  );
  assert.equal(extractMessageTimestampMs({ messageTimestamp: null }), null);
});

test('validateGroupPairSelection e extractCapturedMessage suportam múltiplos grupos de origem', () => {
  const srcA = '120363111111@g.us';
  const srcB = '120363333333@g.us';
  const target = '120363222222@g.us';

  assert.deepEqual(
    normalizeSourceGroupJids({
      sourceGroupJid: srcA,
      sourceGroupJids: [srcA, srcB, srcA],
    }),
    [srcA, srcB],
  );

  const validMulti = validateGroupPairSelection({
    sourceGroupJid: srcA,
    sourceGroupJids: [srcA, srcB],
    targetGroupJid: target,
  });
  assert.equal(validMulti.valid, true);

  const overlapMulti = validateGroupPairSelection({
    sourceGroupJid: srcA,
    sourceGroupJids: [srcA, target],
    targetGroupJid: target,
  });
  assert.equal(overlapMulti.valid, false);

  const capturedFromB = extractCapturedMessage(
    {
      key: { id: 'm-b', remoteJid: srcB, fromMe: false },
      message: { conversation: 'Oferta no segundo grupo https://meli.la/abc123' },
    },
    {
      sourceGroupJid: srcA,
      sourceGroupJids: [srcA, srcB],
    },
  );
  assert.ok(capturedFromB);
  assert.equal(capturedFromB.isFromSelectedSource, true);
});



