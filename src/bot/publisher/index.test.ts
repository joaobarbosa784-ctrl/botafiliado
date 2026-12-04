import test from 'node:test';
import assert from 'node:assert/strict';
import { BotDatabase } from '../database/index.ts';
import { createAppLogger, createLogBuffer } from '../logger/index.ts';
import { OfferPublisherQueue } from './index.ts';

test('OfferPublisherQueue bloqueia ofertas sem conversão verificada, evita duplicatas e publica válidas', async () => {
  const db = new BotDatabase(':memory:');
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);
  const sentPayloads: Array<{ jid: string; text: string }> = [];

  try {
    const pm1 = db.recordProcessedMessage({
      messageId: 'msg-1',
      sourceGroupJid: '120363000010@g.us',
      senderJid: '5511999991111@s.whatsapp.net',
      rawText: 'Oferta 1',
      hasMedia: false,
      filterStatus: 'accepted',
      filterReason: 'ok',
      detectedUrls: ['https://mercadolivre.com.br/p/MLB111'],
      productItemId: 'MLB111',
      productTitle: 'Produto 1',
      createdAt: new Date().toISOString(),
    });

    const pm2 = db.recordProcessedMessage({
      messageId: 'msg-2',
      sourceGroupJid: '120363000010@g.us',
      senderJid: '5511999991111@s.whatsapp.net',
      rawText: 'Oferta 2 duplicada',
      hasMedia: false,
      filterStatus: 'accepted',
      filterReason: 'ok',
      detectedUrls: ['https://mercadolivre.com.br/p/MLB111'],
      productItemId: 'MLB111',
      productTitle: 'Produto 1',
      createdAt: new Date().toISOString(),
    });

    const queue = new OfferPublisherQueue({
      db,
      logger,
      logBuffer,
      minIntervalMs: 1000,
      duplicateWindowHours: 24,
      maxRetries: 1,
      sender: async (jid, payload) => {
        sentPayloads.push({ jid, text: payload.text });
        return { externalMessageId: `wa-${sentPayloads.length}` };
      },
    });

    const blockedUnconverted = await queue.enqueue({
      processedMessageId: pm1.id!,
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB111',
      formatted: { text: 'Não convertido', hasMedia: false, replacedCount: 0 },
      affiliateVerified: false,
    });
    assert.equal(blockedUnconverted.status, 'blocked_unverified');
    assert.equal(sentPayloads.length, 0);

    const publishedWithConversion = await queue.enqueue({
      processedMessageId: pm1.id!,
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB111',
      formatted: { text: 'Oferta ML convertida', hasMedia: false, replacedCount: 1 },
      affiliateVerified: true,
    });
    assert.equal(publishedWithConversion.status, 'published');
    assert.equal(sentPayloads.length, 1);

    const duplicate = await queue.enqueue({
      processedMessageId: pm2.id!,
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB111',
      formatted: { text: 'Oferta repetida', hasMedia: false, replacedCount: 1 },
      affiliateVerified: true,
    });
    assert.equal(duplicate.status, 'skipped_duplicate');
    assert.equal(sentPayloads.length, 1);
  } finally {
    db.close();
  }
});

test('OfferPublisherQueue aguarda reconexão transitória via waitForReady antes de publicar', async () => {
  const db = new BotDatabase(':memory:');
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  let ready = false;
  setTimeout(() => {
    ready = true;
  }, 40);

  try {
    const pm = db.recordProcessedMessage({
      messageId: 'msg-reconn',
      sourceGroupJid: '120363000010@g.us',
      senderJid: '5511999991111@s.whatsapp.net',
      rawText: 'Oferta ML durante reconexão',
      hasMedia: false,
      filterStatus: 'accepted',
      filterReason: 'ok',
      detectedUrls: ['https://mercadolivre.com.br/p/MLB222'],
      productItemId: 'MLB222',
      productTitle: 'Produto 2',
      createdAt: new Date().toISOString(),
    });

    const queue = new OfferPublisherQueue({
      db,
      logger,
      logBuffer,
      minIntervalMs: 500,
      duplicateWindowHours: 24,
      maxRetries: 1,
      waitForReady: async (timeoutMs) => {
        const start = Date.now();
        while (!ready && Date.now() - start < timeoutMs) {
          await new Promise((r) => setTimeout(r, 15));
        }
        return ready;
      },
      sender: async (_jid, payload) => {
        if (!ready) {
          throw new Error('Sessão WhatsApp não está conectada.');
        }
        return { externalMessageId: `wa-ok-${payload.replacedCount}` };
      },
    });

    const res = await queue.enqueue({
      processedMessageId: pm.id!,
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB222',
      formatted: { text: 'Oferta ML convertida', hasMedia: false, replacedCount: 1 },
      affiliateVerified: true,
    });

    assert.equal(res.status, 'published');
    assert.equal(res.attempts, 1);
    assert.equal(res.externalMessageId, 'wa-ok-1');
  } finally {
    db.close();
  }
});
