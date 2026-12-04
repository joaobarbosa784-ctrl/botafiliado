import test from 'node:test';
import assert from 'node:assert/strict';
import { BotDatabase } from '../database/index.ts';
import { createAppLogger, createLogBuffer } from '../logger/index.ts';
import { OfferPublisherQueue } from '../publisher/index.ts';
import { MirrorPipeline } from './pipeline.ts';

test('MirrorPipeline executa fluxo completo: filtra concorrente, converte ML, publica e bloqueia duplicata', async () => {
  const db = new BotDatabase(':memory:');
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);
  const publishedMessages: Array<{
    target: string;
    text: string;
    hasMedia: boolean;
    imageBytes?: Buffer;
  }> = [];

  const sourceJid = '5511990001001-1700000001@g.us';
  const targetJid = '5511990002002-1700000002@g.us';
  db.setGroupSelection({ sourceGroupJid: sourceJid, targetGroupJid: targetJid });

  // 1x1 valid JPEG bytes (minimal signature + length > 500 bytes for prepareWhatsAppImageBuffer)
  const mlOfficialJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(700, 0xaa),
    Buffer.from([0xff, 0xd9]),
  ]);

  try {
    const publisher = new OfferPublisherQueue({
      db,
      logger,
      logBuffer,
      minIntervalMs: 1000,
      duplicateWindowHours: 24,
      maxRetries: 0,
      sender: async (target, payload) => {
        publishedMessages.push({
          target,
          text: payload.text,
          hasMedia: payload.hasMedia,
          imageBytes: payload.imageBuffer,
        });
        return { externalMessageId: `pub-${publishedMessages.length}` };
      },
    });

    const pipeline = new MirrorPipeline({
      db,
      logger,
      logBuffer,
      publisher,
      getSettings: () => ({
        mirrorEnabled: true,
        affiliateMode: 'tracking_params',
        affiliateTag: null,
        mattTool: '554433',
        mattWord: 'botprivado',
        webhookUrl: null,
        minIntervalMs: 1000,
        duplicateWindowHours: 24,
      }),
      getWebhookToken: () => undefined,
      fetchFn: async (input) => {
        const url = String(input);
        if (url.includes('api.mercadolibre.com/items/MLB88776655')) {
          return new Response(
            JSON.stringify({
              id: 'MLB88776655',
              title: 'Cafeteira Espresso Automática',
              price: 499,
              currency_id: 'BRL',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('mercadolivre.com.br/p/MLB88776655')) {
          return new Response(
            '<html><head><meta property="og:image" content="https://http2.mlstatic.com/D_NQ_NP_123456-O.jpg"></head></html>',
            { status: 200, headers: { 'content-type': 'text/html' } },
          );
        }
        if (url.includes('http2.mlstatic.com/D_NQ_NP_123456-O.jpg')) {
          return new Response(mlOfficialJpeg, {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        return new Response('', { status: 404 });
      },
    });

    // 1. Competitor store should be discarded
    const compRes = await pipeline.processMessage({
      messageId: 'm-amazon',
      groupJid: sourceJid,
      senderJid: '5511988881111@s.whatsapp.net',
      fromMe: false,
      text: 'Oferta Amazon R$ 199 https://amzn.to/3abc',
      hasMedia: false,
    });
    assert.equal(compRes.accepted, false);
    assert.equal(compRes.filterStatus, 'rejected_other_store');
    assert.equal(publishedMessages.length, 0);

    // 2. Valid ML offer: MUST ignore competitor group imageBuffer and publish ONLY official ML link image
    const competitorFakeImage = Buffer.from('imagem-concorrente-indesejada');
    const mlRes = await pipeline.processMessage({
      messageId: 'm-ml-1',
      groupJid: sourceJid,
      senderJid: '5511988881111@s.whatsapp.net',
      fromMe: false,
      text: 'Cafeteira Espresso por R$ 499! https://www.mercadolivre.com.br/p/MLB88776655?matt_tool=111',
      hasMedia: true,
      imageBuffer: competitorFakeImage,
      imageMimetype: 'image/jpeg',
    });
    assert.equal(mlRes.accepted, true);
    assert.equal(mlRes.publicationStatus, 'published');
    assert.equal(publishedMessages.length, 1);
    assert.equal(publishedMessages[0]?.target, targetJid);
    assert.equal(publishedMessages[0]?.hasMedia, true);
    assert.deepEqual(publishedMessages[0]?.imageBytes, mlOfficialJpeg);
    assert.notDeepEqual(publishedMessages[0]?.imageBytes, competitorFakeImage);
    assert.ok(publishedMessages[0]?.text.includes('matt_tool=554433'));
    assert.ok(publishedMessages[0]?.text.includes('matt_word=botprivado'));
    assert.equal(publishedMessages[0]?.text.includes('matt_tool=111'), false);

    // 3. Same product posted again should be skipped as duplicate
    const dupRes = await pipeline.processMessage({
      messageId: 'm-ml-2',
      groupJid: sourceJid,
      senderJid: '5511988881111@s.whatsapp.net',
      fromMe: false,
      text: 'Mesma cafeteira por R$ 499! https://www.mercadolivre.com.br/p/MLB88776655',
      hasMedia: false,
    });
    assert.equal(dupRes.publicationStatus, 'skipped_duplicate');
    assert.equal(publishedMessages.length, 1);

    // 4. Offer whose ML link returns NO image must publish WITHOUT reusing source group image
    const noMlImgRes = await pipeline.processMessage({
      messageId: 'm-ml-noimg',
      groupJid: sourceJid,
      senderJid: '5511988881111@s.whatsapp.net',
      fromMe: false,
      text: 'Produto sem foto og R$ 99! https://www.mercadolivre.com.br/p/MLB00000001',
      hasMedia: true,
      imageBuffer: competitorFakeImage,
      imageMimetype: 'image/jpeg',
    });
    assert.equal(noMlImgRes.accepted, true);
    assert.equal(noMlImgRes.publicationStatus, 'published');
    assert.equal(publishedMessages.length, 2);
    assert.equal(publishedMessages[1]?.hasMedia, false);
    assert.equal(publishedMessages[1]?.imageBytes, undefined);

    const stats = db.getMirrorStats();
    assert.equal(stats.totalProcessed, 4);
    assert.equal(stats.acceptedOffers, 3);
    assert.equal(stats.rejectedMessages, 1);
    assert.equal(stats.publishedCount, 2);
    assert.equal(stats.duplicatesSkipped, 1);
  } finally {
    db.close();
  }
});

test('MirrorPipeline no modo linkbuilder converte via createLink e preserva formato exato do post multilinhas', async () => {
  const db = new BotDatabase(':memory:');
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);
  const publishedMessages: Array<{ target: string; text: string; hasMedia: boolean }> = [];

  const sourceJid = '120363402974199496@g.us';
  const targetJid = '120363431090720481@g.us';
  db.setGroupSelection({ sourceGroupJid: sourceJid, targetGroupJid: targetJid });

  try {
    const publisher = new OfferPublisherQueue({
      db,
      logger,
      logBuffer,
      minIntervalMs: 500,
      duplicateWindowHours: 24,
      maxRetries: 0,
      sender: async (target, payload) => {
        publishedMessages.push({
          target,
          text: payload.text,
          hasMedia: payload.hasMedia,
        });
        return { externalMessageId: `pub-lb-${publishedMessages.length}` };
      },
    });

    const pipeline = new MirrorPipeline({
      db,
      logger,
      logBuffer,
      publisher,
      getSettings: () => ({
        mirrorEnabled: true,
        affiliateMode: 'linkbuilder',
        affiliateTag: 'minha_tag_ml',
        mattTool: null,
        mattWord: null,
        webhookUrl: null,
        minIntervalMs: 500,
        duplicateWindowHours: 24,
      }),
      getLinkBuilderAuth: () => ({
        cookie: 'ssid=abc; _csrf=tok123',
        csrfToken: 'tok123',
      }),
      fetchFn: async (input, init) => {
        const url = String(input);
        if (url.includes('/sec/origem')) {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://www.mercadolivre.com.br/p/MLB99887766?matt_tool=999999&matt_word=terceiro',
            },
          });
        }
        if (url.includes('api.mercadolibre.com/items/MLB99887766')) {
          return new Response(
            JSON.stringify({
              id: 'MLB99887766',
              title: 'Kit 12 Cuecas Boxer',
              price: 92,
              currency_id: 'BRL',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/affiliate-program/api/v2/affiliates/createLink')) {
          const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { tag?: string };
          assert.equal(parsedBody.tag, 'minha_tag_ml');
          return new Response(
            JSON.stringify({
              short_url: 'https://mercadolivre.com/sec/2AbCdEf',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('', { status: 404 });
      },
    });

    const originalPost =
      'Kit 12 Cuecas Boxer\n\nDe R$189 | Por R$92 💵\n\n🛒 Achado no Mercado Livre\n👉 https://mercadolivre.com/sec/origem';

    const res = await pipeline.processMessage({
      messageId: 'm-lb-1',
      groupJid: sourceJid,
      senderJid: '5551998883564@s.whatsapp.net',
      fromMe: false,
      text: originalPost,
      hasMedia: true,
      imageBuffer: Buffer.from('jpeg-bytes'),
      imageMimetype: 'image/jpeg',
    });

    assert.equal(res.accepted, true);
    assert.equal(res.publicationStatus, 'published');
    assert.equal(publishedMessages.length, 1);
    assert.equal(
      publishedMessages[0]?.text,
      'Kit 12 Cuecas Boxer\n\nDe R$189 | Por R$92 💵\n\n🛒 Achado no Mercado Livre\n👉 https://mercadolivre.com/sec/2AbCdEf',
    );
  } finally {
    db.close();
  }
});

test('MirrorPipeline seleciona ofertas do Mercado Livre sem bloquear por produto, mas exige conversão de afiliado ativa antes de enviar', async () => {
  const db = new BotDatabase(':memory:');
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);
  const publishedMessages: Array<{ target: string; text: string; hasMedia: boolean }> = [];

  const sourceJid = '120363402974199496@g.us';
  const targetJid = '120363413559214896@g.us';
  db.setGroupSelection({ sourceGroupJid: sourceJid, targetGroupJid: targetJid });

  try {
    const publisher = new OfferPublisherQueue({
      db,
      logger,
      logBuffer,
      minIntervalMs: 500,
      duplicateWindowHours: 24,
      maxRetries: 0,
      sender: async (target, payload) => {
        publishedMessages.push({
          target,
          text: payload.text,
          hasMedia: payload.hasMedia,
        });
        return { externalMessageId: `pub-nb-${publishedMessages.length}` };
      },
    });

    const pipeline = new MirrorPipeline({
      db,
      logger,
      logBuffer,
      publisher,
      getSettings: () => ({
        mirrorEnabled: true,
        affiliateMode: 'disabled',
        affiliateTag: null,
        mattTool: null,
        mattWord: null,
        webhookUrl: null,
        minIntervalMs: 500,
        duplicateWindowHours: 24,
      }),
      fetchFn: async () => new Response('', { status: 404 }),
    });

    const mlRes = await pipeline.processMessage({
      messageId: 'm-disabled-ml',
      groupJid: sourceJid,
      senderJid: '5511999991111@s.whatsapp.net',
      fromMe: false,
      text: 'Ar Condicionado Prime Air\nhttps://meli.la/1c6tLBE',
      hasMedia: false,
    });

    assert.equal(mlRes.accepted, true);
    assert.equal(mlRes.publicationStatus, 'blocked_unverified');
    assert.equal(publishedMessages.length, 0);

    const competitorRes = await pipeline.processMessage({
      messageId: 'm-disabled-nike',
      groupJid: sourceJid,
      senderJid: '5511999991111@s.whatsapp.net',
      fromMe: false,
      text: 'Tênis Nike em promoção https://compre.vc/v2/abc',
      hasMedia: false,
    });
    assert.equal(competitorRes.accepted, false);
    assert.equal(competitorRes.filterStatus, 'rejected_other_store');
    assert.equal(publishedMessages.length, 0);
  } finally {
    db.close();
  }
});

test('MirrorPipeline respeita operationMode own_posts e espelha múltiplos grupos em both/mirror', async () => {
  const db = new BotDatabase(':memory:');
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);
  const publishedMessages: Array<{ target: string; text: string }> = [];

  const sourceA = '120363000011@g.us';
  const sourceB = '120363000022@g.us';
  const target = '120363000033@g.us';
  db.setGroupSelection({
    sourceGroupJid: sourceA,
    sourceGroupJids: [sourceA, sourceB],
    targetGroupJid: target,
  });

  let currentMode: 'mirror' | 'own_posts' | 'both' = 'own_posts';

  try {
    const publisher = new OfferPublisherQueue({
      db,
      logger,
      logBuffer,
      minIntervalMs: 500,
      duplicateWindowHours: 24,
      maxRetries: 0,
      sender: async (targetJid, payload) => {
        publishedMessages.push({ target: targetJid, text: payload.text });
        return { externalMessageId: `pub-op-${publishedMessages.length}` };
      },
    });

    const pipeline = new MirrorPipeline({
      db,
      logger,
      logBuffer,
      publisher,
      getSettings: () => ({
        mirrorEnabled: true,
        operationMode: currentMode,
        affiliateMode: 'tracking_params',
        affiliateTag: null,
        mattTool: '777',
        mattWord: 'minhatag',
        webhookUrl: null,
        minIntervalMs: 500,
        duplicateWindowHours: 24,
      }),
      fetchFn: async () => new Response('', { status: 404 }),
    });

    // In own_posts mode, external group offers must be skipped cleanly
    const skippedRes = await pipeline.processMessage({
      messageId: 'm-op-skip',
      groupJid: sourceB,
      senderJid: '5511999991111@s.whatsapp.net',
      fromMe: false,
      text: 'Oferta ignorada R$ 50 https://www.mercadolivre.com.br/p/MLB100200300',
      hasMedia: false,
    });
    assert.equal(skippedRes.accepted, false);
    assert.equal(publishedMessages.length, 0);

    // Switch to 'both' -> offers from sourceB must be mirrored
    currentMode = 'both';
    const mirroredFromB = await pipeline.processMessage({
      messageId: 'm-op-both-b',
      groupJid: sourceB,
      senderJid: '5511999991111@s.whatsapp.net',
      fromMe: false,
      text: 'Oferta do grupo 2 R$ 99 https://www.mercadolivre.com.br/p/MLB400500600',
      hasMedia: false,
    });
    assert.equal(mirroredFromB.accepted, true);
    assert.equal(mirroredFromB.publicationStatus, 'published');
    assert.equal(publishedMessages.length, 1);
    assert.equal(publishedMessages[0]?.target, target);
    assert.ok(publishedMessages[0]?.text.includes('matt_tool=777'));
  } finally {
    db.close();
  }
});

